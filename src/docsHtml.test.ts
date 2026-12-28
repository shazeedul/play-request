import { test } from "node:test";
import assert from "node:assert/strict";
import { docsHtml } from "./docsHtml.ts";

test("the docs page shows requests and hides secrets", () => {
  const { text, notes } = docsHtml(
    "Shop <1>",
    [
      {
        path: "Users/Get",
        text: JSON.stringify({
          method: "GET",
          url: "https://u:pw1@x.test/u?api_key=k123&page=2",
          headers: "Authorization: Bearer abc123\nX-Api-Key: {{key}}\n// Cookie: old=1",
          auth: { type: "bearer", token: "tok999" },
          bodyType: "none",
          examples: [{ name: "ok", response: { status: 200, statusText: "OK", headers: [["set-cookie", "sid=s3cr"]], body: "<b>" } }],
        }),
      },
      { path: "Bad", text: "{" },
    ],
    [{ path: "", text: '{"variables":["key: v4lue","base: http://x"]}' }],
  );
  for (const secret of ["pw1", "k123", "abc123", "tok999", "old=1", "s3cr", "v4lue", "<b>", "<script"]) assert.ok(!text.includes(secret), secret);
  for (const shown of ["Shop &lt;1&gt;", "page=2", "X-Api-Key: {{key}}", "<code>base</code>", "&lt;b&gt;", "Auth: bearer"]) assert.ok(text.includes(shown), shown);
  assert.match(notes[1], /Bad/);
});
