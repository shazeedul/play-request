import { useMemo, useState, type ReactNode, useEffect, useRef } from "react";
import { colour, fileNameFor, findRanges, format, fromBase64, kindOf, previewDoc, type Span } from "./body";
import { cookiesOf } from "./cookies";
import { CookieList } from "./CookieList";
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
  /** A body that isn't text (a picture, a PDF, a download), as base64; `body` is then empty. */
  bodyBase64?: string;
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

/** A body that isn't text: what it is, a picture shown as one, and the way to keep it. */
function BinaryBody({ res }: { res: Res }) {
  const type = (res.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "").split(";")[0].trim() || "unknown type";
  const isImage = /^image\//i.test(type);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!isImage || !res.bodyBase64) return;
    const u = URL.createObjectURL(new Blob([fromBase64(res.bodyBase64) as BlobPart], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [res.bodyBase64, type, isImage]);
  return (
    <div className="binary">
      <p className="hint">
        Not text: {formatSize(res.size)} of {type}. {isImage ? "Shown as a picture below." : "Save it to a file to open it."}
      </p>
      {isImage && url && <img src={url} alt={`The response: ${type}`} />}
    </div>
  );
}

/** Text with each match of the search marked, the current one in its own colour. */
function Found({ text, ranges, current }: { text: string; ranges: [number, number][]; current: number }) {
  const parts: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], i) => {
    if (a > at) parts.push(text.slice(at, a));
    parts.push(<mark key={i} className={i === current ? "found current" : "found"} data-found={i}>{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) parts.push(text.slice(at));
  return <pre>{parts}</pre>;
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
  const [find, setFind] = useState("");
  const [current, setCurrent] = useState(0);
  const [saved, setSaved] = useState<{ text: string; bad?: boolean } | null>(null);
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
  const binary = !!res.bodyBase64;
  // Search works on the text shown: the formatted body, or the raw one.
  const shownText = useMemo(() => (view === "raw" ? res.body : format(res.body, kind)), [view, res.body, kind]);
  const ranges = useMemo(() => findRanges(shownText, find), [shownText, find]);
  const at = ranges.length ? Math.min(current, ranges.length - 1) : 0;
  const outRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    outRef.current?.querySelector("mark.current")?.scrollIntoView({ block: "nearest" });
  }, [at, find, view]);
  async function saveBody() {
    try {
      const where = await host.saveFile(fileNameFor(res.headers), res.bodyBase64 ? fromBase64(res.bodyBase64) : res.body);
      setSaved(where === null ? null : { text: `Saved to ${where}.` });
    } catch (err) {
      setSaved({ text: String(err), bad: true });
    }
  }
  const searchable = !binary && (view === "body" || view === "raw");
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
      {(view === "body" || view === "raw") && (
        <div className="body-tools">
          {searchable && (
            <>
              <input
                type="search"
                aria-label="Find in the body"
                placeholder="Find in the body"
                value={find}
                onChange={(e) => (setFind(e.target.value), setCurrent(0))}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !ranges.length) return;
                  e.preventDefault();
                  setCurrent((at + (e.shiftKey ? ranges.length - 1 : 1)) % ranges.length);
                }}
              />
              {find && <span className="found-count">{ranges.length ? `${at + 1} of ${ranges.length}` : "No match"}</span>}
            </>
          )}
          <button type="button" onClick={saveBody} title="Save the body as a file">
            Save to file
          </button>
          {saved && <span className={saved.bad ? "error" : "hint"} role="status">{saved.text}</span>}
        </div>
      )}
      <div className="out" ref={outRef}>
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
          <>
          <CookieList key={res.headers.join()} />
          {cookies.length === 0 ? (
            <p className="hint">
              {host.platform.web && !host.platform.engine
                ? "A browser doesn't let a web page see the cookies a response sets. Connect the local agent (Local agent, under Settings) or use the desktop app to see them."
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
          )}
          </>
        ) : view === "preview" ? (
          // No scripts, no forms and no network from inside it, and it can't reach this app (see previewDoc).
          <iframe className="preview" title="Preview of the response" sandbox="" srcDoc={preview} />
        ) : binary ? (
          <BinaryBody res={res} />
        ) : find ? (
          <Found text={shownText} ranges={ranges} current={at} />
        ) : view === "raw" ? (
          <pre>{res.body}</pre>
        ) : (
          <pre>{body}</pre>
        )}
      </div>
    </>
  );
}
