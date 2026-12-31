import { test } from "node:test";
import assert from "node:assert/strict";
import { execute } from "./scriptCore.ts";
import { resolveVars } from "./vars.ts";
import { findRequest, iterationTotal, keepSelection, normalizeRequest, resultsJson, runCollection, summarize, type RunOptions, type Step } from "./runner.ts";
import type { ScriptResponseData } from "./scriptCore.ts";

const noNet = { sendRequest: async () => { throw new Error("no network"); } };
const reply = (body: unknown, status = 200): ScriptResponseData => ({ status, statusText: status === 200 ? "OK" : "Not Found", headers: [], body: JSON.stringify(body), size: 1, ms: 1 });

type Files = Record<string, Record<string, unknown>>;
function harness(files: Files, over: { options?: Partial<RunOptions>; vars?: string; respond?: (payload: any) => ScriptResponseData; stopAfter?: number; maxJumps?: number; authFor?: (a: unknown, v: string) => Promise<unknown>; names?: string[] } = {}) {
  const steps: Step[] = [];
  const sent: any[] = [];
  const varsSeen: string[] = [];
  const sleeps: number[] = [];
  const options: RunOptions = { iterations: 1, delayMs: 0, stopOnFailure: false, data: [], ...over.options };
  const go = () =>
    runCollection({
      names: over.names ?? Object.keys(files),
      load: async (n) => { if (!(n in files)) throw new Error(`can't read ${n}`); return files[n]; },
      vars: over.vars ?? "host: x.io",
      options,
      send: async (p) => (sent.push(p), over.respond ? over.respond(p) : reply({ ok: true })),
      run: (src, ctx) => execute(src, ctx, noNet),
      authFor: over.authFor ?? (async (a) => a),
      onStep: (s) => steps.push(s),
      onVars: (c) => varsSeen.push(c.env ?? ""),
      shouldStop: () => over.stopAfter !== undefined && steps.length >= over.stopAfter,
      sleep: async (ms) => void sleeps.push(ms),
      now: (() => { let t = 0; return () => (t += 5); })(),
      maxJumps: over.maxJumps,
    });
  return { go, steps, sent, varsSeen, sleeps };
}
const req = (url: string, extra: Record<string, unknown> = {}) => ({ method: "GET", url, headers: "", bodyType: "none", body: "", ...extra });

test("requests run in order and each is judged by its errors and tests", async () => {
  const h = harness(
    { a: req("{{host}}/a"), b: req("{{host}}/b", { testScript: `pm.test("ok", () => pm.response.to.have.status(200))` }), c: req("{{host}}/c", { testScript: `pm.test("nope", () => pm.expect(1).to.equal(2))` }) },
    { respond: (p) => reply({ path: p.url }, p.url.endsWith("/b") ? 200 : 404) },
  );
  const r = await h.go();
  assert.equal(r.endedBy, "done");
  assert.deepEqual(h.sent.map((p) => p.url), ["{{host}}/a", "{{host}}/b", "{{host}}/c"]);
  // A 404 with no test is not a failure; a failed test is.
  assert.deepEqual(h.steps.map((s) => [s.iteration, s.name, s.ok, s.res?.status]), [[1, "a", true, 404], [1, "b", true, 200], [1, "c", false, 404]]);
  assert.deepEqual(h.steps.map((s) => s.ms), [5, 5, 5]);
  assert.deepEqual(summarize(h.steps), { requests: 3, failedRequests: 1, tests: 2, failedTests: 1 });
});

test("the environment carries from one request to the next, and onVars hears about every change", async () => {
  const h = harness({
    login: req("{{host}}/login", { testScript: `pm.environment.set("token", "T-" + pm.response.json().n); pm.variables.set("onlyHere", "x")` }),
    me: req("{{host}}/me", { headers: "Authorization: Bearer {{token}}" }),
    quiet: req("{{host}}/quiet"),
  }, { respond: () => reply({ n: 42 }) });
  const r = await h.go();
  assert.match(h.sent[1].vars, /(^|\n)token: T-42(\n|$)/); // the second request was sent with the token the first one saved
  assert.ok(!h.sent[1].vars.includes("onlyHere")); // local variables do not outlive their request
  assert.deepEqual(h.varsSeen, ["host: x.io\ntoken: T-42"]); // only the request that changed something reported
  assert.equal(r.vars, "host: x.io\ntoken: T-42");
});

test("data-driven: one row per iteration, the row available to {{variables}} and scripts, iterations clamped to the rows", async () => {
  const h = harness(
    { a: req("{{host}}/u/{{name}}", { preScript: `console.log(pm.iterationData.get("name"), pm.info.iteration, pm.info.iterationCount)` }) },
    { options: { iterations: 9, data: [{ name: "Ann" }, { name: "Bo" }, { name: "Cy" }] }, vars: "host: x.io\nname: from-env" },
  );
  await h.go();
  assert.equal(h.steps.length, 3);
  assert.deepEqual(h.steps.map((s) => s.iteration), [1, 2, 3]);
  assert.deepEqual(h.steps.map((s) => s.out.logs[0].text), ["Ann 0 3", "Bo 1 3", "Cy 2 3"]);
  // The row comes first in the text the Rust side resolves against, so it beats the environment's `name`.
  assert.deepEqual(h.sent.map((p) => p.vars.split("\n")[0]), ["name: Ann", "name: Bo", "name: Cy"]);
  // Fewer iterations than rows uses the first rows only.
  const h2 = harness({ a: req("x") }, { options: { iterations: 2, data: [{ n: "1" }, { n: "2" }, { n: "3" }] } });
  await h2.go();
  assert.equal(h2.steps.length, 2);
});

test("iterations without a data file repeat the whole list", async () => {
  const h = harness({ a: req("a"), b: req("b") }, { options: { iterations: 3 } });
  await h.go();
  assert.deepEqual(h.steps.map((s) => `${s.iteration}${s.name}`), ["1a", "1b", "2a", "2b", "3a", "3b"]);
  const zero = harness({ a: req("a") }, { options: { iterations: 0 } });
  await zero.go();
  assert.equal(zero.steps.length, 1); // at least one
});

test("the delay goes between requests and between iterations, never after the last", async () => {
  const h = harness({ a: req("a"), b: req("b") }, { options: { iterations: 2, delayMs: 250 } });
  await h.go();
  assert.deepEqual(h.sleeps, [250, 250, 250]); // a>b, b>(next iteration)a, a>b
  const none = harness({ a: req("a"), b: req("b") }, { options: { delayMs: 0 } });
  await none.go();
  assert.deepEqual(none.sleeps, []);
});

test("stop on failure ends the run at the first failed request; otherwise it carries on", async () => {
  const files = { a: req("a"), b: req("b", { testScript: `pm.test("x", () => { throw new Error("bad") })` }), c: req("c") };
  const stop = harness(files, { options: { stopOnFailure: true } });
  assert.equal((await stop.go()).endedBy, "failure");
  assert.deepEqual(stop.steps.map((s) => s.name), ["a", "b"]);
  const carry = harness(files);
  assert.equal((await carry.go()).endedBy, "done");
  assert.deepEqual(carry.steps.map((s) => s.name), ["a", "b", "c"]);
});

test("a stop request is honoured before the next request starts", async () => {
  const h = harness({ a: req("a"), b: req("b"), c: req("c") }, { stopAfter: 1 });
  assert.equal((await h.go()).endedBy, "stopped");
  assert.deepEqual(h.steps.map((s) => s.name), ["a"]);
});

test("setNextRequest: jump over requests, end an iteration with null, find by last name part, loop guard", async () => {
  const jump = harness({ a: req("a", { testScript: `postman.setNextRequest("c")` }), b: req("b"), c: req("c") });
  await jump.go();
  assert.deepEqual(jump.steps.map((s) => s.name), ["a", "c"]);

  const end = harness({ a: req("a"), b: req("b", { testScript: `pm.execution.setNextRequest(null)` }), c: req("c") }, { options: { iterations: 2 } });
  await end.go();
  assert.deepEqual(end.steps.map((s) => `${s.iteration}${s.name}`), ["1a", "1b", "2a", "2b"]); // c never runs; the next iteration starts over

  const byPart = harness({ "Users/Get": req("g"), "Users/Create": req("c", { testScript: `postman.setNextRequest("Get")` }), "Other/Last": req("l") }, { names: ["Users/Create", "Other/Last", "Users/Get"] });
  await byPart.go();
  assert.deepEqual(byPart.steps.map((s) => s.name), ["Users/Create", "Users/Get"]);
  assert.equal(findRequest(["a/x", "b/x"], "x"), 0);
  assert.equal(findRequest(["a/x"], "nope"), -1);

  const unknown = harness({ a: req("a", { testScript: `postman.setNextRequest("ghost")` }), b: req("b") });
  await unknown.go();
  assert.deepEqual(unknown.steps.map((s) => [s.name, s.ok]), [["a", true], ["a", false]]);
  assert.match(unknown.steps[1].error, /no request with that name/);

  const loop = harness({ a: req("a", { testScript: `postman.setNextRequest("a")` }) }, { maxJumps: 5 });
  const r = await loop.go();
  assert.equal(r.endedBy, "failure");
  assert.equal(loop.steps.length, 6 + 1); // 6 runs (the original plus 5 jumps) and the explanation
  assert.match(loop.steps.at(-1)!.error, /jumped 5 times/);
});

test("a file that can't be read or an auth that fails is one failed step, and the run goes on", async () => {
  const authFor = async (auth: unknown) => {
    if ((auth as { type: string }).type === "oauth2") throw new Error("OAuth 2.0: no valid token");
    return auth;
  };
  const h = harness({ a: req("a"), c: req("c") }, { names: ["a", "missing", "c"], authFor });
  await h.go();
  assert.deepEqual(h.steps.map((s) => [s.name, s.ok, s.error]), [["a", true, ""], ["missing", false, "can't read missing"], ["c", true, ""]]);
  const o = harness({ x: req("x", { auth: { type: "oauth2" } }), y: req("y") }, { authFor });
  await o.go();
  assert.deepEqual(o.steps.map((s) => [s.ok, s.error]), [[false, "OAuth 2.0: no valid token"], [true, ""]]);
  assert.equal(o.sent.length, 1); // the one with the broken auth was never sent
});

test("send errors and script errors fail a step; the response stays attached when there is one", async () => {
  const h = harness(
    { a: req("a"), b: req("b", { testScript: `nope()` }), c: req("c", { preScript: `throw new Error("pre")` }) },
    { respond: (p) => { if (p.url === "a") throw "connection refused"; return reply({}); } },
  );
  await h.go();
  assert.deepEqual(h.steps.map((s) => [s.ok, s.res?.status ?? null, s.error, s.out.error]), [
    [false, null, "connection refused", ""],
    [false, 200, "", "Test script: nope is not defined"],
    [false, null, "", "Pre-request script: pre"],
  ]);
});

test("a request's settings go to send as saved, and scripts can't change them", async () => {
  const h = harness({
    slow: req("{{host}}/slow", { settings: { timeoutSecs: 120, followRedirects: false, verifySsl: false }, preScript: `pm.request.headers.add({ key: "X-Added", value: "1" });` }),
    plain: req("{{host}}/plain"),
  });
  await h.go();
  assert.deepEqual(h.sent.map((p) => p.settings), [{ timeoutSecs: 120, followRedirects: false, verifySsl: false }, { timeoutSecs: 30, followRedirects: false, verifySsl: true }]); // the engine never follows: redirects.ts does, as the request says
  assert.match(h.sent[0].headers, /X-Added: 1/); // the script did run
});

test("normalizeRequest fills in what a hand-edited file lacks", () => {
  assert.deepEqual(normalizeRequest({ url: 5, bodyType: "weird", auth: "x", method: "" }), {
    method: "GET", url: "", headers: "", bodyType: "none", body: "", auth: { type: "none" }, settings: { timeoutSecs: 30, followRedirects: true, verifySsl: true }, preScript: "", testScript: "",
  });
  assert.deepEqual(normalizeRequest(null).method, "GET");
  assert.deepEqual(normalizeRequest({ settings: { timeoutSecs: 0, followRedirects: false, verifySsl: "x" } }).settings, { timeoutSecs: 0, followRedirects: false, verifySsl: true });
  assert.equal(normalizeRequest({ bodyType: "json", method: "POST", preScript: "x" }).preScript, "x");
  // Every body type the editor offers is kept (a saved form request must not turn into "none" when it is run).
  for (const t of ["none", "json", "text", "xml", "html", "javascript", "urlencoded", "formdata"]) assert.equal(normalizeRequest({ bodyType: t }).bodyType, t, t);
});

test("resultsJson has the summary and each step, without response bodies", async () => {
  const h = harness({ a: req("a", { testScript: `pm.test("t", () => {}); console.log("hi")` }) }, { respond: () => reply({ secret: "s3cr3t" }) });
  await h.go();
  const json = resultsJson(h.steps);
  assert.deepEqual(json.summary, { requests: 1, failedRequests: 0, tests: 1, failedTests: 0 });
  assert.deepEqual(json.steps[0], {
    iteration: 1, request: "a", ok: true, status: 200, statusText: "OK", ms: 5, error: undefined, scriptError: undefined,
    tests: [{ name: "t", passed: true }], console: [{ level: "log", text: "hi" }],
  });
  assert.ok(!JSON.stringify(json).includes("s3cr3t"));
});

test("a request that inherits its auth gets its folder's, else the collection's, before the auth is turned into what is sent", async () => {
  const folders: Record<string, string> = {
    "": JSON.stringify({ auth: { type: "bearer", token: "root" } }),
    open: JSON.stringify({ auth: { type: "none" } }),
    bad: "{nope",
  };
  const asked: string[] = [];
  const seen: unknown[] = [];
  const names = ["top", "open/a", "open/b", "bad/c", "own", "nested/d"];
  const files: Files = Object.fromEntries(names.map((n) => [n, req("{{host}}/x", { auth: n === "own" ? { type: "basic", username: "u", password: "p" } : { type: "inherit" } })]));
  const steps: Step[] = [];
  const sent: any[] = [];
  await runCollection({
    names,
    load: async (n) => files[n],
    vars: "host: x.io",
    options: { iterations: 2, delayMs: 0, stopOnFailure: false, data: [] },
    send: async (p) => (sent.push(p), reply({ ok: true })),
    run: (src, ctx) => execute(src, ctx, noNet),
    authFor: async (a) => (seen.push(a), a),
    loadFolder: async (f) => (asked.push(f), folders[f] ?? ""),
    onStep: (s) => steps.push(s),
    onVars: () => {},
    shouldStop: () => false,
    sleep: async () => {},
  });
  assert.deepEqual(sent.slice(0, 5).map((p) => p.auth), [
    { type: "bearer", token: "root" }, // top: the collection's
    { type: "none" }, // open/a: its folder says none
    { type: "none" }, // open/b
    // (bad/c is not sent at all)
    { type: "basic", username: "u", password: "p" }, // own: its own, with no folder read for it
    { type: "bearer", token: "root" }, // nested/d: no settings in nested, so the collection's
  ]);
  assert.equal(sent.length, 10); // five a pass, twice
  // The broken folder is that request's failure, with the folder named; the run goes on, and each folder is read once for the whole run.
  const failed = steps.filter((s) => !s.ok);
  assert.equal(failed.length, 2);
  assert.match(failed[0].error, /settings of the folder "bad" \(folder\.json\) aren't valid JSON/);
  assert.deepEqual([...new Set(asked)].sort(), ["", "bad", "nested", "open"]);
  assert.equal(asked.length, new Set(asked).size, "no folder was read twice");
  assert.equal(seen.length, 10); // authFor saw what was resolved, for every request that got that far
});

test("a run sees each request's folder and collection variables and the globals, and carries what scripts change", async () => {
  const folders: Record<string, string> = {
    "": JSON.stringify({ variables: ["base: https://col.io", "who: col"] }),
    shop: JSON.stringify({ variables: ["base: https://shop.io"] }),
  };
  const asked: string[] = [];
  const changes: unknown[] = [];
  const sent: any[] = [];
  const names = ["top", "shop/a", "shop/b", "other/c"];
  const files: Files = {
    top: req("{{base}}/top", { testScript: `pm.collectionVariables.set("count", "1"); pm.globals.set("g", "set by top");` }),
    "shop/a": req("{{base}}/a?who={{who}}&g={{g}}", { testScript: `pm.collectionVariables.set("base", "https://shop2.io"); pm.environment.set("env", "x");` }),
    "shop/b": req("{{base}}/b?count={{count}}"),
    "other/c": req("{{base}}/c?env={{env}}"),
  };
  const result = await runCollection({
    names,
    load: async (n) => files[n],
    vars: "",
    globals: "g: global",
    options: { iterations: 1, delayMs: 0, stopOnFailure: false, data: [] },
    send: async (p) => (sent.push(p), reply({ ok: true })),
    run: (src, ctx) => execute(src, ctx, noNet),
    authFor: async (a) => a,
    loadFolder: async (f) => (asked.push(f), folders[f] ?? ""),
    onStep: () => {},
    onVars: (c) => changes.push(c),
    shouldStop: () => false,
    sleep: async () => {},
  });
  const urls = sent.map((p) => resolveVars(p.url, p.vars));
  assert.deepEqual(urls, [
    "https://col.io/top", // the collection's
    "https://shop.io/a?who=col&g=set by top", // its folder's first, then the collection's; the global as the script before left it
    "https://shop2.io/b?count=1", // changed in its folder by the script before, and the count the first script added
    "https://col.io/c?env=x", // another folder: the collection's again; the environment as the script before left it
  ]);
  assert.deepEqual(changes, [
    { globals: "g: set by top", folders: [{ folder: "", text: "base: https://col.io\nwho: col\ncount: 1" }] },
    { env: "env: x", folders: [{ folder: "shop", text: "base: https://shop2.io" }] },
  ]);
  assert.deepEqual([result.vars, result.globals], ["env: x", "g: set by top"]);
  assert.equal(asked.length, new Set(asked).size, "each folder is read once");
});

test("an iteration count nobody set is one per data row (else one); a set one is kept, up to the rows", async () => {
  const rows = [{ n: "1" }, { n: "2" }, { n: "3" }];
  assert.deepEqual([iterationTotal(undefined, 3), iterationTotal(undefined, 0), iterationTotal(1, 3), iterationTotal(9, 3), iterationTotal(4, 0)], [3, 1, 1, 3, 4]);
  const h = harness({ a: req("x") }, { options: { iterations: undefined, data: rows } });
  await h.go();
  assert.deepEqual(h.steps.map((s) => s.iteration), [1, 2, 3]);
});

test("reading the runner's list again keeps what was left out, and selects what is new", () => {
  assert.deepEqual([...keepSelection(null, new Set(), ["a", "b"])], ["a", "b"]);
  assert.deepEqual([...keepSelection(["a", "b"], new Set(["b"]), ["a", "b", "c"])], ["b", "c"]);
  assert.deepEqual([...keepSelection(["a", "b"], new Set(["a", "b"]), ["b"])], ["b"]);
});
