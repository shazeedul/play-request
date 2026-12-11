import { test } from "node:test";
import assert from "node:assert/strict";
import { createAgent, DEFAULT_PORT } from "./agent.ts";
import { withAgent, isFolderPath } from "./hostAgent.ts";
import { createWebHost } from "./hostWeb.ts";
import { memoryStore } from "./collectionStore.ts";
import type { Host } from "./host.ts";

type Seen = { url: string; init: RequestInit };

/** A fake agent on the other end of `fetch`: answers /hello, and /rpc/<command> when the code is right. */
function fakeAgent(o: { running?: boolean; code?: string; answers?: Record<string, unknown> } = {}) {
  const seen: Seen[] = [];
  const running = { on: o.running ?? true };
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    if (!running.on) throw new TypeError("Failed to fetch");
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (url.endsWith("/hello")) return json(200, { agent: "play-request", version: "0", protocol: 1 });
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== `Bearer ${o.code ?? "good"}`) return json(401, { err: "The pairing code is missing or wrong." });
    const command = url.split("/rpc/")[1];
    const answer = o.answers?.[command];
    if (typeof answer === "string" && answer.startsWith("ERR:")) return json(200, { err: answer.slice(4) });
    return json(200, { ok: command === "ping" ? "pong" : (answer ?? null) });
  }) as typeof fetch;
  return { fetcher, seen, running };
}

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), data };
}

test("with no saved code the agent is looked for only when asked, and a running one asks for its code", async () => {
  const f = fakeAgent();
  const agent = createAgent({ fetch: f.fetcher, storage: memoryStorage() });
  assert.deepEqual(agent.state(), { status: "off", port: DEFAULT_PORT, message: "" });
  assert.equal(f.seen.length, 0, "nothing is called until someone asks");
  assert.equal(agent.hasCode(), false);
  await agent.refresh();
  assert.equal(agent.state().status, "needs-code");
  assert.match(agent.state().message, /Paste the pairing code/);
  assert.equal(f.seen.map((s) => s.url).join(), `http://127.0.0.1:${DEFAULT_PORT}/hello`); // /hello, which needs no code
});

test("connecting saves the code and port, checks them, and says what is wrong", async () => {
  const f = fakeAgent({ code: "good" });
  const storage = memoryStorage();
  const agent = createAgent({ fetch: f.fetcher, storage });

  assert.match((await agent.connect("wrong"))!, /didn't accept that pairing code/);
  assert.equal(agent.state().status, "needs-code");
  assert.equal(agent.ready(), false);

  assert.equal(await agent.connect("  good \n"), null); // a pasted code with spaces around it
  assert.equal(agent.state().status, "ready");
  assert.ok(agent.ready());
  assert.deepEqual(JSON.parse(storage.data.get("agent")!), { port: DEFAULT_PORT, code: "good" });
  const ping = f.seen.filter((s) => s.url.endsWith("/rpc/ping")).at(-1)!;
  assert.equal(new Headers(ping.init.headers).get("authorization"), "Bearer good");

  // a different port is remembered, and used
  f.seen.length = 0;
  assert.equal(await agent.connect("good", 5555), null);
  assert.ok(f.seen.every((s) => s.url.startsWith("http://127.0.0.1:5555/")));
  assert.equal(agent.state().port, 5555);
});

test("not running: the page says so, and the agent comes back when it is started and asked again", async () => {
  const f = fakeAgent({ running: false });
  const agent = createAgent({ fetch: f.fetcher, storage: memoryStorage({ agent: JSON.stringify({ port: DEFAULT_PORT, code: "good" }) }) });
  assert.equal(agent.hasCode(), true, "a code saved on an earlier visit");
  await agent.refresh();
  assert.equal(agent.state().status, "off");
  assert.match(agent.state().message, /isn't running on this computer/);
  f.running.on = true;
  await agent.refresh();
  assert.equal(agent.state().status, "ready");
});

test("calls: the answer, a command's own error as text, and the agent going away or refusing the code", async () => {
  const f = fakeAgent({ answers: { list_requests: ["a", "b/c"], load_request: "ERR:Can't read it" } });
  const agent = createAgent({ fetch: f.fetcher, storage: memoryStorage({ agent: JSON.stringify({ port: DEFAULT_PORT, code: "good" }) }) });
  await agent.refresh();
  assert.deepEqual(await agent.call("list_requests", { root: "/r" }), ["a", "b/c"]);
  const call = f.seen.at(-1)!;
  assert.equal(call.url, `http://127.0.0.1:${DEFAULT_PORT}/rpc/list_requests`);
  assert.equal(call.init.body, '{"root":"/r"}');
  assert.equal(new Headers(call.init.headers).get("content-type"), "application/json");
  await assert.rejects(agent.call("load_request", {}), (e) => e === "Can't read it"); // text, like a Rust command

  f.running.on = false;
  await assert.rejects(agent.call("list_requests", { root: "/r" }), (e) => e === "The local agent isn't reachable. Is it still running?");
  assert.equal(agent.state().status, "off");
  assert.equal(agent.ready(), false);
});

test("subscribers hear about changes, once each, and the state object only changes with them", async () => {
  const f = fakeAgent();
  const agent = createAgent({ fetch: f.fetcher, storage: memoryStorage() });
  let heard = 0;
  const stop = agent.subscribe(() => heard++);
  const before = agent.state();
  await agent.refresh();
  await agent.refresh(); // nothing new
  assert.equal(heard, 1);
  assert.notEqual(agent.state(), before);
  const same = agent.state();
  await agent.refresh();
  assert.equal(agent.state(), same, "an unchanged state is the same object, so a component can subscribe to it");
  await agent.connect("good");
  assert.equal(heard, 2);
  stop();
  await agent.disconnect();
  assert.equal(heard, 2);
  assert.equal(agent.hasCode(), false);
  assert.equal(agent.state().status, "needs-code"); // forgotten, but the agent is still there to pair with again
});

// ---- the host that uses it ----

function hosts(o: { ready: boolean; answers?: Record<string, unknown> }) {
  const f = fakeAgent({ answers: o.answers });
  const agent = createAgent({ fetch: f.fetcher, storage: memoryStorage({ agent: JSON.stringify({ port: DEFAULT_PORT, code: "good" }) }) });
  const browserCalls: string[] = [];
  const web = createWebHost({
    store: memoryStore(),
    fetch: async (input) => (browserCalls.push(String(input)), new Response("from the browser")),
    prompt: () => "Demo",
    openLink: () => {},
    pageProtocol: () => "http:",
    download: () => {},
  });
  const host: Host = withAgent(web, agent);
  return { host, agent, f, browserCalls, ready: o.ready ? agent.refresh() : Promise.resolve() };
}
const rpcCommands = (seen: Seen[]) => seen.filter((s) => s.url.includes("/rpc/")).map((s) => s.url.split("/rpc/")[1]);
const req = { method: "GET", url: "http://api.test/x", headers: "", bodyType: "none", body: "", vars: "" };

test("without the agent the host is the browser's own, and says what it can't do", async () => {
  const { host, browserCalls, f } = hosts({ ready: false });
  assert.equal(host.platform.web, true);
  assert.equal(host.platform.engine, false);
  assert.equal((await host.send(req)).body, "from the browser");
  assert.deepEqual(browserCalls, ["http://api.test/x"]);
  assert.equal(await host.pickFolder("Name?"), "Demo"); // the browser asks for a collection's name
  assert.equal(await host.pickFile("File?"), null);
  await host.saveRequest({ root: "Demo", old: null, name: "a", content: "{}" });
  assert.deepEqual(await host.listRequests("Demo"), ["a"]);
  // a folder on disk (saved on an earlier visit with the agent) says what it needs, instead of showing nothing
  assert.equal(await host.listRequests("C:\\work\\api").catch((e) => e), "This collection is a folder on your computer. Connect the local agent to open it.");
  assert.equal(await host.saveRequest({ root: "/home/me/api", old: null, name: "a", content: "{}" }).catch((e) => e), "This collection is a folder on your computer. Connect the local agent to open it.");
  assert.equal(await host.oauthListen(1).catch((e) => e), "OAuth 2.0 sign-in with the authorization code grant needs the desktop app or the local agent: a browser tab can't do it. Client credentials work here if the provider allows browser calls.");
  assert.equal(await host.mockStart({ routes: [], port: 0, cors: false, delayMs: 0 }).catch((e) => e), "The mock server needs the desktop app or the local agent: a browser tab can't do it.");
  assert.equal(rpcCommands(f.seen).length, 0, "the agent was never called");
});

test("with the agent connected the host is the desktop app's engine: requests, dialogs, folders, mock and sign-in go to it", async () => {
  const { host, f, browserCalls, ready } = hosts({
    ready: true,
    answers: { send: { status: 200, statusText: "OK", headers: [], body: "from the engine", size: 15, ms: 1 }, pick_folder: "C:\\work\\api", pick_file: "C:\\pic.png", list_requests: ["a"], mock_start: 4321 },
  });
  await ready;
  assert.equal(host.platform.engine, true, "read when asked, so it follows the agent");
  assert.equal((await host.send({ ...req, settings: { verifySsl: false } })).body, "from the engine");
  assert.equal(browserCalls.length, 0, "the browser's fetch was not used");
  const sent = JSON.parse(String(f.seen.filter((s) => s.url.endsWith("/rpc/send")).at(-1)!.init.body));
  assert.deepEqual(sent.req.settings, { verifySsl: false }, "its settings reach the engine as they are");
  assert.equal(await host.pickFolder("Open"), "C:\\work\\api");
  assert.equal(await host.pickFile("Choose"), "C:\\pic.png");
  assert.deepEqual(await host.listRequests("C:\\work\\api"), ["a"]);
  assert.equal(await host.mockStart({ routes: [], port: 0, cors: false, delayMs: 0 }), 4321);
  await host.oauthListen(8765);
  await host.oauthCancel();
  assert.deepEqual(rpcCommands(f.seen).filter((c) => c !== "ping"), ["send", "pick_folder", "pick_file", "list_requests", "mock_start", "oauth_listen", "oauth_cancel"]);
  // a collection kept in the browser stays there
  await host.saveRequest({ root: "Demo", old: null, name: "a", content: "{}" });
  assert.deepEqual(await host.listRequests("Demo"), ["a"]);
  assert.equal(rpcCommands(f.seen).filter((c) => c === "list_requests").length, 1);
});

test("cancelling a send reaches the engine with the same id; when the agent goes away the host is the browser's again", async () => {
  const { host, f, agent, ready } = hosts({ ready: true });
  await ready;
  const stop = new AbortController();
  const sending = host.send(req, stop.signal);
  stop.abort();
  await sending;
  const calls = f.seen.filter((s) => s.url.includes("/rpc/") && !s.url.endsWith("/ping"));
  const sentId = JSON.parse(String(calls[0].init.body)).req.id;
  assert.equal(typeof sentId, "string");
  assert.deepEqual(calls.map((c) => c.url.split("/rpc/")[1]), ["send", "cancel_send"]);
  assert.deepEqual(JSON.parse(String(calls[1].init.body)), { id: sentId });

  f.running.on = false;
  await agent.refresh();
  assert.equal(host.platform.engine, false);
  assert.equal((await host.send(req)).body, "from the browser");
});

test("which collections are folders on a computer", () => {
  for (const yes of ["C:\\work\\api", "c:/work/api", "/home/me/api", "\\\\server\\share\\api"]) assert.ok(isFolderPath(yes), yes);
  for (const no of ["Demo", "My API", "a-b", ""]) assert.ok(!isFolderPath(no), no);
});
