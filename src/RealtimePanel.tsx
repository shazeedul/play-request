import { useEffect, useRef, useState } from "react";
import { host } from "./host";
import { sseParser } from "./sse";
import { parseVars, resolveVars } from "./vars";

type Line = { at: string; kind: "sent" | "got" | "info" | "bad"; text: string };

/** WebSocket (`ws://`, `wss://`) and Server-Sent Events (`http://`, `https://`), with the active environment's variables. */
export function RealtimePanel({ vars, onClose }: { vars: string; onClose: () => void }) {
  const [url, setUrl] = useState("");
  const [headers, setHeaders] = useState("");
  const [message, setMessage] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [open, setOpen] = useState<"ws" | "sse" | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const stream = useRef<AbortController | null>(null);
  const log = (kind: Line["kind"], text: string) => setLines((l) => [...l.slice(-499), { at: new Date().toLocaleTimeString(), kind, text }]);

  function disconnect() {
    socket.current?.close();
    stream.current?.abort();
    socket.current = stream.current = null;
    setOpen(null);
  }
  useEffect(() => () => (socket.current?.close(), stream.current?.abort()), []);

  async function connect() {
    const target = resolveVars(url, vars).trim();
    if (/^wss?:\/\//i.test(target)) {
      let ws: WebSocket;
      try {
        ws = new WebSocket(target);
      } catch (err) {
        return log("bad", String(err));
      }
      socket.current = ws;
      setOpen("ws");
      ws.onopen = () => log("info", `Connected to ${target}`);
      ws.onmessage = (e) => log("got", typeof e.data === "string" ? e.data : `(binary, ${(e.data as Blob).size} bytes)`);
      ws.onerror = () => log("bad", "The connection failed.");
      ws.onclose = (e) => {
        log("info", `Closed (${e.code}${e.reason ? ` ${e.reason}` : ""})`);
        if (socket.current === ws) setOpen(null);
      };
      return;
    }
    if (!/^https?:\/\//i.test(target)) return log("bad", "Start the URL with ws://, wss://, http:// or https://.");
    const abort = new AbortController();
    stream.current = abort;
    setOpen("sse");
    try {
      const sent = Object.fromEntries(parseVars(headers).map(([k, v]) => [resolveVars(k, vars), resolveVars(v, vars)]));
      const res = await fetch(target, { headers: { Accept: "text/event-stream", ...sent }, signal: abort.signal });
      log(res.ok ? "info" : "bad", `${res.status} ${res.statusText}`);
      if (res.ok && res.body) {
        const feed = sseParser((e) => log("got", e.event === "message" ? e.data : `${e.event}: ${e.data}`));
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        for (let part = await reader.read(); !part.done; part = await reader.read()) feed(part.value);
        log("info", "The server ended the stream.");
      }
    } catch (err) {
      if (!abort.signal.aborted) log("bad", `The stream failed: ${err instanceof Error ? err.message : err}. The server has to allow this app (CORS).`);
    }
    if (stream.current === abort) setOpen(null);
  }

  return (
    <section className="runner" aria-label="WebSocket and SSE">
      <div className="bar">
        <h2>WebSocket / SSE</h2>
        <button type="button" onClick={() => (disconnect(), onClose())}>
          Back to the editor
        </button>
      </div>
      {!host.platform.web && <p className="error">Not available in the desktop app yet: its security policy blocks these connections. The web app can use them.</p>}
      <div className="bar">
        <input aria-label="Stream URL" className="url" placeholder="wss://… or https://… (events)" spellCheck={false} value={url} onChange={(e) => setUrl(e.target.value)} />
        {open ? (
          <button type="button" onClick={disconnect}>
            Disconnect
          </button>
        ) : (
          <button type="button" onClick={connect} disabled={!url.trim() || !host.platform.web}>
            Connect
          </button>
        )}
      </div>
      <textarea className="script" aria-label="Headers for events" placeholder="Headers for an event stream, name: value (a browser's WebSocket can't send headers)" spellCheck={false} value={headers} onChange={(e) => setHeaders(e.target.value)} />
      {open === "ws" && (
        <form
          className="bar"
          onSubmit={(e) => {
            e.preventDefault();
            if (socket.current?.readyState !== WebSocket.OPEN) return;
            const text = resolveVars(message, vars);
            socket.current.send(text);
            log("sent", text);
          }}
        >
          <input aria-label="Message" className="url" placeholder="Message" value={message} onChange={(e) => setMessage(e.target.value)} />
          <button type="submit">Send</button>
        </form>
      )}
      <div className="bar">
        <strong>Messages</strong>
        <button type="button" onClick={() => setLines([])}>
          Clear
        </button>
      </div>
      <ol className="steps" aria-live="polite">
        {lines.map((l, i) => (
          <li key={i} className={l.kind === "bad" ? "bad" : ""}>
            <span className="hint">
              {l.at} {l.kind === "sent" ? "sent" : l.kind === "got" ? "received" : ""}
            </span>{" "}
            <code>{l.text}</code>
          </li>
        ))}
      </ol>
    </section>
  );
}
