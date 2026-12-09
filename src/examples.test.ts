import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanExamples, defaultName, exampleRes, makeExample, MAX_BODY } from "./examples.ts";

const res = { status: 201, statusText: "Created", headers: [["Content-Type", "application/json"], ["X-Id", "7"]] as [string, string][], body: '{"id":7}' };
const request = { method: "POST", url: "{{base}}/users", bodyType: "json", body: '{"name":"Ann"}' };

test("makeExample keeps the request and response, names it, and leaves out auth and request headers", () => {
  const ex = makeExample("  Created user ", { ...request, ...{ headers: "Authorization: Bearer secret", auth: { type: "bearer", token: "secret" } } } as typeof request, res, new Date("2026-12-09T10:00:00Z"));
  assert.deepEqual(ex, {
    name: "Created user", savedAt: "2026-12-09T10:00:00.000Z", request,
    response: { status: 201, statusText: "Created", headers: res.headers, body: '{"id":7}' },
  });
  assert.ok(!JSON.stringify(ex).includes("secret")); // what the editor holds beyond the four request fields never gets in
  assert.equal(makeExample("", request, res).name, "201 Created");
  assert.equal(defaultName({ status: 204, statusText: "" }), "204");
});

test("a huge body is cut at the limit and says so", () => {
  const big = makeExample("big", request, { ...res, body: "x".repeat(MAX_BODY + 10) });
  assert.equal(big.response.body.length, MAX_BODY);
  assert.equal(big.response.truncated, true);
  const exact = makeExample("exact", request, { ...res, body: "x".repeat(MAX_BODY) });
  assert.equal(exact.response.truncated, undefined);
});

test("exampleRes gives the viewer a size and no time", () => {
  const view = exampleRes(makeExample("e", request, { ...res, body: "héllo" }));
  assert.deepEqual([view.status, view.size, view.ms, view.body], [201, 6, 0, "héllo"]); // é is two bytes
});

test("cleanExamples keeps good examples and forces the rest into shape", () => {
  const good = makeExample("ok", request, res, new Date(0));
  assert.deepEqual(cleanExamples([good]), [good]);
  assert.deepEqual(cleanExamples(undefined), []);
  assert.deepEqual(cleanExamples("nope"), []);
  const messy = cleanExamples([
    null, 5, { name: "no response" }, { response: "x" },
    { name: 7, response: { status: "404", statusText: null, headers: [["a", 1], ["bad"], "x", ["c", "d", "e"]], body: { a: 1 }, truncated: "yes" }, request: { method: null } },
    { response: { status: "abc" } },
  ]);
  assert.deepEqual(messy, [
    { name: "7", savedAt: "", request: { method: "GET", url: "", bodyType: "none", body: "" }, response: { status: 404, statusText: "", headers: [["a", "1"]], body: "[object Object]" } },
    { name: "Example", savedAt: "", request: { method: "GET", url: "", bodyType: "none", body: "" }, response: { status: 0, statusText: "", headers: [], body: "" } },
  ]);
});
