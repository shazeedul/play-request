import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRequest, scriptPayload, type Payload } from "./request.ts";

// Mirrors the tests in src-tauri/src/http.rs, so the Rust and TypeScript builders are held to the same cases.
const req = (o: Partial<Payload> = {}): Payload => ({ method: "GET", url: "x.io", headers: "", bodyType: "none", body: "", vars: "", ...o });
const header = (p: ReturnType<typeof prepareRequest>, name: string) => p.headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

test("variables fill the URL, headers and body; the first definition wins; unknown names stay; no scheme means http", () => {
  const p = prepareRequest(req({ method: "POST", url: "{{host}}/p?a=1&q={{missing}}", headers: "x-custom: {{a}}", bodyType: "json", body: '{"a":"{{v}}"}', vars: "host: api.example.com\nv: 7\nv: 8\na: 1" }));
  assert.equal(p.method, "POST");
  assert.equal(p.url, "http://api.example.com/p?a=1&q={{missing}}"); // an unknown name stays as typed (a query string keeps braces)
  assert.equal(p.body, '{"a":"7"}');
  assert.equal(header(p, "Content-Type"), "application/json");
  assert.equal(header(p, "x-custom"), "1");
  assert.equal(prepareRequest(req({ url: "HTTPS://Secure.io/a" })).url, "https://secure.io/a"); // an existing scheme is kept
});

test("no body means no body and no content type, and the URL gets a path", () => {
  const p = prepareRequest(req());
  assert.deepEqual([p.url, p.body, p.headers.length], ["http://x.io/", null, 0]);
  assert.equal(prepareRequest(req({ method: "POST", bodyType: "text", body: "hi" })).headers[0][1], "text/plain");
  assert.equal(prepareRequest(req({ method: "POST", bodyType: "json", body: "" })).body, ""); // an empty body is still a body
});

test("a typed Content-Type wins over the default", () => {
  const p = prepareRequest(req({ method: "POST", headers: "content-type: application/xml", bodyType: "text", body: "<a/>" }));
  assert.deepEqual(p.headers.filter(([k]) => k.toLowerCase() === "content-type"), [["content-type", "application/xml"]]);
});

test("bearer, basic and API key auth", () => {
  const authed = (auth: unknown, extra: Partial<Payload> = {}) => prepareRequest(req({ auth, ...extra }));
  assert.equal(header(authed({ type: "bearer", token: "{{t}}" }, { vars: "t: abc" }), "authorization"), "Bearer abc");
  assert.equal(header(authed({ type: "basic", username: "user", password: "pass" }), "authorization"), "Basic dXNlcjpwYXNz");
  assert.equal(header(authed({ type: "basic", username: "ü", password: "p" }), "authorization"), "Basic " + Buffer.from("ü:p").toString("base64")); // UTF-8, not Latin-1
  assert.equal(header(authed({ type: "apiKey", key: "X-Api-Key", value: "k1", in: "header" }), "x-api-key"), "k1");
  const q = authed({ type: "apiKey", key: "key", value: "v 1", in: "query" }, { url: "x.io/p?a=1" });
  assert.equal(q.url, "http://x.io/p?a=1&key=v+1"); // appended after the existing query
  assert.equal(header(q, "authorization"), undefined);
});

test("a typed header wins, blank credentials are skipped, and none/oauth2/old files add nothing", () => {
  const typed = prepareRequest(req({ headers: "Authorization: manual", auth: { type: "bearer", token: "abc" } }));
  assert.deepEqual(typed.headers, [["Authorization", "manual"]]);
  const key = prepareRequest(req({ headers: "x-api-key: mine", auth: { type: "apiKey", key: "X-API-KEY", value: "k", in: "header" } }));
  assert.deepEqual(key.headers, [["x-api-key", "mine"]]);
  for (const blank of [
    { type: "bearer", token: "" },
    { type: "basic", username: "", password: "" },
    { type: "apiKey", key: "", value: "v", in: "header" },
    { type: "apiKey", key: "", value: "v", in: "query" },
    { type: "none" },
    { type: "oauth2", grant: "client_credentials", tokenUrl: "https://x/t", clientId: "c", clientSecret: "s" },
    {},
    undefined,
    null,
  ]) {
    const p = prepareRequest(req({ url: "x.io/x", auth: blank }));
    assert.deepEqual([p.url, p.headers.length], ["http://x.io/x", 0], JSON.stringify(blank));
  }
});

test("problems are reported plainly", () => {
  assert.throws(() => prepareRequest(req({ url: "http://" })), /^Error: Invalid URL "http:\/\/"/);
  assert.throws(() => prepareRequest(req({ url: "http://exa mple.com" })), /Invalid URL/);
  assert.throws(() => prepareRequest(req({ method: "GE T" })), /Invalid method "GE T"/);
  assert.throws(() => prepareRequest(req({ auth: { type: "digest" } })), /Unsupported auth type "digest"/);
});

test("scriptPayload: pm.sendRequest goes out as a text body with its headers on one line each, and no auth", () => {
  const p = scriptPayload({ method: "POST", url: "{{base}}/x", headers: [["A", "1\n2"], ["B", "3"]], body: "hi" }, "base: http://h");
  assert.deepEqual([p.method, p.url, p.headers, p.bodyType, p.body, p.auth], ["POST", "{{base}}/x", "A: 1 2\nB: 3", "text", "hi", { type: "none" }]);
  assert.equal(p.vars, "base: http://h");
  assert.equal(scriptPayload({ method: "GET", url: "x", headers: [], body: null }, "").bodyType, "none");
  assert.equal(prepareRequest(p).url, "http://h/x"); // and it prepares like any other request
});
