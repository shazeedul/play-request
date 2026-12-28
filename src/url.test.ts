import { test } from "node:test";
import assert from "node:assert/strict";
import { fillPath, pathVarNames, queryRows, setQuery } from "./url.ts";

test("query rows are read from the URL and written back as typed", () => {
  const url = "{{base}}/a?q={{who}}&flag&x=1=2#top";
  assert.deepEqual(queryRows(url), [["q", "{{who}}"], ["flag", ""], ["x", "1=2"]]);
  assert.equal(setQuery(url, queryRows(url)), url);
});

test("characters that would split a pair are encoded, empty rows are dropped", () => {
  const out = setQuery("http://x/a?old=1", [["a&b=c", "d&e#f"], ["", ""], ["", "v"]]);
  assert.equal(out, "http://x/a?a%26b%3Dc=d%26e%23f&=v");
  assert.equal(setQuery(out, []), "http://x/a");
});

test("path variables are found in the path only, not in the port or the query", () => {
  assert.deepEqual(pathVarNames("http://localhost:8000/users/:id/posts/:post/:id?at=/:no"), ["id", "post"]);
  assert.equal(fillPath("{{b}}/u/:id/p/:post?at=/:id", { id: "a/b", post: "" }), "{{b}}/u/a%2Fb/p/:post?at=/:id");
  assert.equal(fillPath("/u/:id", undefined), "/u/:id");
});
