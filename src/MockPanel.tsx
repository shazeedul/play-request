import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { cleanExamples } from "./examples";
import { routeLabel, routesFromExamples, type MockRoute } from "./mock";

type LogEntry = { id: number; time: number; method: string; path: string; status: number; matched: string | null; ms: number };
type LogPage = { entries: LogEntry[]; next: number; running: boolean; port: number };

const MAX_SHOWN = 300;

/** A local mock server that answers from the examples saved in this collection. */
export function MockPanel({ root, label, onClose }: { root: string; label: string; onClose: () => void }) {
  const [routes, setRoutes] = useState<MockRoute[] | null>(null);
  const [requestCount, setRequestCount] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [port, setPort] = useState("3030");
  const [delay, setDelay] = useState("0");
  const [cors, setCors] = useState(false);
  const [running, setRunning] = useState<{ port: number } | null>(null);
  const [startError, setStartError] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [next, setNext] = useState(0);
  const [copyMsg, setCopyMsg] = useState("");
  const [attached, setAttached] = useState(false); // it was already running when this panel opened

  // Read every saved request's examples. Done when the panel opens and again on Reload, never while serving.
  const load = useCallback(async () => {
    setRoutes(null);
    setLoadError("");
    try {
      const names = await invoke<string[]>("list_requests", { root });
      const found: { name: string; examples: ReturnType<typeof cleanExamples> }[] = [];
      for (const name of names) {
        try {
          const file = JSON.parse(await invoke<string>("load_request", { root, name }));
          const examples = cleanExamples(file.examples);
          if (examples.length) found.push({ name, examples });
        } catch {
          // An unreadable file has no examples to offer; the editor and the runner report it.
        }
      }
      setRequestCount(found.length);
      setRoutes(routesFromExamples(found));
    } catch (err) {
      setLoadError(String(err));
      setRoutes([]);
    }
  }, [root]);

  useEffect(() => {
    load();
    // A mock may already be running (the page was reloaded, or it was started from another collection).
    invoke<LogPage>("mock_log", { since: 0 }).then((p) => {
      if (p.running) {
        setAttached(true);
        setRunning({ port: p.port });
        setLog(p.entries.slice(-MAX_SHOWN));
        setNext(p.next);
      }
    });
  }, [load]);

  // While serving, ask for new log lines a few times a second.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const p = await invoke<LogPage>("mock_log", { since: next });
      if (p.entries.length) setLog((l) => [...l, ...p.entries].slice(-MAX_SHOWN));
      setNext(p.next);
      if (!p.running) setRunning(null); // stopped from somewhere else
    }, 400);
    return () => clearInterval(timer);
  }, [running, next]);

  async function start() {
    setStartError("");
    try {
      const bound = await invoke<number>("mock_start", { routes, port: Number(port) || 0, cors, delayMs: Math.max(0, Number(delay) || 0) });
      setLog([]);
      setNext(0);
      setAttached(false);
      setRunning({ port: bound });
    } catch (err) {
      setStartError(String(err));
    }
  }
  async function stop() {
    await invoke("mock_stop");
    setRunning(null);
  }

  const url = running ? `http://127.0.0.1:${running.port}` : "";

  return (
    <section className="mock" aria-label="Mock server">
      <div className="bar">
        <h2>Mock {label}</h2>
        <button type="button" onClick={onClose} disabled={!!running} title={running ? "Stop the mock first" : undefined}>
          Back to the editor
        </button>
      </div>
      <p className="hint">
        Answers requests with the examples saved in this collection ("Save as example" on a response). A request matches an example by method and
        path; <code>:id</code> and <code>{"{{id}}"}</code> in an example's path match anything, and query parameters only count if the example has
        them. Add the header <code>x-mock-response-name</code> or <code>x-mock-response-code</code> to pick one example. Only this computer can
        reach it.
      </p>
      {loadError && <p className="error">{loadError}</p>}

      {running ? (
        <>
          <div className="bar">
            <strong role="status">Serving on</strong>
            <code className="link" aria-label="Mock address">{url}</code>
            <button
              type="button"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url);
                  setCopyMsg("Copied");
                } catch {
                  setCopyMsg("Couldn't copy.");
                }
              }}
            >
              Copy address
            </button>
            {copyMsg && <span role="status">{copyMsg}</span>}
            <button type="button" onClick={stop}>
              Stop
            </button>
          </div>
          <p className="hint">
            {attached
              ? "This server was already running when you opened this panel. It answers with the examples it started with, which may belong to another collection; the list below is this collection's. Stop it and Start again to serve these."
              : "Examples were read when it started. Stop it, then Start again after changing any."}
          </p>
        </>
      ) : (
        <>
          <div className="bar options">
            <label>
              Port
              <input aria-label="Port" type="number" min={0} max={65535} value={port} onChange={(e) => setPort(e.target.value)} />
            </label>
            <label>
              Delay (ms)
              <input aria-label="Delay (ms)" type="number" min={0} step={50} value={delay} onChange={(e) => setDelay(e.target.value)} />
            </label>
            <label>
              <input aria-label="Allow browser apps (CORS)" type="checkbox" checked={cors} onChange={(e) => setCors(e.target.checked)} /> Allow browser apps (CORS)
            </label>
          </div>
          <p className="hint">
            Port 0 picks a free one. Delay slows every reply, to try loading states. Turn CORS on only if a web app in a browser calls the mock: while it
            is on, any website you open could also read the examples.
          </p>
          <div className="bar">
            <button type="button" onClick={start} disabled={!routes || routes.length === 0}>
              Start
            </button>
            <button type="button" onClick={load}>
              Reload examples
            </button>
            {startError && <span className="error">{startError}</span>}
          </div>
        </>
      )}

      <h3>{routes === null ? "Reading examples…" : `${routes.length} example(s) from ${requestCount} request(s)`}</h3>
      {routes !== null && routes.length === 0 && !loadError && (
        <p className="hint">No examples in this collection yet. Send a request, press "Save as example" on the response, and save the request.</p>
      )}
      {routes !== null && routes.length > 0 && (
        <table className="routes">
          <thead>
            <tr>
              <th>Method</th>
              <th>Path</th>
              <th>Answers with</th>
              <th>Example</th>
              <th>From</th>
            </tr>
          </thead>
          <tbody>
            {routes.map((r, i) => (
              <tr key={i}>
                <td>{r.method}</td>
                <td>
                  <code>{routeLabel(r)}</code>
                </td>
                <td>{r.status}</td>
                <td>{r.name}</td>
                <td>{r.from}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {(running || log.length > 0) && (
        <>
          <div className="bar">
            <h3>Requests</h3>
            <button type="button" onClick={() => setLog([])}>
              Clear
            </button>
          </div>
          {log.length === 0 ? (
            <p className="hint">Nothing yet. Send a request to {url || "the address above"}.</p>
          ) : (
            <table className="routes log">
              <tbody>
                {[...log].reverse().map((e) => (
                  <tr key={e.id} className={e.matched === null ? "bad" : ""}>
                    <td>{new Date(e.time).toLocaleTimeString()}</td>
                    <td>{e.method}</td>
                    <td>
                      <code>{e.path}</code>
                    </td>
                    <td>{e.status}</td>
                    <td>{e.matched ?? "no example matches"}</td>
                    <td>{e.ms} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}
