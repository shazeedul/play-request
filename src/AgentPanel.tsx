import { useState, useSyncExternalStore } from "react";
import type { Agent } from "./agent";

const LABEL = { off: "not running", "needs-code": "needs the code", ready: "connected" };

/**
 * Connects the web app to the local agent: the desktop app's engine running on this computer. With it the web app does
 * everything the desktop app does; without it a browser can't reach servers that don't allow CORS, read files, turn off the
 * certificate check, show a redirect, run a mock server or listen for a sign-in.
 */
export function AgentPanel({ agent }: { agent: Agent }) {
  const state = useSyncExternalStore(agent.subscribe, agent.state);
  const [code, setCode] = useState("");
  const [port, setPort] = useState(String(state.port));
  const [busy, setBusy] = useState(false);

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const wanted = Number(port);
    await agent.connect(code, Number.isInteger(wanted) && wanted > 0 && wanted < 65536 ? wanted : undefined);
    setCode("");
    setBusy(false);
  }

  return (
    <details className="agent">
      <summary>
        Local agent: <span className={state.status === "ready" ? "ok" : undefined}>{LABEL[state.status]}</span>
      </summary>
      <p className="hint">
        The agent runs this app's engine on your computer. With it the web app reaches any server, sends files, can turn off the certificate check,
        shows redirects, runs the mock server, signs in with OAuth and opens folders, the same as the desktop app. Start it with{" "}
        <code>pnpm agent</code>, paste the pairing code it prints, and keep it running.
      </p>
      {state.status === "ready" ? (
        <>
          <p className="hint" role="status">
            {state.message}
          </p>
          <button type="button" onClick={() => agent.disconnect()}>
            Disconnect
          </button>
        </>
      ) : (
        <form className="bar" onSubmit={connect}>
          <input aria-label="Pairing code" type="password" autoComplete="off" placeholder="Pairing code" value={code} onChange={(e) => setCode(e.target.value)} />
          <input aria-label="Agent port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value)} size={5} title="The port the agent listens on" />
          <button type="submit" disabled={busy || !code.trim()}>
            {busy ? "Connecting…" : "Connect"}
          </button>
        </form>
      )}
      {state.status !== "ready" && state.message && (
        <p className="warn" role="status">
          {state.message}
        </p>
      )}
      <button type="button" disabled={busy} onClick={() => agent.refresh()}>
        Check again
      </button>
    </details>
  );
}
