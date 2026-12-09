import { test } from "node:test";
import assert from "node:assert/strict";
import { pathAndQuery, routeLabel, routesFromExamples } from "./mock.ts";
import { makeExample } from "./examples.ts";

test("pathAndQuery: the path and query whatever precedes them", () => {
  const same = { path: "/users/1", query: [["x", "1"], ["y", "a b"]] };
  for (const url of ["{{base}}/users/1?x=1&y=a b", "https://api.example.com/users/1?x=1&y=a b", "http://localhost:3000/users/1?x=1&y=a b#frag", "/users/1?x=1&y=a b", "api.example.com/users/1?x=1&y=a b", "{{host}}:3000/users/1?x=1&y=a b", "  {{base}}/users/1?x=1&y=a b  "]) {
    assert.deepEqual(pathAndQuery(url), same, url);
  }
  assert.deepEqual(pathAndQuery("{{base}}"), { path: "/", query: [] });
  assert.deepEqual(pathAndQuery("https://x.io"), { path: "/", query: [] });
  assert.deepEqual(pathAndQuery("{{base}}/"), { path: "/", query: [] });
  assert.deepEqual(pathAndQuery("{{base}}/users/:id/items/{{itemId}}"), { path: "/users/:id/items/{{itemId}}", query: [] }); // wildcards are kept as written
  assert.deepEqual(pathAndQuery("{{base}}/s?flag&page={{page}}&e="), { path: "/s", query: [["flag", ""], ["page", "{{page}}"], ["e", ""]] });
  assert.deepEqual(pathAndQuery(""), { path: "/", query: [] });
});

test("routesFromExamples: one route per example, in order, bad statuses skipped, body only when the request had one", () => {
  const res = (status: number, body = "{}") => ({ status, statusText: "", headers: [["content-type", "application/json"]] as [string, string][], body });
  const ex = (name: string, method: string, url: string, status: number, bodyType = "none", body = "") =>
    makeExample(name, { method, url, bodyType, body }, res(status), new Date(0));
  const routes = routesFromExamples([
    { name: "Users/Get", examples: [ex("Found", "get", "{{base}}/users/1", 200), ex("Gone", "GET", "{{base}}/users/1", 410), ex("Broken", "GET", "{{base}}/x", 0)] },
    { name: "Users/Create", examples: [ex("Created", "POST", "{{base}}/users?dry=1", 201, "json", '{"n":1}'), ex("Typed none", "POST", "{{base}}/users", 201, "none", "ignored")] },
    { name: "Empty", examples: [] },
  ]);
  assert.deepEqual(routes.map((r) => [r.from, r.name, r.method, routeLabel(r), r.status, r.requestBody]), [
    ["Users/Get", "Found", "GET", "/users/1", 200, ""],
    ["Users/Get", "Gone", "GET", "/users/1", 410, ""],
    ["Users/Create", "Created", "POST", "/users?dry=1", 201, '{"n":1}'],
    ["Users/Create", "Typed none", "POST", "/users", 201, ""],
  ]);
  assert.deepEqual(routes[0].headers, [["content-type", "application/json"]]);
  assert.equal(routes[0].body, "{}");
  assert.equal(routeLabel({ path: "/s", query: [["a", "1"], ["flag", ""]] }), "/s?a=1&flag");
});
