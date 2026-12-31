import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSplit, keySplit, readSplit, splitBounds } from "./split.ts";

test("a kept position is used, junk is not", () => {
  assert.equal(readSplit("35"), 35);
  for (const raw of [null, "", "  ", "abc", "NaN", "Infinity"]) assert.equal(readSplit(raw), 50);
  assert.equal(readSplit("2"), 20);
  assert.equal(readSplit("99"), 80);
});

test("neither pane can be dragged away", () => {
  assert.equal(clampSplit(-10), 20);
  assert.equal(clampSplit(140), 80);
});

test("arrow keys move the divider", () => {
  assert.equal(keySplit(50, "ArrowUp"), 48);
  assert.equal(keySplit(50, "ArrowDown"), 52);
  assert.equal(keySplit(50, "Home"), 20);
  assert.equal(keySplit(50, "End"), 80);
  assert.equal(keySplit(20, "ArrowUp"), 20);
  assert.equal(keySplit(50, "a"), null);
});

test("the bounds are what both panes can really have", () => {
  assert.deepEqual(splitBounds(1010, 10), { lo: 20, hi: 80 });
  assert.deepEqual(splitBounds(410, 10), { lo: 40, hi: 60 });
  assert.deepEqual(splitBounds(330, 10), { lo: 50, hi: 50 });
  for (const height of [0, 10, 200]) assert.deepEqual(splitBounds(height, 10), { lo: 50, hi: 50 });
});

test("keys step from what is shown, within the bounds", () => {
  assert.equal(clampSplit(20, 40, 60), 40);
  assert.equal(keySplit(20, "ArrowDown", 40, 60), 42);
  assert.equal(keySplit(80, "ArrowUp", 40, 60), 58);
  assert.equal(keySplit(50, "Home", 40, 60), 40);
  assert.equal(keySplit(50, "End", 40, 60), 60);
});
