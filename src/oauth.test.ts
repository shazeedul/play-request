import { test } from "node:test";
import assert from "node:assert/strict";
import {
  asBearer, authorizeUrl, challengeFor, isExpired, newPkce, parseToken, randomString, redirectTarget, resolveConfig, tokenRequest, tokenStatus, tokenStore,
  type OAuthConfig,
} from "./oauth.ts";

const cfg: OAuthConfig = {
  grant: "authorization_code", tokenUrl: "https://auth.example.com/oauth/token", authUrl: "https://auth.example.com/authorize?audience=api",
  clientId: "my id", clientSecret: "s3:cret", scope: " read write ", clientAuth: "basic", pkce: true, redirectUri: "http://127.0.0.1:8765/callback",
};

test("PKCE: the RFC 7636 test vector, and fresh values are the right shape", async () => {
  assert.equal(await challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const p = await newPkce();
  assert.match(p.verifier, /^[A-Za-z0-9_-]{64}$/);
  assert.equal(p.challenge, await challengeFor(p.verifier));
  assert.notEqual(randomString(), randomString());
  assert.match(randomString(24), /^[A-Za-z0-9_-]{32}$/);
});

test("authorization URL keeps the provider's own query and adds the OAuth parameters", () => {
  const u = new URL(authorizeUrl(cfg, "STATE1", "CHAL"));
  assert.equal(u.origin + u.pathname, "https://auth.example.com/authorize");
  assert.deepEqual(Object.fromEntries(u.searchParams), {
    audience: "api", response_type: "code", client_id: "my id", redirect_uri: "http://127.0.0.1:8765/callback", state: "STATE1",
    scope: "read write", code_challenge: "CHAL", code_challenge_method: "S256",
  });
  const plain = new URL(authorizeUrl({ ...cfg, scope: "" }, "S"));
  assert.equal(plain.searchParams.has("scope") || plain.searchParams.has("code_challenge"), false);
});

test("token requests put the client credentials where the config says", () => {
  const basic = tokenRequest(cfg, { grant_type: "authorization_code", code: "c d" });
  assert.equal(basic.body, "grant_type=authorization_code&code=c+d");
  assert.deepEqual(basic.headers, [
    ["Content-Type", "application/x-www-form-urlencoded"], ["Accept", "application/json"],
    ["Authorization", "Basic " + Buffer.from("my id:s3:cret").toString("base64")],
  ]);
  const inBody = tokenRequest({ ...cfg, clientAuth: "body" }, { grant_type: "client_credentials" });
  assert.equal(inBody.body, "grant_type=client_credentials&client_id=my+id&client_secret=s3%3Acret");
  assert.ok(!inBody.headers.some(([k]) => k === "Authorization"));
  // A public client (no secret) sends only its id, whichever mode is chosen.
  assert.equal(tokenRequest({ ...cfg, clientSecret: "" }, { code: "x" }).body, "code=x&client_id=my+id");
});

test("token responses: success, expiry, kept refresh token, and the server's own error", () => {
  const t = parseToken(200, '{"access_token":"A","refresh_token":"R","expires_in":3600,"scope":"read"}', 1000);
  assert.deepEqual(t, { accessToken: "A", refreshToken: "R", expiresAt: 1000 + 3_600_000, scope: "read" });
  assert.equal(parseToken(200, '{"access_token":"B","expires_in":"60"}', 0, t).refreshToken, "R"); // kept from before
  assert.equal(parseToken(200, '{"access_token":"B","refresh_token":"R2"}', 0, t).refreshToken, "R2");
  assert.equal(parseToken(200, '{"access_token":"B"}', 0).expiresAt, undefined);
  assert.equal(parseToken(200, '{"access_token":"B","expires_in":0}', 0).expiresAt, undefined);

  assert.throws(() => parseToken(400, '{"error":"invalid_grant","error_description":"Code expired"}', 0), /^Error: invalid_grant: Code expired$/);
  assert.throws(() => parseToken(200, '{"error":"invalid_client"}', 0), /invalid_client/);
  assert.throws(() => parseToken(502, "<html>bad gateway</html>", 0), /HTTP 502: <html>bad gateway/);
  assert.throws(() => parseToken(200, "not json", 0), /no access_token/);
  assert.throws(() => parseToken(200, '{"token_type":"bearer"}', 0), /no access_token/);
});

test("expiry has a safety margin; status text; storage round trip", () => {
  assert.equal(isExpired({ accessToken: "A" }, 1e15), false); // no expiry given
  assert.equal(isExpired({ accessToken: "A", expiresAt: 100_000 }, 69_999), false);
  assert.equal(isExpired({ accessToken: "A", expiresAt: 100_000 }, 70_000), true); // 30 s before the end
  assert.equal(tokenStatus(null, 0), "No token yet");
  assert.match(tokenStatus({ accessToken: "A", expiresAt: 1 }, 5e6), /^Token expired$/);
  assert.match(tokenStatus({ accessToken: "A", refreshToken: "R", expiresAt: 1 }, 5e6), /refreshed/);
  assert.match(tokenStatus({ accessToken: "A", expiresAt: 5e6 }, 0), /^Token valid until /);
  assert.match(tokenStatus({ accessToken: "A" }, 0), /no expiry/);

  const mem = new Map<string, string>();
  const store = tokenStore({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) });
  const t = { accessToken: "A", refreshToken: "R" };
  assert.equal(store.get(cfg), null);
  store.set(cfg, t);
  assert.deepEqual(store.get(cfg), t);
  assert.equal(store.get({ ...cfg, scope: "other" }), null); // different settings, different token
  mem.set([...mem.keys()][0], "garbage");
  assert.equal(store.get(cfg), null);
  store.set(cfg, t);
  store.clear(cfg);
  assert.equal(store.get(cfg), null);
});

test("settings: variables are filled in, and problems say what to fix", () => {
  const vars = "id: abc\nsecret: shh\nbase: https://auth.io";
  const c = resolveConfig({ ...cfg, tokenUrl: "{{base}}/token", authUrl: "{{base}}/authorize", clientId: " {{id}} ", clientSecret: "{{secret}}", scope: "{{missing}}" }, vars);
  assert.deepEqual([c.tokenUrl, c.authUrl, c.clientId, c.clientSecret, c.scope], ["https://auth.io/token", "https://auth.io/authorize", "abc", "shh", "{{missing}}"]);
  assert.throws(() => resolveConfig({ ...cfg, tokenUrl: "" }, ""), /fill in the Token URL/);
  assert.throws(() => resolveConfig({ ...cfg, tokenUrl: "ftp://x" }, ""), /Token URL isn't a valid http\(s\) URL/);
  assert.throws(() => resolveConfig({ ...cfg, tokenUrl: "{{base}}/t" }, ""), /isn't a valid http\(s\) URL: \{\{base\}\}\/t/);
  assert.throws(() => resolveConfig({ ...cfg, clientId: "" }, ""), /fill in the Client ID/);
  assert.throws(() => resolveConfig({ ...cfg, authUrl: "" }, ""), /fill in the Authorization URL/);
  // Client credentials need neither an authorization URL nor a callback.
  resolveConfig({ ...cfg, grant: "client_credentials", authUrl: "", redirectUri: "" }, "");

  assert.deepEqual(redirectTarget("http://127.0.0.1:8765/callback"), { port: 8765, path: "/callback" });
  assert.deepEqual(redirectTarget("http://localhost:3000/"), { port: 3000, path: "/" });
  assert.throws(() => redirectTarget("https://127.0.0.1:8765/cb"), /must be on this computer/);
  assert.throws(() => redirectTarget("http://example.com:8765/cb"), /must be on this computer/);
  assert.throws(() => redirectTarget("http://127.0.0.1/cb"), /needs a port/);
  assert.throws(() => redirectTarget("not a url"), /isn't a valid URL/);
});

test("for plain-auth consumers an OAuth 2.0 setting becomes its token", () => {
  const oauth = { type: "oauth2" as const, ...cfg };
  assert.deepEqual(asBearer(oauth, { accessToken: "A" }), { type: "bearer", token: "A" });
  assert.deepEqual(asBearer(oauth, null), { type: "none" });
  assert.deepEqual(asBearer({ type: "basic", username: "u", password: "p" }, { accessToken: "A" }), { type: "basic", username: "u", password: "p" });
});
