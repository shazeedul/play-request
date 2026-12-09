import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { parseDataFile, type DataRow } from "./data";
import { authForSend } from "./oauthFlow";
import { ResponseView, type Res } from "./Response";
import { resultsJson, runCollection, summarize, type Step } from "./runner";
import { ScriptResults } from "./Script";
import { runInWorker, scriptSend } from "./scripting";
import { withLocals } from "./vars";

type Props = {
  /** The collection folder. */
  root: string;
  label: string;
  /** The active environment's text, which the run starts with, and its name for display. */
  vars: string;
  envName: string | null;
  /** Saves the environment text a request's scripts changed. */
  commitVars: (vars: string) => void;
  onClose: () => void;
};

// A run can be long; keep what is shown for each request bounded.
const KEEP_BODY = 64 * 1024;

const endMessage = { done: "Finished.", stopped: "Stopped.", failure: "Stopped at the first failure." };

/** The collection runner: choose requests and options, run, and watch the results fill in. */
export function RunnerPanel({ root, label, vars, envName, commitVars, onClose }: Props) {
  const [names, setNames] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [iterations, setIterations] = useState("1");
  const [delay, setDelay] = useState("0");
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [data, setData] = useState<{ file: string; rows: DataRow[] } | null>(null);
  const [dataError, setDataError] = useState("");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [endedBy, setEndedBy] = useState<keyof typeof endMessage | null>(null);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [copyMsg, setCopyMsg] = useState("");
  const [took, setTook] = useState(0);
  const stop = useRef(false);

  useEffect(() => {
    invoke<string[]>("list_requests", { root }).then(
      (list) => {
        setNames(list);
        setSelected(new Set(list));
      },
      (err) => setLoadError(String(err)),
    );
  }, [root]);

  const order = (names ?? []).filter((n) => selected.has(n));
  const rowCount = data?.rows.length ?? 0;
  const iterationCount = rowCount ? Math.min(Math.max(1, Number(iterations) || 1), rowCount) : Math.max(1, Number(iterations) || 1);

  async function start() {
    stop.current = false;
    setSteps([]);
    setOpen(new Set());
    setEndedBy(null);
    setCopyMsg("");
    setRunning(true);
    const t0 = Date.now();
    try {
      const result = await runCollection({
        names: order,
        load: async (name) => JSON.parse(await invoke<string>("load_request", { root, name })),
        vars,
        options: { iterations: Number(iterations) || 1, delayMs: Math.max(0, Number(delay) || 0), stopOnFailure, data: data?.rows ?? [] },
        send: (payload) => invoke<Res>("send", { req: payload }),
        run: (source, ctx) => runInWorker(source, ctx, (req) => scriptSend(req, withLocals(ctx.vars, ctx.local))),
        authFor: authForSend,
        onStep: (step) => setSteps((prev) => [...prev, step.res ? { ...step, res: { ...step.res, body: step.res.body.slice(0, KEEP_BODY) } } : step]),
        onVars: commitVars,
        shouldStop: () => stop.current,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      });
      setEndedBy(result.endedBy);
    } catch (err) {
      setLoadError(String(err));
    } finally {
      setTook(Date.now() - t0);
      setRunning(false);
    }
  }

  const summary = summarize(steps);
  const elapsed = running ? 0 : took;
  const toggle = (i: number) => setOpen((o) => (o.has(i) ? new Set([...o].filter((x) => x !== i)) : new Set([...o, i])));

  return (
    <section className="runner" aria-label="Collection runner">
      <div className="bar">
        <h2>Run {label}</h2>
        <button type="button" onClick={onClose} disabled={running} title={running ? "Stop the run first" : undefined}>
          Back to the editor
        </button>
      </div>

      {loadError && <p className="error">{loadError}</p>}
      {names === null && !loadError && <p className="hint">Loading requests…</p>}

      {names !== null && !running && endedBy === null && (
        <>
          <p className="hint">
            Runs the saved requests, in the order shown, through the same steps as Send: auth, scripts, variables. Unsaved edits in the
            editor are not included. {envName ? `Uses the "${envName}" environment` : "No environment is selected"}; variables set by scripts
            are saved to it as the run goes. Start request names with numbers (01 Login) to control the order.
          </p>
          <div className="bar">
            <strong>Requests</strong>
            <button type="button" onClick={() => setSelected(new Set(names))}>
              All
            </button>
            <button type="button" onClick={() => setSelected(new Set())}>
              None
            </button>
            <span className="hint">
              {order.length} of {names.length} selected
            </span>
          </div>
          {names.length === 0 ? (
            <p className="hint">This collection has no requests yet.</p>
          ) : (
            <ul className="run-list">
              {names.map((n) => (
                <li key={n}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Run ${n}`}
                      checked={selected.has(n)}
                      onChange={(e) => setSelected((s) => new Set(e.target.checked ? [...s, n] : [...s].filter((x) => x !== n)))}
                    />{" "}
                    {n}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <div className="bar options">
            <label>
              Iterations
              <input aria-label="Iterations" type="number" min={1} value={iterations} onChange={(e) => setIterations(e.target.value)} />
            </label>
            <label>
              Delay between requests (ms)
              <input aria-label="Delay between requests (ms)" type="number" min={0} step={100} value={delay} onChange={(e) => setDelay(e.target.value)} />
            </label>
            <label>
              <input aria-label="Stop at the first failure" type="checkbox" checked={stopOnFailure} onChange={(e) => setStopOnFailure(e.target.checked)} /> Stop at the first
              failure
            </label>
          </div>
          <div className="bar">
            <label>
              Data file (CSV or JSON, one row per iteration){" "}
              <input
                aria-label="Data file"
                type="file"
                accept=".csv,.json,text/csv,application/json"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  try {
                    setData({ file: file.name, rows: parseDataFile(file.name, await file.text()) });
                    setDataError("");
                  } catch (err) {
                    setData(null);
                    setDataError(`${file.name}: ${err instanceof Error ? err.message : err}`);
                  }
                }}
              />
            </label>
            {data && (
              <>
                <span role="status">
                  {data.file}: {data.rows.length} row(s), columns {Object.keys(data.rows[0]).join(", ") || "(none)"}
                </span>
                <button type="button" onClick={() => setData(null)}>
                  Remove
                </button>
              </>
            )}
          </div>
          {dataError && <p className="error">{dataError}</p>}
          <div className="bar">
            <button type="button" onClick={start} disabled={order.length === 0}>
              Run {order.length} request(s){iterationCount > 1 ? ` × ${iterationCount} iterations` : ""}
            </button>
          </div>
        </>
      )}

      {(running || endedBy !== null) && (
        <>
          <div className="bar">
            {running ? (
              <>
                <span role="status">Running… {steps.length} request(s) done</span>
                <button type="button" onClick={() => (stop.current = true)}>
                  Stop
                </button>
              </>
            ) : (
              <>
                <strong role="status">{endedBy ? endMessage[endedBy] : ""}</strong>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(JSON.stringify(resultsJson(steps), null, 2));
                      setCopyMsg("Copied");
                    } catch {
                      setCopyMsg("Couldn't copy.");
                    }
                  }}
                >
                  Copy results (JSON)
                </button>
                {copyMsg && <span role="status">{copyMsg}</span>}
                <button
                  type="button"
                  onClick={() => {
                    setEndedBy(null);
                    setSteps([]);
                  }}
                >
                  New run
                </button>
              </>
            )}
          </div>
          <p className="summary" aria-label="Summary">
            {summary.requests} request(s), <span className={summary.failedRequests ? "bad" : "ok"}>{summary.failedRequests} failed</span>;{" "}
            {summary.tests} test(s), <span className={summary.failedTests ? "bad" : "ok"}>{summary.failedTests} failed</span>
            {!running && elapsed ? `; ${(elapsed / 1000).toFixed(1)} s` : ""}
          </p>
          <ol className="steps">
            {steps.map((s, i) => {
              const passed = s.out.tests.filter((t) => t.passed).length;
              return (
                <li key={i} className={s.ok ? "ok" : "bad"}>
                  <button type="button" className="step-head" aria-expanded={open.has(i)} onClick={() => toggle(i)}>
                    <strong>{s.ok ? "PASS" : "FAIL"}</strong>
                    <span className="name">
                      {iterationCount > 1 || rowCount ? `#${s.iteration} ` : ""}
                      {s.name}
                    </span>
                    <span>{s.res ? `${s.res.status} ${s.res.statusText}` : "no response"}</span>
                    <span>{s.ms} ms</span>
                    <span>{s.out.tests.length ? `${passed}/${s.out.tests.length} tests` : ""}</span>
                  </button>
                  {open.has(i) && (
                    <div className="step-body">
                      {s.error && <p className="error">{s.error}</p>}
                      <ScriptResults out={s.out} />
                      {s.res && <ResponseView res={s.res} />}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
