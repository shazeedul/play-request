import { useEffect, useState } from "react";
import { host } from "./host";
import { summarize } from "./runner";
import { ticks } from "./ticks";
import type { RunState } from "./useRun";

const endText = { done: "", stopped: "Stopped.", failure: "Stopped at the first failure." };

/**
 * The run bar: run the collection you are working in with one click and watch it go, one tick per request. Options,
 * data files and each request's result are in the runner panel ("Options" / "Details").
 */
export function RunBar({
  root,
  label,
  version,
  run,
  onRun,
  onStop,
  onPanel,
}: {
  root: string;
  label: string;
  /** Bump to read the request names again after a save or delete. */
  version: number;
  run: RunState | null;
  onRun: () => void;
  onStop: () => void;
  onPanel: () => void;
}) {
  const [listed, setListed] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    host.listRequests(root).then(
      (names) => live && setListed(names),
      () => live && setListed([]),
    );
    return () => {
      live = false;
    };
  }, [root, version]);

  const mine = run && run.root === root ? run : null;
  const names = mine?.names ?? listed;
  const steps = mine?.steps ?? [];
  const states = ticks(names, steps, mine?.running ?? false);
  const sum = summarize(steps);

  return (
    <section className="run-bar" aria-label="Run the collection">
      {mine?.running ? (
        <button type="button" onClick={onStop}>
          Stop
        </button>
      ) : (
        <button type="button" className="run" onClick={onRun} disabled={names.length === 0} title={names.length === 0 ? "This collection has no requests yet" : undefined}>
          Run {label}
        </button>
      )}
      <div className="run-progress">
        <p className="run-stats" role="status">
          {mine?.error ? (
            <span className="bad">{mine.error}</span>
          ) : !mine ? (
            `${names.length} request(s)`
          ) : mine.running ? (
            `${sum.requests} done`
          ) : (
            <>
              {sum.requests} ran, <span className={sum.requests > sum.failedRequests ? "ok" : "bad"}>{sum.requests - sum.failedRequests} passed</span>
              {sum.failedRequests > 0 && (
                <>
                  , <span className="bad">{sum.failedRequests} failed</span>
                </>
              )}
              {sum.tests > 0 && `; ${sum.tests} test(s)${sum.failedTests ? `, ${sum.failedTests} failed` : ""}`}; {(mine.took / 1000).toFixed(1)} s{" "}
              {mine.endedBy ? endText[mine.endedBy] : ""}
            </>
          )}
        </p>
        <ol className="ticks">
          {names.map((n, i) => (
            <li key={n} data-state={states[i]} title={`${n}: ${{ ok: "passed", bad: "failed", next: "next", todo: "not run" }[states[i]]}`}>
              <span className="tick" />
              <span className="tick-name">{n.split("/").pop()}</span>
            </li>
          ))}
        </ol>
      </div>
      <button type="button" onClick={onPanel}>
        {mine ? "Details" : "Options"}
      </button>
    </section>
  );
}
