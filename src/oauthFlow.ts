import { host } from "./host";
import {
  authorizeUrl, isExpired, newPkce, parseToken, randomString, redirectTarget, resolveConfig, tokenRequest, tokenStore,
  type OAuthConfig, type Token,
} from "./oauth";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// Dev builds only (compiled out of release builds): lets the smoke tests catch the sign-in link instead of launching a
// real browser, since the page's Tauri bridge can't be replaced from outside.
function open(url: string): Promise<void> {
  const hook = import.meta.env.DEV ? (window as { __openUrl?: (url: string) => void }).__openUrl : undefined;
  if (!hook) return host.openUrl(url);
  hook(url);
  return Promise.resolve();
}

/** A token endpoint call. It goes through the same Rust `send` as every other request, so there are no CORS limits. */
async function tokenCall(cfg: OAuthConfig, params: Record<string, string>, previous?: Token): Promise<Token> {
  const { headers, body } = tokenRequest(cfg, params);
  let res: { status: number; body: string };
  try {
    res = await host.send({ method: "POST", url: cfg.tokenUrl, headers: headers.map(([k, v]) => `${k}: ${v}`).join("\n"), bodyType: "text", body, vars: "", auth: { type: "none" } });
  } catch (e) {
    throw new Error(`Couldn't reach the token endpoint: ${message(e)}`);
  }
  return parseToken(res.status, res.body, Date.now(), previous);
}

/** Opens the provider's sign-in page in the browser and waits for it to redirect back with a code. */
async function authorizationCode(config: OAuthConfig, onUrl?: (url: string) => void): Promise<Token> {
  // A web page can't listen on a port: there the provider comes back to a page of the app instead.
  const page = host.oauthRedirect?.();
  const cfg = page ? { ...config, redirectUri: page } : config;
  const { port, path } = page ? { port: 0, path: "" } : redirectTarget(cfg.redirectUri);
  const state = randomString(24); // sent out and checked on the way back, so a redirect we didn't ask for is ignored
  const pkce = cfg.pkce ? await newPkce() : null;
  await host.oauthListen(port); // listening before the browser opens, so the redirect can't arrive early
  const url = authorizeUrl(cfg, state, pkce?.challenge);
  onUrl?.(url);
  const waiting = host.oauthWait(path, state, 180);
  open(url).catch(() => {}); // with no browser to open, the link shown in the app still works
  const code = await waiting;
  return tokenCall(cfg, {
    grant_type: "authorization_code",
    code,
    redirect_uri: cfg.redirectUri,
    ...(pkce ? { code_verifier: pkce.verifier } : {}),
  });
}

/** What to send as a request's auth: an OAuth 2.0 setting becomes its token as Bearer (fetched or refreshed if needed, never through the browser); anything else is unchanged. May throw. */
export async function authForSend(auth: unknown, vars: string): Promise<unknown> {
  if (typeof auth !== "object" || auth === null || (auth as { type?: unknown }).type !== "oauth2") return auth;
  return { type: "bearer", token: await acquireToken(auth as OAuthConfig, vars, { interactive: false }) };
}

/**
 * An access token for these settings. Uses the saved one while it is valid, refreshes it if it ran out and there is a
 * refresh token, and otherwise gets a new one: straight away for client credentials, through the browser for
 * authorization code (only when `interactive`, i.e. the user asked for it).
 */
export async function acquireToken(
  auth: OAuthConfig,
  vars: string,
  opts: { interactive: boolean; force?: boolean; onUrl?: (url: string) => void },
): Promise<string> {
  const cfg = resolveConfig(auth, vars);
  const store = tokenStore(localStorage);
  const saved = opts.force ? null : store.get(cfg);
  if (saved && !isExpired(saved, Date.now())) return saved.accessToken;

  if (saved?.refreshToken) {
    try {
      const t = await tokenCall(cfg, { grant_type: "refresh_token", refresh_token: saved.refreshToken, ...(cfg.scope ? { scope: cfg.scope } : {}) }, saved);
      store.set(cfg, t);
      return t.accessToken;
    } catch {
      // Refresh refused (revoked, expired): carry on and get a fresh token instead.
    }
  }
  if (cfg.grant === "authorization_code" && !opts.interactive) {
    throw new Error("OAuth 2.0: there's no valid token. Open the Auth tab and click Get new token.");
  }
  const t =
    cfg.grant === "client_credentials"
      ? await tokenCall(cfg, { grant_type: "client_credentials", ...(cfg.scope ? { scope: cfg.scope } : {}) })
      : await authorizationCode(cfg, opts.onUrl);
  store.set(cfg, t);
  return t.accessToken;
}
