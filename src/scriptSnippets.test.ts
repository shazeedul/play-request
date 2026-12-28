import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, type ScriptContext } from "./scriptCore.ts";
import { addSnippet, SNIPPETS } from "./scriptSnippets.ts";

// Run each snippet for real, so none offers a call this app doesn't have.
test("every snippet runs in the script sandbox", async () => {
  const response = { status: 200, statusText: "OK", headers: [["content-type", "application/json"]] as [string, string][], body: '{"name":"value","token":"t"}', size: 1, ms: 1 };
  for (const kind of ["prerequest", "test"] as const) {
    for (const s of SNIPPETS[kind]) {
      const ctx: ScriptContext = { kind, requestName: "r", request: { method: "POST", url: "http://x", headers: "", bodyType: "text", body: "b" }, vars: "secret: k", local: {}, response: kind === "test" ? response : undefined, data: {} };
      const r = await execute(s.code, ctx, { sendRequest: async () => response });
      assert.equal(r.error, "", `${kind}: ${s.label}`);
    }
  }
  assert.equal(addSnippet("a();\n\n", "b();"), "a();\nb();\n");
});
