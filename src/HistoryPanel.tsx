import { useEffect, useState } from "react";
import { cleanHistory, filterHistory, groupByDay, type HistoryEntry } from "./history";

const KEY = "history";

/** The history of sends, kept with the app (like environments). */
export function useHistory() {
  const [list, setList] = useState<HistoryEntry[]>(() => {
    try {
      return cleanHistory(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
      // Full storage: the history stays for this session; nothing else is affected.
    }
  }, [list]);
  return [list, setList] as const;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** The sidebar's list of past sends: newest first, by day, searchable. Clicking one opens it in a new tab. */
export function HistoryPanel({ entries, onOpen, onClear }: { entries: HistoryEntry[]; onOpen: (e: HistoryEntry) => void; onClear: () => void }) {
  const [query, setQuery] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const groups = groupByDay(filterHistory(entries, query));

  return (
    <details className="history">
      <summary>History{entries.length ? ` (${entries.length})` : ""}</summary>
      {entries.length === 0 ? (
        <p className="hint">Requests you send appear here, newest first. Click one to open it again.</p>
      ) : (
        <>
          <input type="search" aria-label="Search history" placeholder="Search history" value={query} onChange={(e) => setQuery(e.target.value)} />
          {groups.length === 0 && <p className="hint">Nothing in the history matches.</p>}
          {groups.map((g) => (
            <section key={g.day}>
              <h3>{g.day}</h3>
              <ul>
                {g.entries.map((e) => (
                  <li key={e.id}>
                    <button
                      type="button"
                      onClick={() => onOpen(e)}
                      title={`${e.request.method} ${e.request.url}${e.name ? `\n${e.name}` : ""}\n${e.error ? e.error : `${e.status}, ${e.ms} ms`}`}
                    >
                      <span className="h-method">{e.request.method}</span> <span className="h-url">{e.request.url}</span>{" "}
                      <span className={`h-status ${e.status >= 200 && e.status < 400 ? "ok" : "bad"}`}>{e.status || "failed"}</span>{" "}
                      <span className="h-time">{time(e.at)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <p className="hint">
            Kept in this app, not in your collections. A request is kept as you typed it: the values of its {"{{variables}}"} are not.
          </p>
          <button
            type="button"
            onClick={() => {
              if (!confirmClear) return setConfirmClear(true);
              onClear();
              setConfirmClear(false);
            }}
          >
            {confirmClear ? "Click again to clear the history" : "Clear history"}
          </button>
        </>
      )}
    </details>
  );
}
