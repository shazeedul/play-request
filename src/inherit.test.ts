import { test } from "node:test";
import assert from "node:assert/strict";
import { cachedLoader, foldersAbove, folderText, parseFolder, resolveAuth } from "./inherit.ts";

const bearer = (token: string) => ({ type: "bearer", token });
const files = (o: Record<string, unknown>) => {
  const asked: string[] = [];
  const load = async (folder: string) => (asked.push(folder), folder in o ? (typeof o[folder] === "string" ? (o[folder] as string) : JSON.stringify({ auth: o[folder] })) : "");
  return { load, asked };
};

test("the folders above a request run from the nearest out to the collection", () => {
  assert.deepEqual(foldersAbove("Req"), [""]);
  assert.deepEqual(foldersAbove("a/Req"), ["a", ""]);
  assert.deepEqual(foldersAbove("a/b/c/Req"), ["a/b/c", "a/b", "a", ""]);
  assert.deepEqual(foldersAbove(""), [""]);
});

test("a request that doesn't inherit is left alone, and no folder is read", async () => {
  const { load, asked } = files({ "": bearer("collection") });
  for (const own of [{ type: "none" }, bearer("mine"), { type: "digest", username: "a", password: "b" }, undefined, null, "junk"]) {
    assert.deepEqual(await resolveAuth(own, "a/Req", load), { auth: own, from: null });
  }
  assert.deepEqual(asked, []);
});

test("inherit takes the nearest folder that sets auth, then the collection's, and reads no more than it needs", async () => {
  const f = files({ "": bearer("collection"), a: bearer("a"), "a/b": { type: "basic", username: "u", password: "p" } });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/b/Req", f.load), { auth: { type: "basic", username: "u", password: "p" }, from: 'the folder "a/b"' });
  assert.deepEqual(f.asked, ["a/b"]); // the nearest one answered
  const g = files({ "": bearer("collection"), a: bearer("a") });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/b/Req", g.load), { auth: bearer("a"), from: 'the folder "a"' });
  assert.deepEqual(g.asked, ["a/b", "a"]);
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "x/Req", g.load), { auth: bearer("collection"), from: "the collection" });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "Req", g.load), { auth: bearer("collection"), from: "the collection" });
});

test("a folder set to no auth stops the search, and one set to inherit passes it up", async () => {
  const stop = files({ "": bearer("collection"), a: { type: "none" } });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/Req", stop.load), { auth: { type: "none" }, from: 'the folder "a"' });
  const up = files({ "": bearer("collection"), a: { type: "inherit" }, "a/b": { type: "inherit" } });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/b/Req", up.load), { auth: bearer("collection"), from: "the collection" });
});

test("nothing above setting auth means no auth, and says so", async () => {
  const { load } = files({});
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/Req", load), { auth: { type: "none" }, from: "" });
  // settings with no auth in them (or an auth with no type) set nothing
  const odd = files({ "": "{}", a: '{"auth":{"token":"x"}}', "a/b": '{"scripts":1}' });
  assert.deepEqual(await resolveAuth({ type: "inherit" }, "a/b/Req", odd.load), { auth: { type: "none" }, from: "" });
});

test("a folder file that is broken is an error naming the folder, not a request sent without its auth", async () => {
  await assert.rejects(resolveAuth({ type: "inherit" }, "a/Req", files({ a: "{not json" }).load), /settings of the folder "a" \(folder\.json\) aren't valid JSON/);
  await assert.rejects(resolveAuth({ type: "inherit" }, "Req", files({ "": "[1]" }).load), /settings of the collection \(folder\.json\) should be a JSON object/);
  await assert.rejects(resolveAuth({ type: "inherit" }, "Req", async () => { throw "disk on fire"; }), /disk on fire/);
});

test("settings read back as they were written, and blank text is no settings", () => {
  const settings = { auth: { type: "bearer", token: "{{t}}" } };
  assert.deepEqual(parseFolder(folderText(settings), ""), settings);
  assert.ok(folderText(settings).endsWith("}\n"));
  assert.deepEqual(parseFolder("", "a"), {});
  assert.deepEqual(parseFolder(" \n", "a"), {});
});

test("a loader that is cached asks each folder once", async () => {
  const f = files({ "": bearer("c") });
  const load = cachedLoader(f.load);
  for (let i = 0; i < 3; i++) await resolveAuth({ type: "inherit" }, "a/Req", load);
  assert.deepEqual(f.asked, ["a", ""]);
});

test("a folder's variables are kept as a list of lines, read back as text, and an update keeps the rest of the file", async () => {
  const { updateFolder, folderVariables } = await import("./inherit.ts");
  const text = folderText({ auth: { type: "bearer", token: "t" }, variables: "a: 1\n// off: 2\nb: {{a}}\n" });
  assert.deepEqual(JSON.parse(text), { auth: { type: "bearer", token: "t" }, variables: ["a: 1", "// off: 2", "b: {{a}}"] });
  assert.deepEqual(parseFolder(text, ""), { auth: { type: "bearer", token: "t" }, variables: "a: 1\n// off: 2\nb: {{a}}" });
  assert.deepEqual(parseFolder('{"variables":"x: 1"}', ""), { variables: "x: 1" }); // a hand-written string is fine too
  assert.deepEqual(parseFolder('{"variables":[]}', ""), {});
  // Changing the variables keeps the auth, and the other way round; with nothing left the file is blank (removed).
  assert.deepEqual(JSON.parse(updateFolder(text, "", { variables: "c: 3" })), { auth: { type: "bearer", token: "t" }, variables: ["c: 3"] });
  assert.deepEqual(JSON.parse(updateFolder(text, "", { auth: { type: "none" } })), { auth: { type: "none" }, variables: ["a: 1", "// off: 2", "b: {{a}}"] });
  assert.deepEqual(JSON.parse(updateFolder(text, "", { variables: "  " })), { auth: { type: "bearer", token: "t" } });
  assert.equal(updateFolder(folderText({ variables: "a: 1" }), "", { variables: "" }), "");
  assert.equal(updateFolder("", "", { variables: "a: 1" }), folderText({ variables: "a: 1" }));
  // The variables of every folder above a request, nearest first, ending with the collection's.
  const files: Record<string, string> = { "": folderText({ variables: "c: col" }), a: folderText({ auth: { type: "none" } }), "a/b": folderText({ variables: "b: 1" }) };
  assert.deepEqual(await folderVariables("a/b/Req", async (f) => files[f] ?? ""), [
    { folder: "a/b", text: "b: 1" }, { folder: "a", text: "" }, { folder: "", text: "c: col" },
  ]);
});
