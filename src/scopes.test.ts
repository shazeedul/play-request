import { test } from "node:test";
import assert from "node:assert/strict";
import { applyScopeChanges, hasScopes, joinScopes, scopeChanges, splitScopes, type Scopes } from "./scopes.ts";
import { parseVars, resolveVars } from "./vars.ts";

const scopes = (over: Partial<Scopes> = {}): Scopes => ({
  env: "host: env.io\ntoken: e",
  folders: [{ folder: "Shop/Reads", text: "page: 2" }, { folder: "Shop", text: "token: shop\nbase: https://{{host}}" }, { folder: "", text: "token: c\nonly: col" }],
  globals: "token: g\nonly: glob\nglobal: yes",
  ...over,
});

test("the scopes go into one text in order, so the first definition wins: environment, nearest folder, collection, globals", () => {
  const text = joinScopes(scopes());
  assert.equal(
    text,
    "host: env.io\ntoken: e\n//@scope folder Shop/Reads\npage: 2\n//@scope folder Shop\ntoken: shop\nbase: https://{{host}}\n//@scope collection\ntoken: c\nonly: col\n//@scope globals\ntoken: g\nonly: glob\nglobal: yes",
  );
  // The markers are comments, so filling {{name}} works on it unchanged.
  assert.equal(resolveVars("{{token}} {{page}} {{only}} {{global}} {{base}}", text), "e 2 col yes https://{{host}}");
  assert.ok(!parseVars(text).some(([k]) => k.startsWith("//")));
  assert.equal(resolveVars("{{token}}", joinScopes(scopes({ env: "" }))), "shop"); // without it in the environment, the nearest folder's
});

test("splitting gives the scopes back, and a text without markers is all environment", () => {
  assert.deepEqual(splitScopes(joinScopes(scopes())), scopes());
  const empty = { env: "", folders: [{ folder: "", text: "" }], globals: "" };
  assert.deepEqual(splitScopes(joinScopes(empty)), empty);
  assert.deepEqual(splitScopes("a: 1\n// note\nb: 2"), { env: "a: 1\n// note\nb: 2", folders: [], globals: "" });
  assert.equal(hasScopes("a: 1"), false);
  assert.equal(hasScopes(joinScopes(empty)), true);
  // A comment that only looks a bit like a marker is just a comment in the environment.
  assert.deepEqual(splitScopes("//@scope nonsense\na: 1").env, "//@scope nonsense\na: 1");
});

test("script changes land in their own scope", () => {
  const text = joinScopes(scopes());
  const after = splitScopes(
    applyScopeChanges(text, {
      env: { set: { token: "E2", newEnv: "1" }, unset: [] },
      collection: { set: { token: "C2", page: "3", fresh: "f" }, unset: ["only"] },
      globals: { set: { global: "no" }, unset: ["only"] },
    }),
  );
  assert.equal(after.env, "host: env.io\ntoken: E2\nnewEnv: 1");
  // token and page are changed where they were read (the nearest folder that has them); a new one goes to the nearest folder
  // that has variables (Shop/Reads); unset removes it from every folder.
  assert.deepEqual(after.folders, [
    { folder: "Shop/Reads", text: "page: 3\nfresh: f" },
    { folder: "Shop", text: "token: C2\nbase: https://{{host}}" },
    { folder: "", text: "token: c" },
  ]);
  assert.equal(after.globals, "token: g\nglobal: no");
});

test("a new collection variable with no folder variables anywhere goes to the collection's own", () => {
  const text = joinScopes({ env: "", folders: [{ folder: "a/b", text: "" }, { folder: "a", text: "// a comment, no variables" }, { folder: "", text: "" }], globals: "" });
  const after = splitScopes(applyScopeChanges(text, { env: { set: {}, unset: [] }, collection: { set: { x: "1" }, unset: [] } }));
  assert.deepEqual(after.folders.map((f) => f.text), ["", "// a comment, no variables", "x: 1"]);
});

test("a plain environment text stays plain unless a script sets a collection variable or a global", () => {
  const plain = "a: 1\n// keep me\nb: 2";
  assert.equal(applyScopeChanges(plain, { env: { set: { b: "3" }, unset: [] } }), "a: 1\n// keep me\nb: 3");
  assert.equal(applyScopeChanges(plain, { env: { set: {}, unset: [] }, collection: { set: {}, unset: [] }, globals: { set: {}, unset: [] } }), plain);
  // With nowhere to put them yet, the collection's own and the globals are added.
  const added = splitScopes(applyScopeChanges(plain, { env: { set: {}, unset: [] }, collection: { set: { c: "1" }, unset: [] }, globals: { set: { g: "2" }, unset: [] } }));
  assert.deepEqual(added, { env: plain, folders: [{ folder: "", text: "c: 1" }], globals: "g: 2" });
});

test("what changed, scope by scope, so only that is saved", () => {
  const before = joinScopes(scopes());
  assert.deepEqual(scopeChanges(before, before), { folders: [] });
  const after = applyScopeChanges(before, { env: { set: {}, unset: [] }, collection: { set: { page: "9" }, unset: [] } });
  assert.deepEqual(scopeChanges(before, after), { folders: [{ folder: "Shop/Reads", text: "page: 9" }] });
  const envOnly = applyScopeChanges(before, { env: { set: { token: "x" }, unset: [] } });
  assert.deepEqual(scopeChanges(before, envOnly), { env: "host: env.io\ntoken: x", folders: [] });
  const glob = applyScopeChanges(before, { env: { set: {}, unset: [] }, globals: { set: { n: "1" }, unset: [] } });
  assert.deepEqual(scopeChanges(before, glob), { globals: "token: g\nonly: glob\nglobal: yes\nn: 1", folders: [] });
  // From a plain text, the collection's own appears as a change when a script adds to it.
  assert.deepEqual(scopeChanges("a: 1", applyScopeChanges("a: 1", { env: { set: {}, unset: [] }, collection: { set: { c: "1" }, unset: [] } })), { folders: [{ folder: "", text: "c: 1" }] });
});
