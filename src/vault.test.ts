import { test } from "node:test";
import assert from "node:assert/strict";
import { hasSecrets, isLocked, openVars, sealVars, valuesKey } from "./vault.ts";

const key = await valuesKey(Buffer.alloc(32, 7).toString("base64"));

test("only secret-looking names are sealed, and opening gives the text back", async () => {
  const long = "x".repeat(5000);
  const text = `baseUrl: http://a.test\n// token: comment\n  apiToken:  ${long}\npassword:\nclient_secret: a: b {{c}}\nplain`;
  const sealed = await sealVars(text, key);
  assert.match(sealed, /^baseUrl: http:\/\/a\.test\n\/\/ token: comment\n  apiToken:  enc:v1:[A-Za-z0-9+/=]+\npassword:\nclient_secret: enc:v1:[A-Za-z0-9+/=]+\nplain$/);
  assert.ok(!sealed.includes("xxxx"));
  assert.equal(await openVars(sealed, key), text);
  assert.equal(await sealVars(sealed, key), sealed); // never sealed twice
  assert.ok(isLocked(sealed));
  assert.ok(!isLocked(text));
});

test("a value another key sealed stays as it is", async () => {
  const sealed = await sealVars("token: abc", key);
  const other = await valuesKey(Buffer.alloc(32, 8).toString("base64"));
  assert.equal(await openVars(sealed, other), sealed);
});

test("the key is only asked for when there is something to seal or open", () => {
  assert.ok(!hasSecrets("baseUrl: x\n// token: y\npassword:\nplain"));
  assert.ok(hasSecrets("a: b\n  apiToken: y"));
  assert.ok(hasSecrets("renamed: enc:v1:abc="));
});
