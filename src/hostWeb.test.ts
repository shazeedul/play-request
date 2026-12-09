import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "./collectionStore.ts";
import { createWebHost, describeFailure } from "./hostWeb.ts";
import { createTauriHost } from "./hostTauri.ts";

type Call = { url: string; init: RequestInit };

function webHost(o: { respond?: (url: string) => Response | Promise<Response>; typed?: string | null; protocol?: string } = {}) {
  const calls: Call[] = [];
  const opened: string[] = [];
  const prompts: string[] = [];
  const host = createWebHost({
    store: memoryStore(),
    fetch: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return (o.respond ?? (() => new Response("ok")))(String(input));
    },
    prompt: (m) => (prompts.push(m), o.typed === undefined ? null : o.typed),
    openLink: (u) => void opened.push(u),
    pageProtocol: () => o.protocol ?? "http:",
  });
  return { host, calls, opened, prompts };
}
const base = { method: "GET", url: "http://api.test/x", headers: "", bodyType: "none", body: "", vars: "" };
/** What a call rejects with. (`assert.rejects` won't take a string that equals the rejection, so compare it directly.) */
const failure = (p: Promise<unknown>) => p.then(() => assert.fail("should have been refused"), (e: unknown) => e);

test("send: the request is built like the desktop app builds it, and the answer has the same shape", async () => {
  const { host, calls } = webHost({ respond: () => new Response("héllo", { status: 201, headers: { "x-test": "yes", "content-type": "text/plain" } }) });
  const res = await host.send({
    method: "POST", url: "{{base}}/items?x=1", headers: "X-A: {{a}}", bodyType: "json", body: '{"a":{{a}}}',
    vars: "base: api.test\na: 1", auth: { type: "bearer", token: "tok" },
  });
  assert.equal(calls[0].url, "http://api.test/items?x=1");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.body, '{"a":1}');
  assert.deepEqual(calls[0].init.headers, [["Authorization", "Bearer tok"], ["Content-Type", "application/json"], ["X-A", "1"]]);
  assert.equal(calls[0].init.redirect, "follow");
  assert.deepEqual([res.status, res.statusText, res.body, res.size], [201, "Created", "héllo", 6]); // size is bytes, not characters
  assert.deepEqual(res.headers.filter(([k]) => k === "x-test"), [["x-test", "yes"]]);
  assert.equal(typeof res.ms, "number");
  assert.equal((await webHost({ respond: () => new Response("", { status: 404 }) }).host.send(base)).statusText, "Not Found");
  assert.equal((await webHost({ respond: () => new Response("", { status: 299 }) }).host.send(base)).statusText, ""); // an unknown code has no phrase
});

test("a refused or unreachable server is explained: the browser can't say which, so the message covers CORS", async () => {
  for (const message of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"]) {
    const { host } = webHost({ respond: () => Promise.reject(new TypeError(message)) });
    const err = await host.send(base).then(() => null, (e) => e);
    assert.equal(typeof err, "string", "rejects with text, like a Rust command");
    assert.match(err, /^The browser couldn't complete this request to http:\/\/api\.test\. Either the server isn't reachable, or it doesn't allow requests from this web app \(CORS\)/);
    assert.match(err, /The desktop app has no such limit\.$/);
    assert.ok(!err.includes("https"), "no https hint on an http page");
  }
  // An https page can't call an http address at all.
  const mixed = await webHost({ protocol: "https:", respond: () => Promise.reject(new TypeError("Failed to fetch")) }).host.send(base).catch((e) => e);
  assert.match(mixed, /This page is https, and a browser won't call an http address from it\./);
  const secure = await webHost({ protocol: "https:", respond: () => Promise.reject(new TypeError("Failed to fetch")) }).host.send({ ...base, url: "https://api.test/x" }).catch((e) => e);
  assert.ok(!secure.includes("This page is https"));

  assert.equal(describeFailure(new DOMException("timed out", "TimeoutError"), "http://x", "http:"), "The request took longer than 30 seconds.");
  assert.equal(describeFailure(new TypeError("Invalid header name"), "http://x", "http:"), "Invalid header name"); // other problems pass through
  assert.equal(describeFailure("odd", "http://x", "http:"), "odd");
});

test("problems building the request are plain text too", async () => {
  const { host, calls } = webHost();
  await assert.rejects(host.send({ ...base, url: "http://" }), (e) => typeof e === "string" && e.startsWith('Invalid URL "http://"'));
  assert.equal(await failure(host.send({ ...base, auth: { type: "digest" } })), 'Unsupported auth type "digest".');
  assert.equal(calls.length, 0, "nothing was sent");
  const p = await host.prepareRequest({ ...base, method: "POST", bodyType: "text", body: "hi", vars: "" });
  assert.deepEqual(p, { method: "POST", url: "http://api.test/x", headers: [["Content-Type", "text/plain"]], body: "hi" });
  await assert.rejects(host.prepareRequest({ ...base, url: "http://" }), (e) => typeof e === "string");
});

test("collections live in the store, with the rules of a folder, and errors are plain text", async () => {
  const { host } = webHost();
  await host.saveRequest({ root: "demo", old: null, name: "users/Get", content: "{}" });
  await host.saveRequest({ root: "demo", old: null, name: "A", content: '{"a":1}' });
  assert.deepEqual(await host.listRequests("demo"), ["A", "users/Get"]);
  assert.equal(await host.loadRequest("demo", "A"), '{"a":1}');
  assert.equal(await failure(host.saveRequest({ root: "demo", old: null, name: "a", content: "x" })), 'A request named "a" already exists');
  await assert.rejects(host.saveRequest({ root: "demo", old: null, name: "../x", content: "x" }), (e) => typeof e === "string" && e.startsWith("Invalid request name"));
  await host.deleteRequest("demo", "A");
  assert.deepEqual(await host.listRequests("demo"), ["users/Get"]);
  assert.deepEqual(await host.listRequests("other"), []);
});

test("the collection prompt: a name, cleaned up, or nothing when cancelled", async () => {
  assert.equal(await webHost({ typed: "  My API " }).host.pickFolder("Name?"), "My API");
  assert.equal(await webHost({ typed: "a/b\\c" }).host.pickFolder("Name?"), "a-b-c"); // a collection name can't hold a path
  assert.equal(await webHost({ typed: null }).host.pickFolder("Name?"), null);
  assert.equal(await webHost({ typed: "   " }).host.pickFolder("Name?"), null);
  const w = webHost({ typed: "x" });
  await w.host.pickFolder("Name of the collection");
  assert.deepEqual(w.prompts, ["Name of the collection"]);
});

test("what a browser tab can't do says so, and links open in a new tab", async () => {
  const { host, opened } = webHost();
  assert.equal(host.platform.web, true);
  await assert.rejects(host.oauthListen(8765), (e) => typeof e === "string" && /authorization code grant needs the desktop app/.test(e) && /Client credentials work/.test(e));
  assert.equal(await failure(host.oauthWait("/cb", "s", 5)), "OAuth 2.0 sign-in needs the desktop app: a browser tab can't do it.");
  assert.equal(await failure(host.mockStart({ routes: [], port: 0, cors: false, delayMs: 0 })), "The mock server needs the desktop app: a browser tab can't do it.");
  await host.oauthCancel();
  await host.mockStop();
  assert.deepEqual(await host.mockLog(0), { entries: [], next: 0, running: false, port: 0 });
  await host.openUrl("https://example.com/auth");
  assert.deepEqual(opened, ["https://example.com/auth"]);
});

test("the web host offers exactly what the desktop host does", () => {
  const web = createWebHost({ store: memoryStore(), fetch, prompt: () => null, openLink: () => {}, pageProtocol: () => "http:" });
  const desktop = createTauriHost({ invoke: async () => undefined as never, pickFolder: async () => null, openUrl: async () => {} });
  assert.deepEqual(Object.keys(web).sort(), Object.keys(desktop).sort());
});
