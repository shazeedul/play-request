import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createTauriHost } from "./hostTauri.ts";

// The Tauri host is a thin layer over Rust commands, so the likeliest mistake is a wrong command or argument name that
// only shows up when the app runs. This reads the Rust sources and holds every call to them.
const rustDir = join(import.meta.dirname, "..", "src-tauri", "src");
const rust = readdirSync(rustDir).filter((f) => f.endsWith(".rs")).map((f) => readFileSync(join(rustDir, f), "utf8")).join("\n");
const camel = (s: string) => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** `#[tauri::command] pub fn name(a: T, b_c: U)` -> name -> ["a", "bC"] (Tauri turns camelCase arguments into snake_case parameters). */
const commands = new Map<string, string[]>();
for (const m of rust.matchAll(/#\[tauri::command\]\s*pub (?:async )?fn (\w+)\(([^)]*)\)/g)) {
  const args = m[2].replace(/\w+\s*:\s*tauri::AppHandle,?/g, ""); // Tauri hands that one in itself
  commands.set(m[1], [...args.matchAll(/(\w+)\s*:/g)].map((p) => camel(p[1])).sort());
}
const registered = new Set(
  readFileSync(join(rustDir, "lib.rs"), "utf8")
    .match(/generate_handler!\[([\s\S]*?)\]/)![1]
    .split(",")
    .map((s) => s.trim().split("::").pop()!)
    .filter(Boolean),
);

function recordingHost(answers: Record<string, unknown> = {}) {
  const calls: { command: string; keys: string[] }[] = [];
  const host = createTauriHost({
    invoke: async (command, args) => {
      calls.push({ command, keys: Object.keys(args ?? {}).sort() });
      return answers[command] as never;
    },
    pickFolder: async () => "C:\\picked",
    pickFile: async () => "C:\\picked\\a.png",
    pickSavePath: async (name) => `C:\\out\\${name}`,
    openUrl: async () => {},
  });
  return { host, calls };
}

test("every host call names a registered Rust command with exactly its parameters, and every command has a call", async () => {
  assert.ok(commands.size >= 12 && registered.size >= 12, `found ${commands.size} commands and ${registered.size} registered`);
  const { host, calls } = recordingHost();
  const req = { method: "GET", url: "x", headers: "", bodyType: "none", body: "", vars: "" };
  await host.send(req);
  const stop = new AbortController();
  const cancelled = host.send(req, stop.signal);
  stop.abort(); // cancel_send goes out while the send is in flight
  await cancelled;
  await host.prepareRequest(req);
  await host.listRequests("r");
  await host.loadRequest("r", "n");
  await host.saveRequest({ root: "r", old: null, name: "n", content: "{}" });
  await host.deleteRequest("r", "n");
  await host.loadFolder("r", "f");
  await host.saveFolder({ root: "r", folder: "f", content: "{}" });
  await host.oauthListen(1);
  await host.oauthWait("/cb", "s", 5);
  await host.oauthCancel();
  await host.secretKey();
  await host.sessionToken();
  await host.saveSessionToken("t");
  await host.saveSessionToken(null);
  await host.gitStatus("r");
  await host.gitCommit("r", "m");
  await host.mockStart({ routes: [], port: 0, cors: false, delayMs: 0 });
  await host.mockStop();
  await host.mockLog(0);
  await host.agentStatus();
  await host.agentStart(47831);
  await host.agentStop();
  assert.equal(await host.saveFile("c.json", "{}"), "C:\\out\\c.json"); // the save dialog, then write_text_file
  assert.equal(await host.saveFile("pic.png", new Uint8Array([1, 2])), "C:\\out\\pic.png"); // the save dialog, then write_bytes_file

  for (const { command, keys } of calls) {
    assert.ok(registered.has(command), `${command} is not in generate_handler!`);
    assert.deepEqual(keys, commands.get(command), `${command}: arguments`);
  }
  assert.deepEqual([...new Set(calls.map((c) => c.command))].sort(), [...registered].sort(), "every registered command is used by the host");
});

test("a send you can cancel carries an id, and cancelling names that same id", async () => {
  const sent: { command: string; args: Record<string, any> }[] = [];
  const host = createTauriHost({
    invoke: async (command, args) => (sent.push({ command, args: args ?? {} }), undefined as never),
    pickFolder: async () => null,
    pickFile: async () => null,
    pickSavePath: async () => null,
    openUrl: async () => {},
  });
  const req = { method: "GET", url: "x", headers: "", bodyType: "none", body: "", vars: "", settings: { timeoutSecs: 5 } };

  await host.send(req); // no signal: sent as it is, nothing to cancel
  assert.deepEqual(sent.pop(), { command: "send", args: { req } });

  const stop = new AbortController();
  const pending = host.send(req, stop.signal);
  stop.abort();
  await pending;
  const [send, cancel] = sent;
  assert.equal(send.command, "send");
  assert.equal(typeof send.args.req.id, "string");
  assert.deepEqual({ ...send.args.req, id: undefined }, { ...req, id: undefined }, "the rest of the request is untouched");
  assert.deepEqual(cancel, { command: "cancel_send", args: { id: send.args.req.id } });

  // Aborting after the answer is in does nothing more, and an already aborted signal sends nothing.
  const late = new AbortController();
  await host.send(req, late.signal);
  const before = sent.length;
  late.abort();
  assert.equal(sent.length, before);
  const done = new AbortController();
  done.abort();
  assert.equal(await host.send(req, done.signal).catch((e: unknown) => e), "Request cancelled.");
  assert.equal(sent.length, before);
});

test("the session token is read and saved by its two commands, and null removes it", async () => {
  const sent: { command: string; args: unknown }[] = [];
  const host = createTauriHost({
    invoke: async (command, args) => (sent.push({ command, args }), (command === "session_token" ? "tok" : null) as never),
    pickFolder: async () => null,
    pickFile: async () => null,
    pickSavePath: async () => null,
    openUrl: async () => {},
  });
  assert.equal(await host.sessionToken(), "tok");
  await host.saveSessionToken("tok");
  await host.saveSessionToken(null);
  assert.deepEqual(sent, [
    { command: "session_token", args: undefined },
    { command: "save_session_token", args: { token: "tok" } },
    { command: "save_session_token", args: { token: null } },
  ]);
});

test("answers pass straight through, and the folder picker and link opener are the injected ones", async () => {
  const { host } = recordingHost({ list_requests: ["a", "b/c"], mock_start: 4321 });
  assert.deepEqual(await host.listRequests("r"), ["a", "b/c"]);
  assert.equal(await host.mockStart({ routes: [], port: 0, cors: true, delayMs: 5 }), 4321);
  assert.equal(await host.pickFolder("Open"), "C:\\picked");
  assert.equal(await host.pickFile("Choose a file"), "C:\\picked\\a.png");

  const opened: string[] = [];
  const cancelled = createTauriHost({ invoke: async () => undefined as never, pickFolder: async () => null, pickFile: async () => null, pickSavePath: async () => null, openUrl: async (u) => void opened.push(u) });
  assert.equal(await cancelled.pickFolder("Open"), null); // the user cancelled
  await cancelled.openUrl("https://example.com/auth");
  assert.deepEqual(opened, ["https://example.com/auth"]);
});

test("a failing command rejects with its message, so screens can show it", async () => {
  const failing = createTauriHost({ invoke: async () => Promise.reject("The file is locked.") as never, pickFolder: async () => null, pickFile: async () => null, pickSavePath: async () => null, openUrl: async () => {} });
  await assert.rejects(failing.saveRequest({ root: "r", old: null, name: "n", content: "{}" }), (e) => e === "The file is locked.");
});
