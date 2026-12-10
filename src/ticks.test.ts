import { test } from "node:test";
import assert from "node:assert/strict";
import { ticks } from "./ticks.ts";

const names = ["01 Login", "02 List", "03 Delete"];
const step = (name: string, ok = true) => ({ name, ok });

test("before a run every request is still to do; at the start the first is next", () => {
  assert.deepEqual(ticks(names, [], false), ["todo", "todo", "todo"]);
  assert.deepEqual(ticks(names, [], true), ["next", "todo", "todo"]);
});

test("during a run: passed, failed, and the one that follows the last step", () => {
  assert.deepEqual(ticks(names, [step("01 Login")], true), ["ok", "next", "todo"]);
  assert.deepEqual(ticks(names, [step("01 Login"), step("02 List", false)], true), ["ok", "bad", "next"]);
});

test("a finished run has no next; what was never reached stays to do", () => {
  assert.deepEqual(ticks(names, [step("01 Login"), step("02 List", false), step("03 Delete")], false), ["ok", "bad", "ok"]);
  assert.deepEqual(ticks(names, [step("01 Login", false)], false), ["bad", "todo", "todo"]); // stopped at the first failure
});

test("a request that failed in any iteration is bad, and a new iteration points at the first request again", () => {
  const two = [step("01 Login"), step("02 List", false), step("03 Delete"), step("01 Login"), step("02 List"), step("03 Delete")];
  assert.deepEqual(ticks(names, two, false), ["ok", "bad", "ok"]);
  assert.deepEqual(ticks(names, two, true), ["next", "bad", "ok"]);
});

test("a step whose name is not in the list (the list changed) points at nothing; an empty list is empty", () => {
  assert.deepEqual(ticks(names, [step("gone")], true), ["todo", "todo", "todo"]);
  assert.deepEqual(ticks([], [], true), []);
});
