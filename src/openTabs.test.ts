import { test } from "node:test";
import assert from "node:assert/strict";
import { close, open, patch, select, single, type NewTab } from "./openTabs.ts";

const blank = (root: string | null = null): NewTab<string> => ({ root, saved: null, label: "New request", dirty: false, start: "blank" });
const saved = (name: string, root = "/c"): NewTab<string> => ({ root, saved: name, label: name, dirty: false, start: name });
const labels = (s: { tabs: { label: string }[] }) => s.tabs.map((t) => t.label);
const activeLabel = (s: { tabs: { id: number; label: string }[]; active: number }) => s.tabs.find((t) => t.id === s.active)?.label;

test("opening a request takes the place of an untouched new request, then adds tabs", () => {
  let s = single(blank());
  s = open(s, saved("Get user"));
  assert.deepEqual(labels(s), ["Get user"]); // the empty tab is not left behind
  s = open(s, saved("List users"));
  assert.deepEqual(labels(s), ["Get user", "List users"]);
  assert.equal(activeLabel(s), "List users");
});

test("a new request someone started typing in is kept when something else opens", () => {
  let s = single(blank());
  s = patch(s, s.active, { dirty: true, label: "My draft" });
  s = open(s, saved("Get user"));
  assert.deepEqual(labels(s), ["My draft", "Get user"]);
});

test("a saved request that is already open is shown, not opened twice", () => {
  let s = open(open(single(blank()), saved("A")), saved("B"));
  s = open(s, saved("A"));
  assert.deepEqual(labels(s), ["A", "B"]);
  assert.equal(activeLabel(s), "A");
  // the same name in another collection is another request
  s = open(s, saved("A", "/other"));
  assert.equal(s.tabs.length, 3);
});

test("two new requests are two tabs once the first has edits", () => {
  let s = single(blank());
  s = patch(s, s.active, { dirty: true });
  s = open(s, blank("/c"));
  assert.equal(s.tabs.length, 2);
  s = open(s, blank("/c")); // the second is untouched, so it is reused
  assert.equal(s.tabs.length, 2);
  assert.equal(s.tabs[1].root, "/c");
});

test("a replaced tab gets a new id, so its editor starts again", () => {
  const s = single(blank());
  const t = open(s, saved("A"));
  assert.notEqual(t.active, s.active);
});

test("closing the shown tab shows the one that slides into its place, else the last", () => {
  let s = open(open(open(single(blank()), saved("A")), saved("B")), saved("C"));
  s = select(s, s.tabs[1].id); // B
  s = close(s, s.active, () => blank());
  assert.deepEqual(labels(s), ["A", "C"]);
  assert.equal(activeLabel(s), "C");
  s = close(s, s.active, () => blank());
  assert.equal(activeLabel(s), "A"); // C was last
});

test("closing another tab leaves the shown one alone", () => {
  let s = open(open(single(blank()), saved("A")), saved("B"));
  const a = s.tabs[0].id;
  s = close(s, a, () => blank());
  assert.deepEqual(labels(s), ["B"]);
  assert.equal(activeLabel(s), "B");
  assert.equal(close(s, 999, () => blank()), s);
});

test("closing the last tab leaves a fresh new request", () => {
  let s = open(single(blank()), saved("A"));
  s = close(s, s.active, () => blank("/c"));
  assert.equal(s.tabs.length, 1);
  assert.deepEqual([s.tabs[0].label, s.tabs[0].saved, s.tabs[0].root], ["New request", null, "/c"]);
  assert.equal(s.active, s.tabs[0].id);
});

test("ids are never reused", () => {
  let s = single(blank());
  const seen = new Set([s.active]);
  for (const n of ["A", "B", "C"]) {
    s = open(s, saved(n));
    s = patch(s, s.active, { dirty: true });
    seen.add(s.active);
    s = close(s, s.active, () => blank());
    seen.add(s.active);
  }
  assert.ok(seen.size >= 4);
  assert.equal(new Set(s.tabs.map((t) => t.id)).size, s.tabs.length);
});

test("patch changes one tab; select ignores an id that is not open", () => {
  let s = open(open(single(blank()), saved("A")), saved("B"));
  s = patch(s, s.tabs[0].id, { label: "A2", saved: "A2" });
  assert.deepEqual(labels(s), ["A2", "B"]);
  assert.equal(select(s, 999), s);
});
