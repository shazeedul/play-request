import { useEffect, useRef, useState } from "react";
import { host } from "./host";
import { parseDataFile, type DataRow } from "./data";
import { ResponseView } from "./Response";
import { errorsOf, iterationTotal, keepSelection, resultsJson, summarize, type RunOptions } from "./runner";
import { htmlReport } from "./htmlReport";
import { fileSafe } from "./postman";
import { ScriptResults } from "./Script";
import type { RunState } from "./useRun";

type Props = {
  /** The collection folder. */
  root: string;
  /** On screen. The list of requests is read again each time it comes back. */
  visible: boolean;
  label: string;
  /** The active environment's name, for display (the run itself starts with its variables, see `onStart`). */
  envName: string | null;
  /** The app's run. It is shown here when it is a run of this collection. */
  run: RunState | null;
  onStart: (names: string[], options: RunOptions) => void;
  onStop: () => void;
  /** Forget the run, back to choosing requests. */
  onNew: () => void;
  onClose: () => void;
};

export const endMessage = { done: "Finished.", stopped: "Stopped.", failure: "Stopped at the first failure." };

/** The collection runner: choose requests and options, run, and watch the results fill in. */
export function RunnerPanel({ root, visible, label, envName, run, onStart, onStop, onNew, onClose }: Props) {
  const [names, setNames] = useState<string[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [iterations, setIterations] = useState<string | null>(null); // null until typed: it follows the data file
  const [delay, setDelay] = useState("0");
  const [stopOnFailure, setStopOnFailure] = useState(false);
  const [data, setData] = useState<{ file: string; rows: DataRow[] } | null>(null);
  const [dataError, setDataError] = useState("");
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [copyMsg, setCopyMsg] = useState("");
  const mine = run && run.root === root ? run : null;
  const running = mine?.running ?? false;
  const steps = mine?.steps ?? [];
  const endedBy = mine?.endedBy ?? null;

  const known = useRef<string[] | null>(null);
  useEffect(() => {
    if (!visible) return;
    host.listRequests(root).then(
      (list) => {
        const before = known.current;
        known.current = list;
        setNames(list);
        setSelected((s) => keepSelection(before, s, list));
        setLoadError("");
      },
      (err) => setLoadError(String(err)),
    );
  }, [root, visible]);

  const order = (names ?? []).filter((n) => selected.has(n));
  const rowCount = data?.rows.length ?? 0;
  const wanted = Number(iterations) || undefined; // an emptied box counts as not set
  const iterationCount = iterationTotal(wanted, rowCount);

  function start() {
    setOpen(new Set());
    setCopyMsg("");
    onStart(order, { iterations: wanted, delayMs: Math.max(0, Number(delay) || 0), stopOnFailure, data: data?.rows ?? [] });
  }

  const summary = summarize(steps);
  const errors = errorsOf(steps);
  const elapsed = running ? 0 : mine?.took ?? 0;
  // What the results show comes from the run itself: the options above may have been changed since.
  const shownIterations = mine?.iterations ?? 1;
  const shownRows = mine?.rows ?? 0;
  const toggle = (i: number) => setOpen((o) => (o.has(i) ? new Set([...o].filter((x) => x !== i)) : new Set([...o, i])));

  return (
    <section className="runner" aria-label="Collection runner">
      <div className="bar">
        <h2>Run {label}</h2>
        <button type="button" onClick={onClose} disabled={running} title={running ? "Stop the run first" : undefined}>
          Back to the editor
        </button>
      </div>

      {(loadError || mine?.error) && <p className="error">{loadError || mine?.error}</p>}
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
              <input aria-label="Iterations" type="number" min={1} value={iterations ?? iterationCount} onChange={(e) => setIterations(e.target.value)} />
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
                <button type="button" onClick={onStop}>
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
                  onClick={async () => {
                    try {
                      const where = await host.saveFile(`${fileSafe(label)}-results.html`, htmlReport(steps, { collection: label, endedBy: endedBy ?? "done", ms: elapsed }));
                      if (where !== null) setCopyMsg(`Saved to ${where}`);
                    } catch (err) {
                      setCopyMsg(String(err));
                    }
                  }}
                >
                  Save HTML report
                </button>
                <button type="button" onClick={onNew}>
                  New run
                </button>
              </>
            )}
          </div>
          <p className="summary" aria-label="Summary">
            {summary.requests} request(s), <span className={summary.failedRequests ? "bad" : "ok"}>{summary.failedRequests} failed</span>;{" "}
            {summary.tests} test(s), <span className={summary.failedTests ? "bad" : "ok"}>{summary.failedTests} failed</span>
            {errors.length ? <>; <span className="bad">{errors.length} error(s)</span></> : null}
            {!running && elapsed ? `; ${(elapsed / 1000).toFixed(1)} s` : ""}
          </p>
          {errors.length > 0 && (
            <ul className="run-errors" aria-label="Errors">
              {errors.map((e, i) => (
                <li key={i} className="error">
                  {shownIterations > 1 || shownRows ? `#${e.iteration} ` : ""}
                  {e.name}: {e.error}
                </li>
              ))}
            </ul>
          )}
          <ol className="steps">
            {steps.map((s, i) => {
              const passed = s.out.tests.filter((t) => t.passed).length;
              return (
                <li key={i} className={s.ok ? "ok" : "bad"}>
                  <button type="button" className="step-head" aria-expanded={open.has(i)} onClick={() => toggle(i)}>
                    <strong>{s.ok ? "PASS" : "FAIL"}</strong>
                    <span className="name">
                      {shownIterations > 1 || shownRows ? `#${s.iteration} ` : ""}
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
