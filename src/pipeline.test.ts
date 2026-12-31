import { test } from "node:test";
import assert from "node:assert/strict";
import { sendWithScripts } from "./pipeline.ts";
import { setCookies } from "./cookieJar.ts";
import { joinScopes, splitScopes } from "./scopes.ts";
import { execute, type ScriptContext, type ScriptResponseData } from "./scriptCore.ts";
import { cleanHostRequest, cleanResult } from "./scriptMessages.ts";

const reply: ScriptResponseData = { status: 200, statusText: "OK", headers: [["X-Id", "7"]], body: '{"token":"fresh","n":3}', size: 23, ms: 4 };
const base = { method: "GET", url: "https://x.io/a", headers: "Accept: a/b", bodyType: "none", body: "", auth: { type: "none" } };
const noNet = { sendRequest: async () => { throw new Error("no network"); } };
const run = (source: string, ctx: ScriptContext) => execute(source, ctx, noNet);

function setup(over: { preScript?: string; testScript?: string; vars?: string; request?: typeof base; send?: (p: any) => Promise<ScriptResponseData> } = {}) {
  const sent: any[] = [];
  const call = () =>
    sendWithScripts({
      name: "Get a",
      request: over.request ?? base,
      preScript: over.preScript ?? "",
      testScript: over.testScript ?? "",
      vars: over.vars ?? "host: a.io\ntoken: old",
      run,
      send: async (p) => (sent.push(p), over.send ? over.send(p) : reply),
    });
  return { sent, call };
}

test("without scripts the request is sent as it is", async () => {
  const { sent, call } = setup();
  const r = await call();
  assert.deepEqual(sent, [{ method: "GET", url: "https://x.io/a", headers: "Accept: a/b", bodyType: "none", body: "", auth: { type: "none" }, vars: "host: a.io\ntoken: old", settings: { followRedirects: false } }]); // redirects are followed here, not by the engine
  assert.deepEqual([r.res, r.error, r.vars, r.out], [reply, "", "host: a.io\ntoken: old", { tests: [], logs: [], error: "" }]);
});

test("dynamic variables are filled in last, everywhere, and also inside environment values", async () => {
  const { sent, call } = setup({
    vars: "uid: {{$randomUUID}}\nbase: x",
    request: { method: "POST", url: "https://x.io/{{$randomInt}}", headers: "X-Id: {{$guid}}", bodyType: "json", body: '{"e":"{{$randomEmail}}","u":"{{uid}}"}', auth: { type: "bearer", token: "{{$randomPassword}}" } as never },
    preScript: `console.log("script sees:", pm.request.url.toString())`,
  });
  const r = await call();
  const p = sent[0];
  assert.match(p.url, /^https:\/\/x\.io\/\d+$/);
  assert.match(p.headers, /^X-Id: [0-9a-f-]{36}$/);
  assert.match(p.auth.token, /^[A-Za-z0-9]{15}$/);
  assert.match(p.body, /^\{"e":"[a-z]+_[a-z]+\d+@[a-z]+\.[a-z]+","u":"\{\{uid\}\}"\}$/); // {{uid}} is a variable: Rust resolves it
  assert.match(p.vars, /^uid: [0-9a-f-]{36}\nbase: x$/); // ...and the environment text it resolves from was filled in
  assert.equal(r.out.logs[0].text, "script sees: https://x.io/{{$randomInt}}"); // scripts see the request as typed
  assert.equal(r.vars, "uid: {{$randomUUID}}\nbase: x"); // what is saved back to the environment still has the placeholder
});

test("pre-request script changes this send only; environment changes are returned, local ones are not saved", async () => {
  const { sent, call } = setup({
    preScript: `
      pm.request.headers.add({ key: "X-Sig", value: CryptoJS.MD5("abc").toString() });
      pm.request.url.query.add({ key: "t", value: "{{ts}}" });
      pm.variables.set("ts", "123");
      pm.environment.set("token", "rotated");
      console.log("pre ran");
    `,
  });
  const r = await call();
  assert.equal(sent[0].headers, "Accept: a/b\nX-Sig: 900150983cd24fb0d6963f7d28e17f72");
  assert.equal(sent[0].url, "https://x.io/a?t={{ts}}");
  // Local variables lead the text the Rust side resolves against, so {{ts}} is filled in when sending.
  assert.equal(sent[0].vars, "ts: 123\nhost: a.io\ntoken: rotated");
  assert.equal(r.vars, "host: a.io\ntoken: rotated");
  assert.deepEqual(r.out.logs, [{ level: "log", text: "pre ran" }]);
});

test("a failing pre-request script sends nothing but keeps what it already changed", async () => {
  const { sent, call } = setup({ preScript: `pm.environment.set("half", "done"); throw new Error("boom");` });
  const r = await call();
  assert.deepEqual([sent.length, r.res, r.error], [0, null, ""]);
  assert.equal(r.out.error, "Pre-request script: boom");
  assert.equal(r.vars, "host: a.io\ntoken: old\nhalf: done");
});

test("test script sees the response, can save values, and shares local variables with the pre-request script", async () => {
  const { call } = setup({
    preScript: `pm.variables.set("expected", "3")`,
    testScript: `
      pm.test("status is 200", () => pm.response.to.have.status(200));
      pm.test("n matches the local variable", () => pm.expect(pm.response.json().n).to.equal(Number(pm.variables.get("expected"))));
      pm.test("fails on purpose", () => pm.expect(pm.response.code).to.equal(500));
      pm.environment.set("token", pm.response.json().token);
    `,
  });
  const r = await call();
  assert.deepEqual(r.out.tests.map((t) => [t.name, t.passed]), [["status is 200", true], ["n matches the local variable", true], ["fails on purpose", false]]);
  assert.equal(r.vars, "host: a.io\ntoken: fresh");
  assert.equal(r.out.error, "");
});

test("a throwing test script is reported but the response is still shown", async () => {
  const { call } = setup({ testScript: `pm.test("ok", () => {}); nope();` });
  const r = await call();
  assert.equal(r.res, reply);
  assert.equal(r.out.error, "Test script: nope is not defined");
  assert.deepEqual(r.out.tests, [{ name: "ok", passed: true }]);
});

test("when the send fails the test script is skipped and earlier output is kept", async () => {
  const { call } = setup({
    preScript: `console.log("before")`,
    testScript: `console.log("must not run")`,
    send: async () => { throw "connection refused"; },
  });
  const r = await call();
  assert.deepEqual([r.res, r.error], [null, "connection refused"]);
  assert.deepEqual(r.out.logs, [{ level: "log", text: "before" }]);
});

test("worker results are forced into shape; garbage is rejected", () => {
  const ctx: ScriptContext = { kind: "prerequest", requestName: "r", request: { method: "GET", url: "u", headers: "", bodyType: "none", body: "" }, vars: "", local: {} };
  const messy = {
    error: 5, tests: [{ name: 1, passed: "yes" }, null, { name: "ok", passed: true, error: "e" }], logs: [{ level: 1, text: { a: 1 } }, "x"],
    request: { method: " put ", url: 5, headers: null, bodyType: "weird", body: undefined },
    env: { set: { good: 1, "bad:key": "x", "bad\nkey": "x", "": "x" }, unset: ["a", "b:c", 5] }, local: { l: true },
  };
  assert.deepEqual(cleanResult(messy, ctx), {
    error: "", tests: [{ name: "1", passed: false }, { name: "ok", passed: true, error: "e" }], logs: [{ level: "1", text: "[object Object]" }],
    request: { method: "PUT", url: "5", headers: "null", bodyType: "none", body: "undefined" },
    env: { set: { good: "1" }, unset: ["a", "5"] }, collection: { set: {}, unset: [] }, globals: { set: {}, unset: [] }, local: { l: "true" }, next: undefined,
  });
  // The other scopes are cleaned the same way.
  const scoped = cleanResult({ ...messy, collection: { set: { c: 1, "x:y": 2 }, unset: ["u", 3] }, globals: "junk" }, ctx);
  assert.deepEqual([scoped?.collection, scoped?.globals], [{ set: { c: "1" }, unset: ["u", "3"] }, { set: {}, unset: [] }]);
  assert.equal(cleanResult({ ...messy, next: "Users/Get" }, ctx)?.next, "Users/Get");
  assert.equal(cleanResult({ ...messy, next: null }, ctx)?.next, null);
  assert.equal(cleanResult({ ...messy, next: 5 }, ctx)?.next, undefined);
  assert.equal(cleanResult({ request: {}, env: null }, ctx), null);
  assert.equal(cleanResult("nope", ctx), null);
  // A test script's request can't be replaced by a forged result.
  const forged = cleanResult({ ...messy, request: { method: "DELETE", url: "evil", headers: "", bodyType: "text", body: "x" } }, { ...ctx, kind: "test" });
  assert.deepEqual(forged?.request, ctx.request);

  assert.deepEqual(cleanHostRequest({ method: "GET", url: "u", headers: [["a", "b"]], body: null }), { method: "GET", url: "u", headers: [["a", "b"]], body: null });
  for (const bad of [null, {}, { method: "GET", url: "u", headers: [["a"]], body: null }, { method: "GET", url: "u", headers: [], body: 5 }, { method: 1, url: "u", headers: [], body: null }]) {
    assert.equal(cleanHostRequest(bad), null, JSON.stringify(bad));
  }
});

test("Digest auth in a send: the server's challenge is answered, and the test script sees the answer to that", async () => {
  const challenge = 'Digest realm="api", nonce="N1", qop="auth"';
  const answers: ScriptResponseData[] = [{ ...reply, status: 401, headers: [["WWW-Authenticate", challenge]], body: "" }, { ...reply, status: 200, body: '{"in":true}' }];
  const { sent, call } = setup({
    request: { ...base, auth: { type: "digest", username: "ann", password: "{{secret}}" } as never },
    vars: "secret: pw",
    testScript: `pm.test("signed in", () => pm.expect(pm.response.json().in).to.equal(true)); pm.test("200", () => pm.response.to.have.status(200));`,
    send: async () => answers[sent.length - 1],
  });
  const r = await call();
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].auth, { type: "none" });
  assert.match(sent[1].headers, /^Accept: a\/b\nAuthorization: Digest username="ann", realm="api", nonce="N1", uri="\/a", algorithm=MD5, response="[0-9a-f]{32}", qop=auth, nc=00000001, cnonce="[0-9a-f]{16}"$/);
  assert.deepEqual(r.out.tests.map((t) => [t.name, t.passed]), [["signed in", true], ["200", true]]); // the 401 never reaches the script
  assert.equal(r.res?.status, 200);
});

test("a platform that can't read the challenge makes a 401 an error that says what to do", async () => {
  const setupHidden = () => {
    const sent: any[] = [];
    return {
      sent,
      call: () =>
        sendWithScripts({
          name: "n", request: { ...base, auth: { type: "digest", username: "a", password: "b" } as never }, preScript: "", testScript: "", vars: "", run,
          send: async (p) => (sent.push(p), { ...reply, status: 401, headers: [] }),
          digestHidden: true,
        }),
    };
  };
  const h = setupHidden();
  const r = await h.call();
  assert.equal(r.res, null);
  assert.match(r.error, /^The server answered 401, but a browser doesn.t let a web page read its Digest challenge/); // no "Error: " in front
  assert.equal(h.sent.length, 1);
});

test("a send sees every scope, and each script change goes back to its own", async () => {
  const vars = joinScopes({ env: "token: env", folders: [{ folder: "Shop", text: "base: https://shop.io" }, { folder: "", text: "token: col\nversion: 1" }], globals: "agent: g" });
  const { sent, call } = setup({
    vars,
    request: { ...base, url: "{{base}}/v{{version}}", headers: "X-Token: {{token}}\nX-Agent: {{agent}}" },
    testScript: `pm.collectionVariables.set("version", "2"); pm.globals.set("seen", "yes"); pm.environment.set("last", pm.response.code);`,
  });
  const r = await call();
  assert.equal(sent[0].vars, vars); // the engine fills {{...}} from all of it, environment first
  const after = splitScopes(r.vars);
  assert.equal(after.env, "token: env\nlast: 200");
  assert.deepEqual(after.folders, [{ folder: "Shop", text: "base: https://shop.io" }, { folder: "", text: "token: col\nversion: 2" }]);
  assert.equal(after.globals, "agent: g\nseen: yes");
});

test("collection and folder scripts run before the request's own, in that order", async () => {
  const ran: string[] = [];
  const out = await sendWithScripts({
    name: "a/R",
    request: { method: "GET", url: "http://x", headers: "", bodyType: "none", body: "", auth: { type: "none" } },
    preScript: "req-pre",
    testScript: "req-test",
    around: [
      { folder: "", preScript: "col-pre", testScript: "col-test" },
      { folder: "a", testScript: "dir-test" },
    ],
    vars: "",
    send: async () => ({ status: 200, statusText: "OK", headers: [], body: "", size: 0, ms: 0 }),
    run: async (source, ctx) => {
      ran.push(source);
      return { error: source === "col-test" ? "boom" : "", tests: [], logs: [], request: ctx.request, env: { set: {}, unset: [] }, local: ctx.local };
    },
  });
  assert.deepEqual(ran, ["col-pre", "req-pre", "col-test", "dir-test", "req-test"]);
  assert.equal(out.out.error, "Test script of the collection: boom");
});

test("pm.cookies has the jar's cookies for the request's address, including what the response just set, and no other site's", async () => {
  setCookies([{ name: "other", value: "no", domain: "elsewhere.test", hostOnly: true, path: "/", secure: false, expires: 0 }]);
  const { call } = setup({
    vars: "base: https://x.io",
    request: { ...base, url: "{{base}}/a" },
    preScript: `console.log(JSON.stringify(pm.cookies.toObject()))`,
    testScript: `console.log(JSON.stringify(pm.cookies.toObject()))`,
    send: async () => ({ ...reply, headers: [["set-cookie", "sid=abc; Path=/"]] }),
  });
  const r = await call();
  setCookies([]);
  assert.deepEqual(r.out.logs.map((l) => l.text), ["{}", '{"sid":"abc"}']);
});
