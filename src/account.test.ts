import { test } from "node:test";
import assert from "node:assert/strict";
import { call, checkSession, keepSession, linkFrom, Offline, serverUrl, signIn, SignedOut, signOut, startServer, useLink, whoAmI } from "./account.ts";

const server = "https://api.example.com";

/** A fetch that gives one answer and keeps what it was asked. */
function answers(status: number, body?: unknown) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fake: typeof fetch = async (input, init) => {
    asked.push({ url: String(input), init: init ?? {} });
    const text = typeof body === "string" ? body : body === undefined ? null : JSON.stringify(body);
    return new Response(text, { status });
  };
  return { fake, asked };
}
const unreachable: typeof fetch = async () => {
  throw new TypeError("Failed to fetch");
};

test("a typed server address is tidied to its origin", () => {
  assert.equal(serverUrl("api.example.com/x/"), server);
  assert.equal(serverUrl("  https://API.example.com/?a=1#b "), server);
  assert.equal(serverUrl("http://localhost:8787/"), "http://localhost:8787");
  assert.equal(serverUrl("http://127.0.0.1:8787/api"), "http://127.0.0.1:8787");
  assert.equal(serverUrl("http://[::1]:8787"), "http://[::1]:8787");
});

test("an address that is not safe or not an address is refused in words", () => {
  assert.throws(() => serverUrl("http://example.com"), /https:\/\//);
  assert.throws(() => serverUrl("http://localhost.example.com"), /https:\/\//);
  assert.throws(() => serverUrl("ftp://x"), /https:\/\//);
  assert.throws(() => serverUrl("   "), /Enter the server address/);
  assert.throws(() => serverUrl("not an address"), /not a server address/);
});

test("signing in sends the email and password and gives back the token", async () => {
  const { fake, asked } = answers(200, { token: "t1", user: { id: 1, email: "a@b.c", isAdmin: false } });
  assert.equal(await signIn(server, "a@b.c", "a long password", fake), "t1");
  assert.equal(asked[0].url, `${server}/api/login`);
  assert.equal(asked[0].init.method, "POST");
  assert.equal(new Headers(asked[0].init.headers).get("content-type"), "application/json");
  assert.deepEqual(JSON.parse(asked[0].init.body as string), { email: "a@b.c", password: "a long password" });
});

test("a refused sign in says what the server said", async () => {
  const wrong = answers(401, { error: "Wrong email or password." });
  await assert.rejects(signIn(server, "a@b.c", "x", wrong.fake), { name: "Error", message: "Wrong email or password." });
});

test("nothing is sent to an address that is not safe", async () => {
  const { fake, asked } = answers(200, { token: "t1" });
  await assert.rejects(signIn("http://example.com", "a@b.c", "x", fake), /https:\/\//);
  assert.equal(asked.length, 0);
});

test("whoAmI gives the user and teams, asking with the token", async () => {
  const me = { user: { id: 1, email: "a@b.c", isAdmin: true }, teams: [{ id: 2, name: "Personal", role: "owner", personal: true }] };
  const { fake, asked } = answers(200, me);
  assert.deepEqual(await whoAmI(server, "t1", fake), me);
  assert.equal(asked[0].url, `${server}/api/me`);
  assert.equal(asked[0].init.method, "GET");
  assert.equal(new Headers(asked[0].init.headers).get("authorization"), "Bearer t1");
});

test("whoAmI tells a dead session from an unreachable server", async () => {
  await assert.rejects(whoAmI(server, "t1", answers(401, { error: "Sign in." }).fake), SignedOut);
  await assert.rejects(whoAmI(server, "t1", unreachable), Offline);
  await assert.rejects(whoAmI(server, "t1", answers(502, "<html>Bad gateway</html>").fake), Offline);
});

test("an answer from something that is not the server is named", async () => {
  const page = answers(200, "<!doctype html>");
  await assert.rejects(whoAmI(server, "t1", page.fake), /like a Play Request server/);
  await assert.rejects(signIn(server, "a@b.c", "x", answers(200, {}).fake), /like a Play Request server/);
  await assert.rejects(whoAmI(server, "t1", answers(404, "Not Found").fake), { message: "The server answered 404." });
});

test("signing out ends the session on the server", async () => {
  const { fake, asked } = answers(204);
  assert.equal(await signOut(server, "t1", fake), true);
  assert.equal(asked[0].url, `${server}/api/logout`);
  assert.equal(asked[0].init.method, "POST");
  assert.equal(new Headers(asked[0].init.headers).get("authorization"), "Bearer t1");
});

test("signing out succeeds when the server is unreachable or the session is already over", async () => {
  // false: the server was not told, so its session is left open.
  assert.equal(await signOut(server, "t1", unreachable), false);
  assert.equal(await signOut(server, "t1", answers(503).fake), false);
  assert.equal(await signOut(server, "t1", answers(401, { error: "Sign in." }).fake), true);
  await assert.rejects(signOut(server, "t1", answers(403, { error: "No." }).fake), { message: "No." });
});

test("a link sets the password, or says why it cannot", async () => {
  const { fake, asked } = answers(204);
  await useLink(server, "abc", "a long password", fake);
  assert.equal(asked[0].url, `${server}/api/links/abc`);
  assert.equal(asked[0].init.method, "POST");
  assert.deepEqual(JSON.parse(asked[0].init.body as string), { password: "a long password" });
  const used = answers(410, { error: "This link was already used or has expired." });
  await assert.rejects(useLink(server, "abc", "a long password", used.fake), { message: "This link was already used or has expired." });
});

test("linkFrom reads an invite or reset link", () => {
  assert.deepEqual(linkFrom("#invite=abc"), { kind: "invite", token: "abc" });
  assert.deepEqual(linkFrom("#reset=A-b_9"), { kind: "reset", token: "A-b_9" });
  assert.equal(linkFrom("#x"), null);
  assert.equal(linkFrom("#invite="), null);
  assert.equal(linkFrom("#invite=../me"), null);
  assert.equal(linkFrom(""), null);
});

test("a mistyped scheme is not read as a host name", () => {
  for (const typed of ["http:/example.com", "https//example.com", "http//localhost:8787", "https:\\\\example.com", "ftp:/x", "https://https//example.com"])
    assert.throws(() => serverUrl(typed), /is not a server address/, typed);
  assert.equal(serverUrl("example.com//x"), "https://example.com");
  assert.equal(serverUrl("httpbin.example.com"), "https://httpbin.example.com");
});

test("no call follows a redirect, which could resend the password over plain http", async () => {
  const { fake, asked } = answers(204);
  await useLink(server, "abc", "a long password", fake);
  await signOut(server, "t1", fake);
  await assert.rejects(signIn(server, "a@b.c", "x", fake));
  await assert.rejects(whoAmI(server, "t1", fake));
  assert.deepEqual(asked.map((a) => a.init.redirect), ["error", "error", "error", "error"]);
});

/** A fetch whose server goes quiet, before the headers or partway through the body, until the call is aborted. */
const hangs =
  (when: "headers" | "body", status = 200): typeof fetch =>
  async (_input, init) => {
    const signal = init!.signal!;
    if (when === "headers") return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const body = new ReadableStream({ start: (c) => signal.addEventListener("abort", () => c.error(signal.reason)) });
    return new Response(body, { status });
  };

test("every call gives up after 10 seconds and counts as offline", async (t) => {
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    limits.push(ms);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException("timed out", "TimeoutError")), 5);
    return stop.signal;
  });
  for (const when of ["headers", "body"] as const) {
    await assert.rejects(signIn(server, "a@b.c", "x", hangs(when)), Offline, when);
    await assert.rejects(whoAmI(server, "t1", hangs(when)), Offline, when);
  }
  await assert.rejects(signIn(server, "a@b.c", "x", hangs("body", 401)), Offline);
  await assert.rejects(useLink(server, "abc", "a long password", hangs("headers")), Offline);
  await assert.rejects(useLink(server, "abc", "a long password", hangs("body", 410)), Offline);
  await signOut(server, "t1", hangs("headers"));
  await signOut(server, "t1", hangs("body", 403));
  assert.deepEqual(limits, Array(9).fill(10_000));
});

test("a connection dropped while the answer arrives is offline", async () => {
  const dropped: typeof fetch = async () =>
    new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }), { status: 200 });
  await assert.rejects(whoAmI(server, "t1", dropped), Offline);
  await assert.rejects(signIn(server, "a@b.c", "x", dropped), Offline);
});

test("a link counts as used only on 204", async () => {
  await assert.rejects(useLink(server, "abc", "a long password", answers(200, "<!doctype html>").fake), /like a Play Request server/);
});

test("the server address starts as the last one used", () => {
  assert.equal(startServer("https://saved.example.com", true, "https://web.example.com"), "https://saved.example.com");
});

test("with none saved, the web app served over https or from this computer starts with its own address", () => {
  assert.equal(startServer(null, true, "https://web.example.com"), "https://web.example.com");
  assert.equal(startServer(null, true, "http://localhost:8787"), "http://localhost:8787");
  assert.equal(startServer(null, true, "http://web.example.com"), "");
  // The desktop app's own page is not a server.
  assert.equal(startServer(null, false, "tauri://localhost"), "");
  assert.equal(startServer(null, false, "http://localhost:1420"), "");
});

/** localStorage, as far as the server address goes. */
function addresses(saved: string | null = null) {
  const storage = { saved, getItem: () => storage.saved, setItem: (_: string, value: string) => void (storage.saved = value) };
  return storage;
}

/** Token storage as the host gives it. */
function keeps(token: string | null) {
  const store = {
    token,
    sessionToken: async () => store.token,
    saveSessionToken: async (next: string | null) => void (store.token = next),
  };
  return store;
}
const me = { user: { id: 1, email: "a@b.c", isAdmin: false }, teams: [] };

test("with no token nobody is signed in, and the server is not asked", async () => {
  const { fake, asked } = answers(200, me);
  assert.deepEqual(await checkSession(server, addresses(), keeps(null), fake), { kind: "out" });
  assert.equal(asked.length, 0);
});

test("a good token is signed in", async () => {
  assert.deepEqual(await checkSession(server, addresses(), keeps("t"), answers(200, me).fake), { kind: "in", me });
});

test("a session that is over drops the token", async () => {
  const store = keeps("t");
  assert.deepEqual(await checkSession(server, addresses(), store, answers(401).fake), { kind: "out" });
  assert.equal(store.token, null);
});

test("a late answer about an old token does not drop a newer one", async () => {
  const store = keeps("old");
  const slow: typeof fetch = async () => {
    store.token = "new";
    return new Response(null, { status: 401 });
  };
  await checkSession(server, addresses(), store, slow);
  assert.equal(store.token, "new");
});

test("an unreachable server keeps the token and is offline", async () => {
  const store = keeps("t");
  assert.deepEqual(await checkSession(server, addresses(), store, unreachable), { kind: "offline" });
  assert.equal(store.token, "t");
});

test("any other failure keeps the token and says why", async () => {
  const store = keeps("t");
  assert.deepEqual(await checkSession(server, addresses(), store, answers(200, "<html>").fake), {
    kind: "error",
    message: "That address did not answer like a Play Request server.",
  });
  assert.equal(store.token, "t");
});

const other = "https://other.example.com";

test("the token goes to the address saved with it, not to what the field says", async () => {
  const { fake, asked } = answers(200, me);
  await checkSession(other, addresses(server), keeps("t"), fake);
  assert.deepEqual(asked.map((a) => a.url), [`${server}/api/me`]);
});

test("the address is read when the session is checked, so another tab's sign-in is followed", async () => {
  const storage = addresses(server);
  const store = keeps("old");
  const { fake, asked } = answers(200, me);
  // Another tab signs in somewhere else while the token is being read.
  const read = store.sessionToken;
  store.sessionToken = async () => {
    store.sessionToken = read;
    const before = store.token;
    await keepSession(storage, store, other, "new");
    return before;
  };
  await checkSession(server, storage, store, fake);
  assert.deepEqual(asked.map((a) => [a.url, (a.init.headers as Record<string, string>).Authorization]), [[`${other}/api/me`, "Bearer new"]]);
});

test("signing in stores the address before the token, and never an older token beside it", async () => {
  const storage = addresses(server);
  const store = keeps("old");
  const seen: [string | null, string | null][] = [];
  const note = () => void seen.push([storage.saved, store.token]);
  const { setItem } = storage;
  const { saveSessionToken } = store;
  storage.setItem = (key, value) => (setItem(key, value), note());
  store.saveSessionToken = async (token) => (await saveSessionToken(token), note());
  await keepSession(storage, store, other, "new");
  assert.deepEqual(seen, [[server, null], [other, null], [other, "new"]]);
});

test("a call sends the method it is given, and POST when given none", async () => {
  const { fake, asked } = answers(204);
  await call(fake, server, "teams/1", "t1", undefined, "DELETE");
  await call(fake, server, "teams", "t1", { name: "Core" });
  assert.deepEqual(asked.map((a) => a.init.method), ["DELETE", "POST"]);
});
