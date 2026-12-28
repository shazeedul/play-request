import { test } from "node:test";
import assert from "node:assert/strict";
import { secretsIn } from "./secrets.ts";

test("literal secrets are named; variables and ordinary values are not", () => {
  const request = { url: "http://x?api_key=abc&page=1", headers: "Authorization: Bearer abc\nAccept: */*\n// Cookie: old", auth: { type: "basic", username: "u", password: "pw" } };
  assert.deepEqual(secretsIn(JSON.stringify(request)), ["the auth password", '"Authorization"', '"api_key" in the URL']);
  const fine = { url: "http://x?api_key={{key}}", headers: "Authorization: Bearer {{token}}", auth: { type: "bearer", token: "{{token}}" } };
  assert.deepEqual(secretsIn(JSON.stringify(fine)), []);
  assert.deepEqual(secretsIn(JSON.stringify({ variables: ["password: pw1", "base: http://x"] })), ['"password"']);
  assert.deepEqual(secretsIn(`{"body":"AKIA${"A".repeat(16)}"}`), ["an AWS access key"]);
});
