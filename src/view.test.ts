import { test } from "node:test";
import assert from "node:assert/strict";
import { shownView } from "./view.ts";

test("the requests show when nothing is over them", () => {
  assert.equal(shownView(null, false, false), "requests");
  assert.equal(shownView(null, false, true), "requests");
});

test("an open runner, mock or git panel shows in their place", () => {
  assert.equal(shownView(null, true, false), "panel");
});

test("a panel put behind lets the requests show", () => {
  assert.equal(shownView(null, true, true), "requests");
});

test("a page covers both", () => {
  assert.equal(shownView("settings", false, false), "page");
  assert.equal(shownView("live", true, false), "page");
  assert.equal(shownView("teams", true, true), "page");
});
