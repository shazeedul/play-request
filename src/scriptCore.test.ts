import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { execute, type Host, type HostRequest, type ScriptContext, type ScriptResponseData } from "./scriptCore.ts";
import { joinScopes } from "./scopes.ts";

const ctxOf = (over: Partial<ScriptContext> = {}): ScriptContext => ({
  kind: "prerequest",
  requestName: "Get user",
  request: { method: "GET", url: "https://x.io/a?x=1&y=two%20words#frag", headers: "Accept: a/b\nX-Keep: 1", bodyType: "none", body: "" },
  vars: "host: a.io\ntoken: old",
  local: {},
  ...over,
});
const noNet: Host = { sendRequest: async () => { throw new Error("no network in this test"); } };
const run = (source: string, over: Partial<ScriptContext> = {}, host: Host = noNet) => execute(source, ctxOf(over), host);
const response: ScriptResponseData = {
  status: 201, statusText: "Created", headers: [["Content-Type", "application/json"], ["X-Id", "7"]],
  body: '{"id":7,"name":"Ann","tags":["a","b"]}', size: 38, ms: 12,
};
const asTest = (source: string, res: ScriptResponseData = response, over: Partial<ScriptContext> = {}) => run(source, { kind: "test", response: res, ...over });

test("environment variables: get, set, unset, has, toObject, and what changed is reported", async () => {
  const r = await run(`
    pm.environment.set("token", "new");
    pm.environment.set("added", 5);
    pm.environment.unset("host");
    pm.environment.set("same", "x"); pm.environment.unset("same");
    pm.environment.set("obj", { a: 1 });
    console.log(pm.environment.get("token"), pm.environment.has("host"), pm.environment.has("added"), pm.environment.get("missing"));
    console.log(JSON.stringify(pm.environment.toObject()));
  `);
  assert.equal(r.error, "");
  assert.deepEqual(r.env, { set: { token: "new", added: "5", obj: '{"a":1}' }, unset: ["host"] });
  assert.equal(r.logs[0].text, "new false true undefined");
  assert.equal(r.logs[1].text, '{"token":"new","added":5,"obj":{"a":1}}');
});

test("globals and collection variables are scopes of their own; old postman.* calls work", async () => {
  const r = await run(`
    pm.globals.set("g", "1"); pm.collectionVariables.set("c", "2");
    postman.setEnvironmentVariable("p", "3");
    console.log(pm.environment.get("g"), pm.globals.get("g"), pm.collectionVariables.get("c"), pm.variables.get("c"), postman.getEnvironmentVariable("p"));
    postman.clearEnvironmentVariable("token"); postman.setGlobalVariable("pg", "4"); postman.setNextRequest(null);
  `);
  assert.deepEqual(r.env, { set: { p: "3" }, unset: ["token"] });
  assert.deepEqual(r.collection, { set: { c: "2" }, unset: [] });
  assert.deepEqual(r.globals, { set: { g: "1", pg: "4" }, unset: [] });
  assert.equal(r.logs[0].text, "undefined 1 2 2 3");
});

test("each scope reads its own, and a name is looked up local, data, environment, collection (nearest folder first), globals", async () => {
  const vars = joinScopes({
    env: "who: env",
    folders: [{ folder: "Shop", text: "who: shop\nfolder: yes" }, { folder: "", text: "who: col\ncol: yes" }],
    globals: "who: glob\nglob: yes",
  });
  const r = await run(
    `console.log(pm.variables.get("who"), pm.environment.get("who"), pm.collectionVariables.get("who"), pm.globals.get("who"));
     console.log(pm.variables.get("folder"), pm.variables.get("col"), pm.variables.get("glob"), pm.environment.has("glob"), pm.variables.has("glob"));
     console.log(pm.variables.replaceIn("{{who}}-{{folder}}-{{col}}-{{glob}}"), JSON.stringify(pm.variables.toObject()));
     pm.collectionVariables.unset("col"); pm.globals.clear();`,
    { vars, data: { col: "data" } },
  );
  assert.deepEqual(r.logs.map((l) => l.text), [
    "env env shop glob",
    "yes data yes false true", // the data row comes before the collection
    'env-yes-data-yes {"who":"env","glob":"yes","folder":"yes","col":"data"}',
  ]);
  assert.deepEqual(r.collection, { set: {}, unset: ["col"] });
  assert.deepEqual(r.globals, { set: {}, unset: ["who", "glob"] });
  assert.deepEqual(r.env, { set: {}, unset: [] });
});

test("local variables win over the environment, are returned for the send, and never saved", async () => {
  const r = await run(`
    pm.variables.set("token", "local");
    pm.variables.set("only", "here");
    console.log(pm.variables.get("token"), pm.environment.get("token"), pm.variables.has("host"), pm.variables.get("host"));
    console.log(pm.variables.replaceIn("{{host}}/{{token}}/{{only}}/{{nope}}"));
    pm.variables.unset("only");
  `, { local: { fromBefore: "1" } });
  assert.deepEqual(r.local, { fromBefore: "1", token: "local" });
  assert.deepEqual(r.env, { set: {}, unset: [] });
  assert.deepEqual(r.logs.map((l) => l.text), ["local old true a.io", "a.io/local/here/{{nope}}"]);
});

test("replaceIn also fills dynamic variables, but a variable of the same name wins", async () => {
  const r = await run(`
    console.log(pm.variables.replaceIn("{{$randomInt}}-{{host}}-{{$guid}}-{{$nope}}"));
    pm.variables.set("$randomInt", "mine");
    console.log(pm.variables.replaceIn("{{$randomInt}}"));
  `);
  assert.match(r.logs[0].text, /^\d+-a\.io-[0-9a-f-]{36}-\{\{\$nope\}\}$/);
  assert.equal(r.logs[1].text, "mine");
});

test("data-driven runs: pm.iterationData, lookup order local > data > environment, iteration numbers", async () => {
  const r = await run(`
    console.log(pm.iterationData.get("name"), pm.iterationData.has("name"), pm.iterationData.get("host"), pm.iterationData.has("nope"));
    console.log(pm.variables.get("name"), pm.variables.get("host"), pm.environment.get("name"), pm.variables.has("name"));
    console.log(pm.variables.replaceIn("{{name}}/{{host}}/{{token}}"));
    pm.variables.set("name", "local-wins");
    console.log(pm.variables.get("name"), JSON.stringify(pm.variables.toObject()));
    console.log(pm.info.iteration, pm.info.iterationCount, JSON.stringify(pm.iterationData.toObject()));
  `, { data: { name: "Ann", host: "from-data" }, iteration: 2, iterationCount: 5 });
  assert.equal(r.error, "");
  assert.deepEqual(r.logs.map((l) => l.text), [
    "Ann true from-data false",
    "Ann from-data undefined true", // the data row beats the environment's host ("a.io"); the environment itself is untouched
    "Ann/from-data/old",
    'local-wins {"host":"from-data","token":"old","name":"local-wins"}',
    '2 5 {"name":"Ann","host":"from-data"}',
  ]);
  assert.deepEqual(r.env, { set: {}, unset: [] }); // reading data never changes the environment
  // Outside a data-driven run everything is empty and the iteration is 0 of 1.
  const plain = await run(`console.log(pm.iterationData.get("name"), pm.iterationData.has("x"), pm.info.iteration, pm.info.iterationCount)`);
  assert.equal(plain.logs[0].text, "undefined false 0 1");
});

test("setNextRequest from either API is reported; the last call wins; no call means undefined", async () => {
  assert.equal((await run(`console.log(1)`)).next, undefined);
  assert.equal((await run(`postman.setNextRequest("Users/Create")`)).next, "Users/Create");
  assert.equal((await run(`pm.execution.setNextRequest("A"); pm.execution.setNextRequest("B")`)).next, "B");
  assert.equal((await run(`postman.setNextRequest(null)`)).next, null);
  assert.equal((await run(`pm.execution.setNextRequest("")`)).next, null); // nothing to jump to: end
  assert.equal((await run(`pm.execution.setNextRequest(5)`)).next, null);
});

test("variable names and line breaks in values", async () => {
  assert.match((await run(`pm.environment.set("a:b", 1)`)).error, /can't be empty or contain ":"/);
  assert.match((await run(`pm.variables.set("", 1)`)).error, /can't be empty/);
  const r = await run(`pm.environment.set("multi", "l1\\nl2")`);
  assert.equal(r.error, "");
  assert.match(r.logs[0].text, /line breaks/);
});

test("pre-request: edit headers, url query, body and method", async () => {
  const r = await run(`
    pm.request.headers.add({ key: "X-Added", value: "1" });
    pm.request.headers.upsert({ key: "accept", value: "new/type" });
    pm.request.headers.remove("X-Keep");
    pm.request.headers.add("X-String: from string");
    console.log(pm.request.headers.get("ACCEPT"), pm.request.headers.has("x-keep"), JSON.stringify(pm.request.headers.toObject()));
    pm.request.url.query.add({ key: "z", value: "a b&c" });
    pm.request.url.query.upsert({ key: "x", value: "9" });
    pm.request.url.query.remove("y");
    console.log(pm.request.url.query.get("x"), pm.request.url.toString());
    pm.request.body.raw = '{"signed":true}';
    pm.request.method = "post";
  `);
  assert.equal(r.error, "");
  assert.deepEqual(r.request, {
    method: "POST",
    url: "https://x.io/a?x=9&z=a%20b%26c#frag",
    headers: "accept: new/type\nX-Added: 1\nX-String: from string",
    bodyType: "text",
    body: '{"signed":true}',
  });
  assert.equal(r.logs[0].text, 'new/type false {"accept":"new/type","X-Added":"1","X-String":"from string"}');
});

test("pre-request: untouched parts are passed back exactly as typed; url can be replaced", async () => {
  const same = await run(`pm.request.url.query.get("y"); pm.request.headers.get("accept");`);
  assert.deepEqual(same.request, ctxOf().request);
  const replaced = await run(`pm.request.url = "https://other.io/{{id}}?q=1"`);
  assert.equal(replaced.request.url, "https://other.io/{{id}}?q=1");
  // {{variables}} survive being added to the query
  const v = await run(`pm.request.url.query.add({ key: "k", value: "{{token}}" })`);
  assert.equal(v.request.url, "https://x.io/a?x=1&y=two%20words&k={{token}}#frag");
});

test("a test script cannot change the request", async () => {
  const r = await asTest(`pm.request.headers.add({ key: "X", value: "1" }); pm.request.method = "DELETE";`);
  assert.deepEqual(r.request, ctxOf().request);
});

test("pm.response: fields, json(), headers, and the status/header assertions", async () => {
  const r = await asTest(`
    console.log(pm.response.code, pm.response.status, pm.response.responseTime, pm.response.responseSize);
    console.log(pm.response.json().name, pm.response.text().length, pm.response.headers.get("content-type"), pm.response.headers.has("X-ID"));
    pm.test("status", () => { pm.response.to.have.status(201); pm.response.to.have.status("Created"); pm.response.to.be.success; pm.response.to.be.json; pm.response.to.be.withBody; });
    pm.test("header", () => { pm.response.to.have.header("X-Id"); pm.response.to.have.header("x-id", "7"); });
    pm.test("body", () => { pm.response.to.have.body(/"name":"Ann"/); });
    pm.test("wrong status", () => pm.response.to.have.status(200));
    pm.test("wrong reason", () => pm.response.to.have.status("OK"));
    pm.test("not ok", () => { pm.response.to.be.ok; });
    pm.test("not an error", () => { pm.response.to.be.error; });
    pm.test("missing header", () => pm.response.to.have.header("X-Nope"));
    pm.test("wrong header value", () => pm.response.to.have.header("X-Id", "8"));
  `);
  assert.equal(r.error, "");
  assert.deepEqual(r.logs.map((l) => l.text), ["201 Created 12 38", "Ann 38 application/json true"]);
  assert.deepEqual(r.tests.map((t) => [t.name, t.passed]), [
    ["status", true], ["header", true], ["body", true], ["wrong status", false], ["wrong reason", false], ["not ok", false], ["not an error", false], ["missing header", false], ["wrong header value", false],
  ]);
  assert.deepEqual(r.tests.filter((t) => !t.passed).map((t) => t.error), [
    "expected response to have status code 200 but got 201",
    "expected response to have status reason OK but got Created",
    "expected response to be 200 OK but got 201",
    "expected response to be an error (4xx or 5xx) response but got 201",
    "expected response to have header X-Nope",
    "expected response header X-Id to be 8 but got 7",
  ]);
});

test("pm.response is absent in a pre-request script; non-JSON bodies throw from json()", async () => {
  assert.equal((await run(`console.log(typeof pm.response)`)).logs[0].text, "undefined");
  const r = await asTest(`pm.test("json", () => pm.response.json())`, { ...response, body: "<html>" });
  assert.equal(r.tests[0].passed, false);
  assert.match(r.tests[0].error!, /JSON/);
  assert.match((await asTest(`pm.test("x", () => { pm.response.to.be.json; })`, { ...response, body: "nope" })).tests[0].error!, /to be JSON/);
});

test("pm.test and pm.expect: chai assertions, async tests, done callbacks, order, isolation", async () => {
  const r = await run(`
    pm.test("first", () => { pm.expect(1 + 1).to.equal(2); pm.expect({ a: [1, 2] }).to.have.deep.property("a", [1, 2]); pm.expect("abc").to.include("b").and.have.lengthOf(3); });
    pm.test("slow async", async () => { await new Promise((r) => setTimeout(r, 20)); pm.expect(true).to.be.true; });
    pm.test("fails", () => pm.expect(1).to.equal(2));
    pm.test("throws", () => { throw new TypeError("boom"); });
    pm.test("done ok", (done) => { setTimeout(() => done(), 5); });
    pm.test("done err", (done) => { setTimeout(() => done(new Error("late failure")), 5); });
    pm.test("rejects", () => Promise.reject(new Error("rejected")));
    pm.test("last", () => {});
  `);
  assert.equal(r.error, "");
  assert.deepEqual(r.tests, [
    { name: "first", passed: true },
    { name: "slow async", passed: true },
    { name: "fails", passed: false, error: "expected 1 to equal 2" },
    { name: "throws", passed: false, error: "boom" },
    { name: "done ok", passed: true },
    { name: "done err", passed: false, error: "late failure" },
    { name: "rejects", passed: false, error: "rejected" },
    { name: "last", passed: true },
  ]);
});

test("script errors are reported, with what ran before them kept", async () => {
  const thrown = await run(`console.log("before"); pm.test("t", () => {}); throw new Error("script broke"); `);
  assert.equal(thrown.error, "script broke");
  assert.deepEqual([thrown.logs.length, thrown.tests.length], [1, 1]);
  assert.match((await run(`this is not javascript`)).error, /Unexpected|Invalid|SyntaxError/i);
  assert.equal((await run(`undefinedFunction()`)).error, "undefinedFunction is not defined");
  assert.equal((await run(`pm.visualizer.set("x")`)).error, "pm.visualizer is not supported yet");
});

test("scripts can assign undeclared variables, return early and use top-level await", async () => {
  const r = await run(`implicit = 5; console.log(implicit); const v = await Promise.resolve("awaited"); console.log(v); return; console.log("never");`);
  assert.equal(r.error, "");
  assert.deepEqual(r.logs.map((l) => l.text), ["5", "awaited"]);
});

test("pm.sendRequest: callback form, promise form, and the request it makes", async () => {
  const sent: HostRequest[] = [];
  const host: Host = {
    sendRequest: async (req) => {
      sent.push(req);
      if (req.url.includes("fail")) throw new Error("connection refused");
      return { ...response, body: '{"access_token":"tok123"}' };
    },
  };
  const r = await run(`
    pm.sendRequest("https://auth.io/plain", (err, res) => {
      pm.environment.set("viaCallback", res.json().access_token);
      pm.test("inside callback", () => pm.expect(res.code).to.equal(201));
    });
    const res = await pm.sendRequest({
      url: "https://auth.io/token", method: "post",
      header: [{ key: "X-A", value: "1" }],
      body: { mode: "urlencoded", urlencoded: [{ key: "grant type", value: "{{id}}&x" }, { key: "off", value: "1", disabled: true }] },
    });
    pm.environment.set("viaPromise", res.json().access_token);
    pm.sendRequest({ url: "https://auth.io/json", method: "PUT", body: { mode: "raw", raw: "{}", options: { raw: { language: "json" } } } }, () => {});
    pm.sendRequest("https://auth.io/fail", (err) => pm.test("error reaches callback", () => pm.expect(err.message).to.equal("connection refused")));
    try { await pm.sendRequest("https://auth.io/fail"); } catch (e) { console.log("caught", e.message); }
  `, {}, host);
  assert.equal(r.error, "");
  assert.deepEqual(r.env.set, { viaCallback: "tok123", viaPromise: "tok123" });
  assert.deepEqual(r.tests, [{ name: "inside callback", passed: true }, { name: "error reaches callback", passed: true }]);
  assert.equal(r.logs[0].text, "caught connection refused");
  assert.deepEqual(sent[0], { method: "GET", url: "https://auth.io/plain", headers: [], body: null });
  assert.deepEqual(sent[1], {
    method: "POST", url: "https://auth.io/token",
    headers: [["X-A", "1"], ["Content-Type", "application/x-www-form-urlencoded"]],
    body: "grant%20type={{id}}%26x",
  });
  assert.deepEqual(sent[2].headers, [["Content-Type", "application/json"]]);
});

test("pm.sendRequest: unsupported bodies, callback exceptions", async () => {
  const host: Host = { sendRequest: async () => response };
  assert.match((await run(`await pm.sendRequest({ url: "x", method: "POST", body: { mode: "formdata", formdata: [] } })`, {}, host)).error, /"formdata" body isn't supported/);
  const r = await run(`pm.sendRequest("https://x.io", () => { throw new Error("callback broke"); });`, {}, host);
  assert.equal(r.error, "callback broke");
});

test("libraries: lodash, CryptoJS (checked against Node's crypto), uuid, chai via require", async () => {
  const r = await run(`
    const _l = require("lodash");
    pm.environment.set("chunks", JSON.stringify(_.chunk([1, 2, 3, 4, 5], 2)));
    pm.environment.set("sameLodash", String(_l === _));
    pm.environment.set("hmac", CryptoJS.HmacSHA256("msg", "key").toString(CryptoJS.enc.Hex));
    pm.environment.set("md5", CryptoJS.MD5("hello").toString());
    pm.environment.set("sha256", require("crypto-js").SHA256("hello").toString(CryptoJS.enc.Hex));
    pm.environment.set("b64", CryptoJS.enc.Base64.stringify(CryptoJS.enc.Utf8.parse("hello")));
    pm.environment.set("hmacB64", CryptoJS.enc.Base64.stringify(CryptoJS.HmacSHA256("msg", "key")));
    const enc = CryptoJS.AES.encrypt("secret text", "passphrase").toString();
    pm.environment.set("aes", CryptoJS.AES.decrypt(enc, "passphrase").toString(CryptoJS.enc.Utf8));
    pm.environment.set("uuid", require("uuid").v4());
    pm.environment.set("chai", String(typeof require("chai").expect));
  `);
  assert.equal(r.error, "");
  const e = r.env.set;
  assert.equal(e.chunks, "[[1,2],[3,4],[5]]");
  assert.equal(e.sameLodash, "true");
  assert.equal(e.hmac, createHmac("sha256", "key").update("msg").digest("hex"));
  assert.equal(e.md5, createHash("md5").update("hello").digest("hex"));
  assert.equal(e.sha256, createHash("sha256").update("hello").digest("hex"));
  assert.equal(e.b64, "aGVsbG8=");
  assert.equal(e.hmacB64, createHmac("sha256", "key").update("msg").digest("base64"));
  assert.equal(e.aes, "secret text");
  assert.match(e.uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(e.chai, "function");
  assert.equal((await run(`require("fs")`)).error, "Cannot find module 'fs'. Available here: lodash, crypto-js, uuid, chai, ajv, cheerio, moment, xml2js");
  assert.match((await run(`require("constructor")`)).error, /Cannot find module/);
});

test("network and messaging globals are hidden; console output is captured", async () => {
  const r = await run(`
    console.log(typeof fetch, typeof XMLHttpRequest, typeof WebSocket, typeof importScripts, typeof postMessage);
    console.log({ a: 1 }, [1, 2], null, undefined, new Error("e"), 12n);
    console.warn("careful"); console.error("bad"); console.info("fyi"); console.debug("dbg");
  `);
  assert.deepEqual(r.logs.map((l) => [l.level, l.text]), [
    ["log", "undefined undefined undefined undefined undefined"],
    ["log", '{"a":1} [1,2] null undefined e 12'],
    ["warn", "careful"], ["error", "bad"], ["info", "fyi"], ["debug", "dbg"],
  ]);
});

test("a flood of console output is capped", async () => {
  const r = await run(`for (let i = 0; i < 5000; i++) console.log("x".repeat(20000));`);
  assert.equal(r.logs.length, 1000);
  assert.equal(r.logs[0].text.length, 10000);
});

const passes = (r: Awaited<ReturnType<typeof run>>) => r.tests.map((t) => `${t.name}:${t.passed}`);
/** One pm.test per expression, named by its position. */
const each = (...calls: string[]) => calls.map((c, i) => `pm.test("${i}", () => ${c});`).join("\n");
const results = (...passed: boolean[]) => passed.map((p, i) => `${i}:${p}`);

test("pm.response.to.have.jsonBody and body, and their .not forms", async () => {
  const have = "pm.response.to.have";
  const not = "pm.response.to.not.have";
  const r = await asTest(each(
    `${have}.jsonBody()`, `${have}.jsonBody("tags[1]")`, `${have}.jsonBody("name", "Ann")`, `${have}.jsonBody("name", "Bo")`,
    `${have}.jsonBody({ id: 7, name: "Ann", tags: ["a", "b"] })`, `${have}.jsonBody("missing")`,
    `${not}.jsonBody("missing")`, `${not}.jsonBody("name")`, `pm.response.to.have.not.jsonBody()`,
    `${have}.body()`, `${have}.body(/Ann/)`, `${have}.body("nope")`, `${not}.body("nope")`, `${not}.body()`,
    `${not}.status(500)`, `${not}.header("X-Id")`,
  ));
  assert.equal(r.error, "");
  assert.deepEqual(passes(r), results(true, true, true, false, true, false, true, false, false, true, true, false, true, false, true, false));
  const empty = await asTest(each(`${have}.body()`, `${not}.body()`, `${have}.jsonBody()`, `${not}.jsonBody()`), { ...response, body: "" });
  assert.deepEqual(passes(empty), results(false, true, false, true));
});

test("pm.response.to.have.jsonSchema validates the JSON body, and .not inverts it", async () => {
  const good = `{ type: "object", required: ["id"], properties: { id: { type: "integer" }, name: { type: "string", format: "unheard-of" } } }`;
  const bad = `{ type: "object", properties: { id: { type: "string" } } }`;
  const r = await asTest(each(
    `pm.response.to.have.jsonSchema(${good})`, `pm.response.to.have.jsonSchema(${bad})`,
    `pm.response.to.not.have.jsonSchema(${bad})`, `pm.response.to.not.have.jsonSchema(${good})`,
    `pm.response.to.not.have.jsonSchema({ type: "strin" })`,
  ));
  assert.equal(r.error, "");
  assert.deepEqual(passes(r), results(true, false, true, false, false));
  assert.match(r.tests[1].error ?? "", /data\/id must be string/);
});

test("pm.cookies reads the cookies this request's address gets", async () => {
  const r = await asTest(`console.log(pm.cookies.has("sid"), pm.cookies.get("sid"), pm.cookies.has("nope"), pm.cookies.get("nope"), JSON.stringify(pm.cookies.toObject()));`, response, { cookies: { sid: "abc" } });
  assert.equal(r.error, "");
  assert.equal(r.logs[0].text, 'true abc false undefined {"sid":"abc"}');
});

test("the legacy tests[] object, responseBody, data and xml2Json", async () => {
  const r = await asTest(
    `tests["status"] = true;
     tests["body"] = responseBody.includes("Ann");
     tests["no"] = false;
     const x = xml2Json('<a id="1"><b> two </b><c>3</c><c>4</c></a>');
     console.log(data.name, data.nope, JSON.stringify(x));`,
    response,
    { data: { name: "Ann" } },
  );
  assert.equal(r.error, "");
  assert.deepEqual(passes(r), ["status:true", "body:true", "no:false"]);
  assert.equal(r.logs[0].text, 'Ann undefined {"a":{"$":{"id":"1"},"b":"two","c":["3","4"]}}');
  const own = await run(`const data = 1, tests = 2, responseBody = 3; console.log(data + tests + responseBody);`);
  assert.equal(own.logs[0].text, "6");
});
