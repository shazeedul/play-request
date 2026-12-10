import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanSettings, DEFAULT_SETTINGS } from "./settings.ts";

test("a file without settings (saved before they existed) gets the defaults", () => {
  assert.deepEqual(cleanSettings(undefined), DEFAULT_SETTINGS);
  assert.deepEqual(cleanSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(cleanSettings({}), { timeoutSecs: 30, followRedirects: true, verifySsl: true });
  assert.deepEqual(cleanSettings("fast"), DEFAULT_SETTINGS);
});

test("valid values are kept, including 0 (no timeout) and the switches off", () => {
  assert.deepEqual(cleanSettings({ timeoutSecs: 0, followRedirects: false, verifySsl: false }), { timeoutSecs: 0, followRedirects: false, verifySsl: false });
  assert.deepEqual(cleanSettings({ timeoutSecs: 120 }), { timeoutSecs: 120, followRedirects: true, verifySsl: true });
});

test("odd values fall back one by one; seconds are whole", () => {
  assert.deepEqual(cleanSettings({ timeoutSecs: -5, followRedirects: "no", verifySsl: 0 }), DEFAULT_SETTINGS);
  assert.deepEqual(cleanSettings({ timeoutSecs: "10", followRedirects: false }), { timeoutSecs: 30, followRedirects: false, verifySsl: true });
  assert.equal(cleanSettings({ timeoutSecs: NaN }).timeoutSecs, 30);
  assert.equal(cleanSettings({ timeoutSecs: Infinity }).timeoutSecs, 30);
  assert.equal(cleanSettings({ timeoutSecs: 2.9 }).timeoutSecs, 2);
});
