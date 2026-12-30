import { test } from "node:test";
import assert from "node:assert/strict";
import { linkFrom, Offline, serverUrl, signIn, SignedOut, signOut, useLink, whoAmI } from "./account.ts";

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
  await signOut(server, "t1", fake);
  assert.equal(asked[0].url, `${server}/api/logout`);
  assert.equal(asked[0].init.method, "POST");
  assert.equal(new Headers(asked[0].init.headers).get("authorization"), "Bearer t1");
});

test("signing out succeeds when the server is unreachable or the session is already over", async () => {
  await signOut(server, "t1", unreachable);
  await signOut(server, "t1", answers(503).fake);
  await signOut(server, "t1", answers(401, { error: "Sign in." }).fake);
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
