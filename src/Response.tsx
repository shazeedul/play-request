import { useMemo, useState, type ReactNode } from "react";
import { pretty } from "./pretty";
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
};

export const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

type View = "body" | "headers" | "script";

/** A response: its status line, then Body / Headers, and the script results of the send that produced it. */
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
  const prettyBody = useMemo(() => pretty(res.body), [res.body]);
  const tabs: [View, string][] = [
    ["body", "Body"],
    ["headers", `Headers (${res.headers.length})`],
    ...(scriptOut ? ([["script", scriptLabel(scriptOut)]] as [View, string][]) : []),
  ];
  return (
    <>
      <div className="meta">
        <strong className={res.status < 400 ? "ok" : "bad"}>
          {res.status} {res.statusText}
        </strong>
        {showTime && <span>{res.ms} ms</span>}
        <span>{formatSize(res.size)}</span>
        {actions}
      </div>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div className="out">
        {tab === "script" && scriptOut ? (
          <ScriptResults out={scriptOut} />
        ) : tab === "headers" ? (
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
        ) : (
          <pre>{prettyBody}</pre>
        )}
      </div>
    </>
  );
}
