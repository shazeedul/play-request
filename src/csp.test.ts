import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The WebSocket / SSE panel connects from the page itself, so the desktop app's policy has to allow connections.
// Everything else stays with the app's own files: no script, frame or font from elsewhere.
test("the desktop policy allows connections to servers and loosens nothing else", () => {
  const { csp } = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")).app.security;
  const rules = Object.fromEntries((csp as string).split(";").map((r) => [r.trim().split(" ")[0], r.trim().split(" ").slice(1).join(" ")]));
  assert.deepEqual(rules, {
    "default-src": "'self' ipc: http://ipc.localhost",
    "connect-src": "'self' ipc: http://ipc.localhost ws: wss: http: https:",
    "style-src": "'self' 'unsafe-inline'",
    "img-src": "'self' blob:",
  });
});
