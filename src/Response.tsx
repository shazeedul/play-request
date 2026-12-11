import { useMemo, useState, type ReactNode } from "react";
import { colour, format, kindOf, previewDoc, type Span } from "./body";
import { cookiesOf } from "./cookies";
import { host } from "./host";
import { ScriptResults, scriptLabel } from "./Script";
import type { ScriptOutput } from "./pipeline";
import { Tabs } from "./Tabs";

// Mirrors `Res` in src-tauri/src/http.rs.
export type Res = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  size: number;
  ms: number;
  /** Where the time went, in ms: building the request, waiting for the answer (connecting and the server), reading the body. */
  timing?: { prepare: number; wait: number; download: number };
};

export const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

type View = "body" | "raw" | "preview" | "cookies" | "headers" | "script";

const spansToNodes = (spans: Span[]) => spans.map((s, i) => (s.cls ? <span key={i} className={s.cls}>{s.text}</span> : s.text));

const PARTS: ["prepare" | "wait" | "download", string, string][] = [
  ["prepare", "Prepare", "building the request: variables, auth, reading files"],
  ["wait", "Wait", "until the answer starts: finding the server, connecting (and TLS), and the server's own time"],
  ["download", "Download", "reading the body"],
];

/** The time taken, and, opened, where it went. */
function TimeTaken({ res }: { res: Res }) {
  const t = res.timing;
  if (!t) return <span>{res.ms} ms</span>;
  const total = Math.max(t.prepare + t.wait + t.download, 0.1);
  return (
    <details className="timing">
      <summary title="Where the time went">{res.ms} ms</summary>
      <div className="timing-box">
        <table>
          <tbody>
            {PARTS.map(([key, label, what]) => (
              <tr key={key} title={what}>
                <th scope="row">{label}</th>
                <td className="bar">
                  <span style={{ width: `${(t[key] / total) * 100}%` }} />
                </td>
                <td>{t[key].toFixed(1)} ms</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">Wait runs until the answer starts: it holds finding the server, connecting (with TLS) and the server's own time, which can't be told apart here.</p>
      </div>
    </details>
  );
}

/**
 * A response: its status line, then Body (formatted and coloured) / Raw (exactly what came) / Preview (a web page, shown
 * safely) / Cookies / Headers, and the script results of the send that produced it.
 */
export function ResponseView({
  res, scriptOut, showTime = true, actions,
}: {
  res: Res;
  scriptOut?: ScriptOutput | null;
  /** False for a saved example, which has no timing. */
  showTime?: boolean;
  /** Extra controls at the end of the status line. */
  actions?: ReactNode;
}) {
  const [tab, setTab] = useState<View>("body");
  const kind = useMemo(() => kindOf(res.headers, res.body), [res.headers, res.body]);
  const body = useMemo(() => spansToNodes(colour(format(res.body, kind), kind)), [res.body, kind]);
  const preview = useMemo(() => (kind === "html" ? previewDoc(res.body) : ""), [res.body, kind]);
  const cookies = useMemo(() => cookiesOf(res.headers), [res.headers]);
  const tabs: [View, string][] = [
    ["body", "Body"],
    ["raw", "Raw"],
    ...(kind === "html" ? ([["preview", "Preview"]] as [View, string][]) : []),
    ["cookies", `Cookies (${cookies.length})`],
    ["headers", `Headers (${res.headers.length})`],
    ...(scriptOut ? ([["script", scriptLabel(scriptOut)]] as [View, string][]) : []),
  ];
  const view = tabs.some(([id]) => id === tab) ? tab : "body"; // the next response may not have the tab this one had
  return (
    <>
      <div className="meta">
        <strong className={res.status < 400 ? "ok" : "bad"}>
          {res.status} {res.statusText}
        </strong>
        {showTime && <TimeTaken res={res} />}
        <span>{formatSize(res.size)}</span>
        {actions}
      </div>
      <Tabs tabs={tabs} value={view} onChange={setTab} />
      <div className="out">
        {view === "script" && scriptOut ? (
          <ScriptResults out={scriptOut} />
        ) : view === "headers" ? (
          <table>
            <tbody>
              {res.headers.map(([k, v], i) => (
                <tr key={i}>
                  <th scope="row">{k}</th>
                  <td>{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : view === "cookies" ? (
          cookies.length === 0 ? (
            <p className="hint">
              {host.platform.web && !host.platform.engine
                ? "A browser doesn't let a web page see the cookies a response sets. Connect the local agent (Local agent, in the sidebar) or use the desktop app to see them."
                : "This response set no cookies."}
            </p>
          ) : (
            <table className="cookies">
              <thead>
                <tr>
                  {["Name", "Value", "Domain", "Path", "Expires", "Flags"].map((h) => (
                    <th key={h} scope="col">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {cookies.map((c, i) => (
                  <tr key={i}>
                    <td>{c.name}</td>
                    <td>{c.value}</td>
                    <td>{c.domain}</td>
                    <td>{c.path}</td>
                    <td>{c.expires}</td>
                    <td>{c.flags.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : view === "preview" ? (
          // No scripts, no forms and no network from inside it, and it can't reach this app (see previewDoc).
          <iframe className="preview" title="Preview of the response" sandbox="" srcDoc={preview} />
        ) : view === "raw" ? (
          <pre>{res.body}</pre>
        ) : (
          <pre>{body}</pre>
        )}
      </div>
    </>
  );
}
