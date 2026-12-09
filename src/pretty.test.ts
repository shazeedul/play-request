import { test } from "node:test";
import assert from "node:assert/strict";
import { pretty } from "./pretty.ts";

test("pretty keeps exact numbers and leaves non-JSON alone", () => {
  assert.equal(
    pretty('{"id":12345678901234567890,"n":[1.50]}'),
    '{\n  "id": 12345678901234567890,\n  "n": [\n    1.50\n  ]\n}',
  );
  assert.equal(pretty("<html></html>"), "<html></html>");
  assert.equal(pretty(""), "");
});
