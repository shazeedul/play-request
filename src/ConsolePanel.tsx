import type { ConsoleLine, HttpLine } from "./consoleLog";
import { useHidden } from "./VarsEditor";

const clock = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const headerText = (h: [string, string][], hide: boolean) => h.map(([k, v]) => `${k}: ${hide ? "••••••••" : v}`).join("\n");

function Http({ line, hide }: { line: HttpLine; hide: boolean }) {
  return (
    <details>
      <summary>
        <span className="c-time">{clock(line.at)}</span> <span className="h-method">{line.method}</span> <span className="h-url">{line.url}</span>{" "}
        <span className={line.error || line.status >= 400 ? "bad" : "ok"}>{line.error ? "failed" : `${line.status} ${line.statusText}`}</span>{" "}
        {!line.error && <span className="c-time">{line.ms} ms</span>} <span className="c-source">{line.source}</span>
      </summary>
      {line.error && <pre className="error">{line.error}</pre>}
      <h4>Request headers</h4>
      <pre>{headerText(line.requestHeaders, hide) || "(none)"}</pre>
      {line.requestBody && (
        <>
          <h4>Request body</h4>
          <pre>{line.requestBody}</pre>
        </>
      )}
      {!line.error && (
        <>
          <h4>Response headers</h4>
          <pre>{headerText(line.responseHeaders, false) || "(none)"}</pre>
          <h4>Response body</h4>
          <pre>{line.responseBody || "(empty)"}</pre>
        </>
      )}
    </details>
  );
}

/**
 * Everything that went out this session (from Send and from runs), as it was really sent, with what came back, and
 * what scripts printed. In memory only. With Hide values on, request header values are hidden (they carry tokens).
 */
export function ConsolePanel({ lines, onClear }: { lines: ConsoleLine[]; onClear: () => void }) {
  const [hide] = useHidden(); // the same switch as under the variable editors
  return (
    <details className="console">
      <summary>Console{lines.length ? ` (${lines.length})` : ""}</summary>
      {lines.length === 0 ? (
        <p className="hint">Every request sent (from Send and from runs) appears here as it really went out, variables filled in, with its answer; and what scripts print with console.log. Kept until the app closes.</p>
      ) : (
        <>
          <button type="button" onClick={onClear}>
            Clear console
          </button>
          <ol>
            {lines.map((l) => (
              <li key={l.id} className={l.kind === "script" ? `c-log c-${l.level}` : "c-http"}>
                {l.kind === "http" ? (
                  <Http line={l} hide={hide} />
                ) : (
                  <span>
                    <span className="c-time">{clock(l.at)}</span> <span className="c-source">{l.source}</span> {l.level !== "log" && <strong>{l.level}</strong>} {l.text}
                  </span>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </details>
  );
}
