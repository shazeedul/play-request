import { test } from "node:test";
import assert from "node:assert/strict";
import { clampSplit, keySplit, readSplit } from "./split.ts";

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
