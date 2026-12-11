import { test } from "node:test";
import assert from "node:assert/strict";
import { shortcutFor } from "./keys.ts";

const press = (key: string, mods: { ctrl?: boolean; meta?: boolean; alt?: boolean; shift?: boolean } = {}) =>
  shortcutFor({ key, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, altKey: !!mods.alt, shiftKey: !!mods.shift });

test("each shortcut, with Cmd standing in for Ctrl on a Mac", () => {
  assert.deepEqual(press("Enter", { ctrl: true }), { do: "send" });
  assert.deepEqual(press("Enter", { meta: true }), { do: "send" });
  assert.deepEqual(press("s", { ctrl: true }), { do: "save" });
  assert.deepEqual(press("S", { meta: true }), { do: "save" });
  assert.deepEqual(press("k", { ctrl: true }), { do: "palette" });
  assert.deepEqual(press("n", { alt: true }), { do: "newTab" });
  assert.deepEqual(press("w", { alt: true }), { do: "closeTab" });
  assert.deepEqual(press("3", { alt: true }), { do: "tab", n: 3 });
  assert.deepEqual(press("PageDown", { alt: true }), { do: "nextTab", by: 1 });
  assert.deepEqual(press("PageUp", { alt: true }), { do: "nextTab", by: -1 });
});

test("other keys, and the ones a browser keeps for itself, do nothing here", () => {
  for (const [key, mods] of [
    ["Enter", {}], ["s", {}], ["n", {}], ["t", { ctrl: true }], ["w", { ctrl: true }], ["Tab", { ctrl: true }], ["1", { ctrl: true }],
    ["ArrowLeft", { alt: true }], ["0", { alt: true }], ["n", { alt: true, shift: true }], ["s", { ctrl: true, shift: true }], ["Enter", { ctrl: true, alt: true }],
  ] as const) {
    assert.equal(press(key, mods), null, `${key} ${JSON.stringify(mods)}`);
  }
});
