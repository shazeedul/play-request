import { test } from "node:test";
import assert from "node:assert/strict";
import { filterCommands, type Command } from "./commands.ts";

const cmd = (label: string, hint?: string): Command => ({ id: label, label, hint, run: () => {} });
const labels = (cs: Command[]) => cs.map((c) => c.label);

const all = [cmd("List users", "orders-api"), cmd("Get user", "orders-api"), cmd("New request"), cmd("Run orders-api"), cmd("Environment: staging"), cmd("Delete user", "billing")];

test("with nothing typed every command is listed, in order", () => {
  assert.deepEqual(filterCommands(all, ""), all);
  assert.deepEqual(filterCommands(all, "   "), all);
});

test("a label that starts with the word comes first, then one that only contains it", () => {
  assert.deepEqual(labels(filterCommands(all, "user")), ["List users", "Get user", "Delete user"]); // equal matches keep their order
  assert.deepEqual(labels(filterCommands(all, "get")), ["Get user"]);
  assert.deepEqual(labels(filterCommands([cmd("List users"), cmd("User settings")], "user")), ["User settings", "List users"]);
});

test("every word must match, in any order, in the label or the hint; case does not matter", () => {
  assert.deepEqual(labels(filterCommands(all, "USER billing")), ["Delete user"]);
  assert.deepEqual(labels(filterCommands(all, "user orders")), ["List users", "Get user"]);
  assert.deepEqual(labels(filterCommands(all, "staging environment")), ["Environment: staging"]);
});

test("only whole text matches: letters scattered through a label do not", () => {
  assert.deepEqual(labels(filterCommands([cmd("Close this tab"), cmd("List users")], "list")), ["List users"]);
});

test("nothing matches nothing", () => {
  assert.deepEqual(filterCommands(all, "zzz"), []);
  assert.deepEqual(filterCommands([], "a"), []);
});
