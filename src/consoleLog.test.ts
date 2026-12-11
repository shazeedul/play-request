import { test } from "node:test";
import assert from "node:assert/strict";
import { addLines, loggedSend, MAX_BODY, scriptLines, type ConsoleLine, type HttpLine } from "./consoleLog.ts";

const payload = { method: "POST", url: "{{base}}/users", headers: "X-Id: {{id}}", bodyType: "json", body: '{"n":"{{id}}"}', vars: "base: https://api.test\nid: 7", auth: { type: "bearer", token: "{{id}}-tok" } };

test("a send is logged as it went out, variables filled and auth added, with what came back", async () => {
  const lines: HttpLine[] = [];
  const send = loggedSend(async () => ({ status: 201, statusText: "Created", headers: [["X-Res", "1"]] as [string, string][], body: '{"ok":true}', size: 11, ms: 9 }), "Create user", (l) => lines.push(l), () => 1000);
  const res = await send(payload);
  assert.equal(res.status, 201); // sent exactly as before
  const [l] = lines;
  assert.deepEqual([l.source, l.method, l.url, l.status, l.statusText, l.ms, l.at], ["Create user", "POST", "https://api.test/users", 201, "Created", 9, 1000]);
  assert.deepEqual(l.requestHeaders, [["Authorization", "Bearer 7-tok"], ["Content-Type", "application/json"], ["X-Id", "7"]]);
  assert.equal(l.requestBody, '{"n":"7"}');
  assert.deepEqual([l.responseHeaders, l.responseBody], [[["X-Res", "1"]], '{"ok":true}']);
});

test("a send that fails is logged with why, and still fails", async () => {
  const lines: HttpLine[] = [];
  const send = loggedSend(async () => { throw "Connection refused"; }, "Down", (l) => lines.push(l));
  await assert.rejects(send(payload), /Connection refused/);
  assert.deepEqual([lines[0].status, lines[0].error, lines[0].url], [0, "Connection refused", "https://api.test/users"]);
  // a request that can't even be built still shows what was asked for
  const bad = loggedSend(async () => { throw "Invalid URL"; }, "Bad", (l) => lines.push(l));
  await assert.rejects(bad({ ...payload, url: "http://" }));
  assert.deepEqual([lines[1].url, lines[1].error], ["http://", "Invalid URL"]);
});

test("long bodies are cut for reading, and the console keeps only the newest lines", async () => {
  const lines: HttpLine[] = [];
  await loggedSend(async () => ({ status: 200, statusText: "OK", headers: [], body: "y".repeat(MAX_BODY + 5), size: 0, ms: 1 }), "Big", (l) => lines.push(l))({ ...payload, body: "x".repeat(MAX_BODY + 3), bodyType: "text" });
  assert.match(lines[0].requestBody, /… \(3 more characters\)$/);
  assert.match(lines[0].responseBody, /… \(5 more characters\)$/);
  let list: ConsoleLine[] = [];
  for (let i = 0; i < 5; i++) list = addLines(list, scriptLines([{ level: "log", text: `n${i}` }], "s"), 3);
  assert.deepEqual(list.map((l) => (l.kind === "script" ? l.text : "")), ["n2", "n3", "n4"]);
  assert.ok(new Set(list.map((l) => l.id)).size === 3, "every line has its own id");
});
