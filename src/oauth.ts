import type { Auth } from "./Auth.tsx";
import { resolveVars } from "./vars.ts";

// shortcut: client credentials and authorization code (with or without PKCE) only; password and implicit grants are
// deprecated, and device code isn't built.
export type OAuthConfig = {
  grant: "client_credentials" | "authorization_code";
  tokenUrl: string;
  /** Only for authorization_code. */
  authUrl: string;
  clientId: string;
  clientSecret: string;
  scope: string;
  /** Where the client id and secret go in the token request: an Authorization: Basic header, or the form body. */
  clientAuth: "basic" | "body";
  /** Only for authorization_code. */
  pkce: boolean;
  /** Where the browser is sent back to; the app listens there. Only for authorization_code. */
  redirectUri: string;
};
export type Token = { accessToken: string; refreshToken?: string; /** ms since epoch; absent when the server gave none */ expiresAt?: number; scope?: string };

export const DEFAULT_REDIRECT = "http://127.0.0.1:8765/callback";
const SKEW_MS = 30_000; // treat a token as expired a little early, so it doesn't lapse mid-request

// ---- PKCE and random values ----
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function randomString(bytes = 32): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return base64url(b);
}
/** RFC 7636 S256: base64url(sha256(verifier)). */
export async function challengeFor(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}
export async function newPkce() {
  const verifier = randomString(48); // 64 characters; the RFC allows 43 to 128
  return { verifier, challenge: await challengeFor(verifier) };
}

// ---- URLs and requests ----
export function authorizeUrl(cfg: OAuthConfig, state: string, challenge?: string): string {
  const u = new URL(cfg.authUrl);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", cfg.clientId);
  u.searchParams.set("redirect_uri", cfg.redirectUri);
  u.searchParams.set("state", state);
  if (cfg.scope.trim()) u.searchParams.set("scope", cfg.scope.trim());
  if (challenge) {
    u.searchParams.set("code_challenge", challenge);
    u.searchParams.set("code_challenge_method", "S256");
  }
  return u.toString();
}

/** Headers and form body for a token endpoint POST, with the client credentials where the config says. */
export function tokenRequest(cfg: OAuthConfig, params: Record<string, string>) {
  const body = new URLSearchParams(params);
  const headers: [string, string][] = [["Content-Type", "application/x-www-form-urlencoded"], ["Accept", "application/json"]];
  if (cfg.clientAuth === "basic" && cfg.clientSecret) {
    headers.push(["Authorization", "Basic " + btoa(String.fromCharCode(...new TextEncoder().encode(`${cfg.clientId}:${cfg.clientSecret}`)))]);
  } else {
    if (cfg.clientId) body.set("client_id", cfg.clientId); // also how a public client (no secret) identifies itself
    if (cfg.clientSecret) body.set("client_secret", cfg.clientSecret);
  }
  return { headers, body: body.toString() };
}

/** The token from a token endpoint response, or an Error saying what the server said. */
export function parseToken(status: number, text: string, now: number, previous?: Token): Token {
  let j: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(text);
    j = typeof parsed === "object" && parsed !== null ? parsed : null;
  } catch {}
  if (j?.error) throw new Error(`${String(j.error)}${j.error_description ? ": " + String(j.error_description) : ""}`);
  if (status >= 400) throw new Error(`The token endpoint answered HTTP ${status}: ${text.slice(0, 200)}`);
  if (typeof j?.access_token !== "string" || !j.access_token) throw new Error("The token response had no access_token.");
  const seconds = Number(j.expires_in);
  return {
    accessToken: j.access_token,
    // A refresh response often leaves the refresh token out, meaning "keep using the old one".
    refreshToken: typeof j.refresh_token === "string" && j.refresh_token ? j.refresh_token : previous?.refreshToken,
    expiresAt: j.expires_in !== undefined && Number.isFinite(seconds) && seconds > 0 ? now + seconds * 1000 : undefined,
    scope: typeof j.scope === "string" ? j.scope : undefined,
  };
}

export const isExpired = (t: Token, now: number) => t.expiresAt !== undefined && now >= t.expiresAt - SKEW_MS;

export function tokenStatus(t: Token | null, now: number): string {
  if (!t) return "No token yet";
  if (isExpired(t, now)) return t.refreshToken ? "Token expired (will be refreshed when you send)" : "Token expired";
  return t.expiresAt === undefined ? "Token ready (no expiry given)" : `Token valid until ${new Date(t.expiresAt).toLocaleTimeString()}`;
}

// ---- settings ----
/** The settings with {{variables}} filled in. Nothing is checked, so it is safe on a half-filled form. */
export function fillVars<T extends OAuthConfig>(cfg: T, vars: string): T {
  const r = (s: string) => resolveVars(s, vars).trim();
  return { ...cfg, tokenUrl: r(cfg.tokenUrl), authUrl: r(cfg.authUrl), clientId: r(cfg.clientId), clientSecret: resolveVars(cfg.clientSecret, vars), scope: r(cfg.scope), redirectUri: r(cfg.redirectUri) };
}

/** Variables filled in, and the pieces that are needed checked. Throws an Error that says which one is missing. */
export function resolveConfig(cfg: OAuthConfig, vars: string): OAuthConfig {
  const c = fillVars(cfg, vars);
  const web = (what: string, value: string) => {
    if (!value) throw new Error(`OAuth 2.0: fill in the ${what}.`);
    let ok = false;
    try {
      ok = /^https?:$/.test(new URL(value).protocol);
    } catch {}
    if (!ok) throw new Error(`OAuth 2.0: the ${what} isn't a valid http(s) URL: ${value}`);
  };
  web("Token URL", c.tokenUrl);
  if (!c.clientId) throw new Error("OAuth 2.0: fill in the Client ID.");
  if (c.grant === "authorization_code") {
    web("Authorization URL", c.authUrl);
    redirectTarget(c.redirectUri);
  }
  return c;
}

/** Port and path the app must listen on for the redirect. Loopback only, with an explicit port. */
export function redirectTarget(uri: string): { port: number; path: string } {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    throw new Error(`OAuth 2.0: the Callback URL isn't a valid URL: ${uri}`);
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname)) {
    throw new Error("OAuth 2.0: the Callback URL must be on this computer, like http://127.0.0.1:8765/callback.");
  }
  if (!u.port) throw new Error("OAuth 2.0: the Callback URL needs a port, like http://127.0.0.1:8765/callback.");
  return { port: Number(u.port), path: u.pathname };
}

// ---- token storage ----
// Tokens are kept out of request files (which may go into git); this is the webview's local storage.
type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };
export const tokenKey = (c: OAuthConfig) => "oauth-token:" + JSON.stringify([c.grant, c.tokenUrl, c.clientId, c.scope]);

export function tokenStore(storage: Storage) {
  return {
    get(c: OAuthConfig): Token | null {
      try {
        const t = JSON.parse(storage.getItem(tokenKey(c)) ?? "");
        return typeof t?.accessToken === "string" ? (t as Token) : null;
      } catch {
        return null;
      }
    },
    set: (c: OAuthConfig, t: Token) => storage.setItem(tokenKey(c), JSON.stringify(t)),
    clear: (c: OAuthConfig) => storage.removeItem(tokenKey(c)),
  };
}

/** The auth to use where only plain auth is understood (the Code panel): an OAuth 2.0 setting becomes its token as Bearer. */
export function asBearer(auth: Auth, token: Token | null): Auth {
  if (auth.type !== "oauth2") return auth;
  return token ? { type: "bearer", token: token.accessToken } : { type: "none" };
}
