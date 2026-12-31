import { useEffect, useState } from "react";
import { DEFAULT_PORT } from "./agent";
import { host, type AgentLink } from "./host";

const KEY = "agentOn";

/**
 * The desktop app's side of the local agent: a switch that lets the web app (in a browser on this computer) use this app's
 * engine, with the pairing code to paste there. Off unless you turn it on; once on, it comes back on when the app starts.
 */
export function DesktopAgentPanel() {
  const [link, setLink] = useState<AgentLink>({ running: false, port: 0, code: "" });
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  async function turnOn() {
    setError("");
    try {
      setLink(await host.agentStart(DEFAULT_PORT));
      localStorage.setItem(KEY, "on");
    } catch (err) {
      setError(String(err));
    }
  }

  useEffect(() => {
    void (async () => {
      const now = await host.agentStatus();
      setLink(now);
      if (!now.running && localStorage.getItem(KEY) === "on") await turnOn();
    })();
  }, []);

  async function turnOff() {
    await host.agentStop();
    localStorage.removeItem(KEY);
    setLink(await host.agentStatus());
  }

  return (
    <details className="agent">
      <summary>
        Web app link: <span className={link.running ? "ok" : undefined}>{link.running ? "on" : "off"}</span>
      </summary>
      <p className="hint">
        Lets the web app, opened in a browser on this computer, use this app's engine: any server, files, folders, the mock server and sign-in. Nothing
        else on the network can reach it, and the web app needs the pairing code below.
      </p>
      {link.running ? (
        <>
          <p className="hint" role="status">
            On, listening on this computer at port {link.port}. In the web app open Settings, then Local agent, and paste this code:
          </p>
          <p>
            <code className="link" aria-label="Pairing code">
              {link.code}
            </code>
          </p>
          <button
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link.code);
                setCopied(true);
              } catch {
                setCopied(false);
              }
            }}
          >
            {copied ? "Copied" : "Copy the code"}
          </button>{" "}
          <button type="button" onClick={turnOff}>
            Turn off
          </button>
        </>
      ) : (
        <button type="button" onClick={turnOn}>
          Turn on
        </button>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
