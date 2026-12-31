import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryStore } from "./collectionStore.ts";
import { createWebHost, describeFailure } from "./hostWeb.ts";
import { createTauriHost } from "./hostTauri.ts";
import { withAgent } from "./hostAgent.ts";
import type { Agent } from "./agent";

type Call = { url: string; init: RequestInit };

function webHost(o: { respond?: (url: string, init?: RequestInit) => Response | Promise<Response>; typed?: string | null; protocol?: string } = {}) {
  const calls: Call[] = [];
  const opened: string[] = [];
  const prompts: string[] = [];
  const downloads: [string, string | Uint8Array][] = [];
  const kept = new Map<string, string>();
  const host = createWebHost({
    store: memoryStore(),
    storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) },
    fetch: async (input, init) => {
      calls.push({ url: String(input), init: init ?? {} });
      return (o.respond ?? (() => new Response("ok")))(String(input), init);
    },
    prompt: (m) => (prompts.push(m), o.typed === undefined ? null : o.typed),
    openLink: (u) => void opened.push(u),
    pageProtocol: () => o.protocol ?? "http:",
    download: (name, text) => void downloads.push([name, text]),
  });
  return { host, calls, opened, prompts, downloads, kept };
}

test("saving a file in a browser is a download, and says where it went", async () => {
  const { host, downloads } = webHost();
  assert.equal(await host.saveFile("My API.postman_collection.json", "{}"), "your browser's downloads");
  assert.deepEqual(downloads, [["My API.postman_collection.json", "{}"]]);
});
test("the session token is kept in this browser's storage, and saving null removes it", async () => {
  const { host, kept } = webHost();
  assert.equal(await host.sessionToken(), null);
  await host.saveSessionToken("tok");
  assert.deepEqual([...kept], [["session", "tok"]]);
  assert.equal(await host.sessionToken(), "tok");
  await host.saveSessionToken(null);
  assert.equal(await host.sessionToken(), null);
  assert.equal(kept.size, 0);
});

test("the token stays in the browser with the agent connected too: the agent's keychain is never asked", async () => {
  const { host: web, kept } = webHost();
  const asked: string[] = [];
  const agent = { ready: () => true, call: async (command: string) => (asked.push(command), null as never) } as unknown as Agent;
  const host = withAgent(web, agent);
  await host.saveSessionToken("tok");
  assert.equal(await host.sessionToken(), "tok");
  assert.deepEqual([...kept], [["session", "tok"]]);
  assert.deepEqual(asked, []);
});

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
    assert.match(err, /Connect the local agent \(Local agent, under Settings\) and this request goes through, or use the desktop app\.$/);
    assert.ok(!err.includes("https"), "no https hint on an http page");
  }
  // An https page can't call an http address at all.
  const mixed = await webHost({ protocol: "https:", respond: () => Promise.reject(new TypeError("Failed to fetch")) }).host.send(base).catch((e) => e);
  assert.match(mixed, /This page is https, and a browser won't call an http address from it\./);
  const secure = await webHost({ protocol: "https:", respond: () => Promise.reject(new TypeError("Failed to fetch")) }).host.send({ ...base, url: "https://api.test/x" }).catch((e) => e);
  assert.ok(!secure.includes("This page is https"));

  assert.equal(describeFailure(new DOMException("timed out", "TimeoutError"), "http://x", "http:"), "The request took longer than 30 s and was stopped. Change the timeout in the request's Settings tab.");
  assert.match(describeFailure(new DOMException("timed out", "TimeoutError"), "http://x", "http:", 5), /longer than 5 s/);
  assert.equal(describeFailure(new DOMException("aborted", "AbortError"), "http://x", "http:"), "Request cancelled.");
  assert.equal(describeFailure(new TypeError("Invalid header name"), "http://x", "http:"), "Invalid header name"); // other problems pass through
  assert.equal(describeFailure("odd", "http://x", "http:"), "odd");
});

test("files: a browser has no path to read, so sending one is refused, while the snippet still shows where it goes", async () => {
  const { host, calls } = webHost();
  const form = { ...base, method: "POST", bodyType: "formdata", body: "note: hi\nphoto: @C:\\pics\\me.png" };
  const refused = "Sending a file needs the desktop app or the local agent: a browser tab can't do it.";
  assert.equal(await failure(host.send(form)), refused);
  assert.equal(await failure(host.send({ ...base, bodyType: "binary", body: "/x/blob.bin" })), refused);
  assert.equal(calls.length, 0, "nothing was sent");
  const p = await host.prepareRequest(form);
  assert.match(p.body!, /name="photo"; filename="me\.png"\r\nContent-Type: image\/png\r\n\r\n<file: C:\\pics\\me\.png>\r\n/);
  assert.equal(p.bytes, undefined);
  // A form of text only, even one with an escaped @, goes out as before; and a browser can't pick a file.
  await host.send({ ...base, method: "POST", bodyType: "formdata", body: "a: \\@b" });
  assert.equal(calls.length, 1);
  assert.equal(await host.pickFile("Choose"), null);
});

/** A server that never answers, but stops when the request is aborted, as fetch does. */
const silent = (_url: string, init?: RequestInit) => new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));

test("settings: the timeout and redirect choice reach fetch, and a browser can't skip the certificate check", async () => {
  const normal = webHost();
  await normal.host.send(base);
  assert.equal(normal.calls[0].init.redirect, "follow");
  assert.ok(normal.calls[0].init.signal, "30 s by default");

  const none = webHost();
  await none.host.send({ ...base, settings: { timeoutSecs: 0, verifySsl: false } });
  assert.equal(none.calls[0].init.signal, undefined, "0 waits for ever");
  assert.equal(none.calls[0].init.redirect, "follow"); // verifySsl has nothing to do in a browser, and the request still goes out

  const manual = webHost();
  await manual.host.send({ ...base, settings: { followRedirects: false } });
  assert.equal(manual.calls[0].init.redirect, "manual");

  // A browser answers "manual" with an opaque redirect: no status, no headers. Say so instead of showing an empty answer.
  const opaque = new Response(null);
  Object.defineProperty(opaque, "type", { value: "opaqueredirect" });
  const hidden = await failure(webHost({ respond: () => opaque }).host.send({ ...base, settings: { followRedirects: false } }));
  assert.match(hidden as string, /a browser doesn't show a web page what a redirect says\. Turn on Follow redirects/);
});

test("a send that outlasts its timeout says so, with the timeout it had", async () => {
  const err = await failure(webHost({ respond: silent }).host.send({ ...base, settings: { timeoutSecs: 1 } }));
  assert.equal(err, "The request took longer than 1 s and was stopped. Change the timeout in the request's Settings tab.");
});

test("a send can be cancelled, before or after it starts", async () => {
  const c = new AbortController();
  const { host, calls } = webHost({ respond: silent });
  const sending = host.send(base, c.signal);
  c.abort();
  assert.equal(await failure(sending), "Request cancelled.");

  const done = new AbortController();
  done.abort();
  const before = webHost();
  assert.equal(await failure(before.host.send(base, done.signal)), "Request cancelled.");
  assert.equal(before.calls.length, 0, "an aborted signal sends nothing");
  assert.equal(calls.length, 1);
});

test("problems building the request are plain text too", async () => {
  const { host, calls } = webHost();
  await assert.rejects(host.send({ ...base, url: "http://" }), (e) => typeof e === "string" && e.startsWith('Invalid URL "http://"'));
  assert.equal(await failure(host.send({ ...base, auth: { type: "mystery" } })), 'Unsupported auth type "mystery".');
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
  assert.equal(await failure(host.oauthWait("/cb", "s", 5)), "OAuth 2.0 sign-in needs the desktop app or the local agent: a browser tab can't do it.");
  assert.equal(await failure(host.mockStart({ routes: [], port: 0, cors: false, delayMs: 0 })), "The mock server needs the desktop app or the local agent: a browser tab can't do it.");
  await host.oauthCancel();
  await host.mockStop();
  assert.deepEqual(await host.mockLog(0), { entries: [], next: 0, running: false, port: 0 });
  await host.openUrl("https://example.com/auth");
  assert.deepEqual(opened, ["https://example.com/auth"]);
});

test("the web host offers exactly what the desktop host does", () => {
  const web = createWebHost({ store: memoryStore(), fetch, prompt: () => null, openLink: () => {}, pageProtocol: () => "http:", download: () => {} });
  const desktop = createTauriHost({ invoke: async () => undefined as never, pickFolder: async () => null, pickFile: async () => null, pickSavePath: async () => null, openUrl: async () => {} });
  // Only a browser needs these: the desktop app opens folders and listens for OAuth redirects by itself.
  const browserOnly = ["allowFolder", "oauthRedirect", "openDiskFolder"];
  assert.deepEqual(Object.keys(web).filter((k) => !browserOnly.includes(k)).sort(), Object.keys(desktop).sort());
});

test("a folder's settings are kept in the browser's store like the files of a collection", async () => {
  const { host } = webHost();
  assert.equal(await host.loadFolder("demo", ""), "");
  await host.saveRequest({ root: "demo", old: null, name: "users/Get", content: "{}" });
  await host.saveFolder({ root: "demo", folder: "users", content: '{"auth":{"type":"none"}}' });
  assert.equal(await host.loadFolder("demo", "users"), '{"auth":{"type":"none"}}');
  assert.deepEqual(await host.listRequests("demo"), ["users/Get"]);
  assert.equal(await failure(host.loadFolder("demo", "../x")), 'Invalid folder name "../x": use letters, spaces and / for folders');
  await host.saveFolder({ root: "demo", folder: "users", content: "" });
  assert.equal(await host.loadFolder("demo", "users"), "");
});

test("a send says where its time went: preparing it, waiting for the answer, reading the body", async () => {
  const ticks = [100, 102.04, 152.04, 182.06]; // before preparing, sent, headers in, body read
  let i = 0;
  const host = createWebHost({
    store: memoryStore(), prompt: () => null, openLink: () => {}, pageProtocol: () => "http:", download: () => {},
    fetch: async () => new Response("ok"),
    now: () => ticks[Math.min(i++, ticks.length - 1)],
  });
  const res = await host.send(base);
  assert.deepEqual(res.timing, { prepare: 2, wait: 50, download: 30 });
  assert.equal(res.ms, 80); // the wait and the download, as before
});

test("in a browser too, a body that isn't text comes as base64, and a file to save can be bytes", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0xff]);
  const { host, downloads } = webHost({ respond: () => new Response(png, { headers: { "content-type": "image/png" } }) });
  const res = await host.send(base);
  assert.deepEqual([res.body, res.bodyBase64, res.size], ["", "iVBORwD/", 6]);
  await host.saveFile("pic.png", png);
  assert.deepEqual(downloads.at(-1), ["pic.png", png]);
});
