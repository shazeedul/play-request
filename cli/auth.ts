import { isExpired, parseToken, resolveConfig, tokenKey, tokenRequest, type OAuthConfig, type Token } from "../src/oauth.ts";
import type { Payload } from "../src/request.ts";
import type { ScriptResponseData } from "../src/scriptCore.ts";

/**
 * Turns a request's auth into what is sent, like `authForSend` in the app: an OAuth 2.0 setting becomes its token as
 * Bearer. Client credentials are fetched when needed and kept for the rest of the run. Authorization code needs a
 * browser sign-in, so it fails here with a message that says so.
 */
export function makeAuthFor(send: (p: Payload) => Promise<ScriptResponseData>) {
  const tokens = new Map<string, Token>();
  return async (auth: unknown, vars: string): Promise<unknown> => {
    if (typeof auth !== "object" || auth === null || (auth as { type?: unknown }).type !== "oauth2") return auth;
    const cfg = resolveConfig(auth as OAuthConfig, vars);
    if (cfg.grant !== "client_credentials") {
      throw new Error("OAuth 2.0 authorization code needs a browser sign-in, which the command line can't do. Use client credentials, or a Bearer token variable.");
    }
    const key = tokenKey(cfg);
    let token = tokens.get(key);
    if (!token || isExpired(token, Date.now())) {
      const { headers, body } = tokenRequest(cfg, { grant_type: "client_credentials", ...(cfg.scope ? { scope: cfg.scope } : {}) });
      let res: ScriptResponseData;
      try {
        res = await send({ method: "POST", url: cfg.tokenUrl, headers: headers.map(([k, v]) => `${k}: ${v}`).join("\n"), bodyType: "text", body, vars: "", auth: { type: "none" } });
      } catch (e) {
        throw new Error(`Couldn't reach the token endpoint: ${e instanceof Error ? e.message : String(e)}`);
      }
      token = parseToken(res.status, res.body, Date.now());
      tokens.set(key, token);
    }
    return { type: "bearer", token: token.accessToken };
  };
}
