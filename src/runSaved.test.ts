import { test } from "node:test";
import assert from "node:assert/strict";
import { sendWithScripts } from "./pipeline.ts";
import { runSaved, type SavedContext } from "./runSaved.ts";
import { execute } from "./scriptCore.ts";

const res = (body: string) => ({ status: 200, statusText: "OK", headers: [] as [string, string][], body, size: body.length, ms: 0 });
const plain = { method: "GET", url: "http://x", headers: "", bodyType: "none", body: "", auth: { type: "none" } };

test("a script runs a saved request, and both see each other's variables", async () => {
  const files: Record<string, unknown> = {
    Login: { ...plain, url: "http://x/{{who}}", testScript: 'pm.environment.set("token", pm.response.text()); pm.test("in login", () => {});' },
    Loop: { ...plain, preScript: 'await pm.execution.runRequest("Loop")' },
  };
  const sent: string[] = [];
  const context: SavedContext = {
    names: async () => Object.keys(files),
    load: async (n) => files[n],
    loadFolder: async () => "",
    authFor: async (a) => a,
    send: async (p) => (sent.push(`${p.url} ${p.vars.match(/who: (\w+)/)?.[1]}`), res("t0k")),
    run: (source, ctx, saved) => execute(source, ctx, { sendRequest: (req) => saved!(req) }),
  };
  const go = (preScript: string) =>
    sendWithScripts({ name: "Me", request: plain, preScript, testScript: "", vars: "who: old", send: context.send, run: context.run, runSaved: runSaved(context) });

  const r = await go('pm.environment.set("who", "ann"); const res = await pm.execution.runRequest("Login"); pm.environment.set("seen", `${res.code} ${pm.environment.get("token")}`);');
  assert.equal(r.out.error, "");
  assert.equal(sent[0], "http://x/{{who}} ann");
  assert.match(r.vars, /who: ann/);
  assert.match(r.vars, /token: t0k/);
  assert.match(r.vars, /seen: 200 t0k/);
  assert.deepEqual(r.out.tests.map((t) => t.name), ["in login"]);
  assert.match((await go('await pm.execution.runRequest("Nope")')).out.error, /no request named "Nope"/);
  assert.match((await go('await pm.execution.runRequest("Loop")')).out.error, /3 requests deep/);
});
