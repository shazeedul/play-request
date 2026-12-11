import { prepareRequest, type Payload } from "./request.ts";

// The console: every request that goes out (from Send, from a collection run, from pm.sendRequest's caller) with what
// was really sent, variables filled in, and what came back, plus what scripts printed. It lives for the session only,
// in memory: it holds real header values and bodies, so it is never written anywhere.

export type HttpLine = {
  kind: "http";
  id: number;
  at: number;
  /** Where it came from: the request's name, or "Run: name". */
  source: string;
  method: string;
  url: string;
  requestHeaders: [string, string][];
  requestBody: string;
  status: number;
  statusText: string;
  ms: number;
  responseHeaders: [string, string][];
  responseBody: string;
  error?: string;
};
export type ScriptLine = { kind: "script"; id: number; at: number; source: string; level: string; text: string };
export type ConsoleLine = HttpLine | ScriptLine;

/** How many lines are kept; older ones drop off. */
export const MAX_LINES = 500;
/** How much of a body is kept for reading here. */
export const MAX_BODY = 16 * 1024;

const cut = (s: string) => (s.length > MAX_BODY ? `${s.slice(0, MAX_BODY)}\n… (${s.length - MAX_BODY} more characters)` : s);

let next = 1;

/** The console with `lines` added at the end, keeping only the newest `max`. */
export function addLines(list: ConsoleLine[], lines: ConsoleLine[], max = MAX_LINES): ConsoleLine[] {
  const all = [...list, ...lines];
  return all.length > max ? all.slice(all.length - max) : all;
}

type Res = { status: number; statusText: string; headers: [string, string][]; body: string; ms: number };

/**
 * `send` that also reports to the console what went out (the request as the engine builds it: variables filled in,
 * auth added; a file shows as `<file: path>`) and what came back, or why nothing did. It sends exactly as before.
 */
export function loggedSend<P extends Payload, R extends Res>(send: (p: P) => Promise<R>, source: string, onLine: (line: HttpLine) => void, now = Date.now) {
  return async (payload: P): Promise<R> => {
    let shown: { method: string; url: string; headers: [string, string][]; body: string };
    try {
      const p = prepareRequest(payload);
      shown = { method: p.method, url: p.url, headers: p.headers, body: p.body ?? "" };
    } catch {
      shown = { method: payload.method, url: payload.url, headers: [], body: "" }; // the send below says why it can't be built
    }
    const line = (over: Partial<HttpLine>): HttpLine => ({
      kind: "http", id: next++, at: now(), source, method: shown.method, url: shown.url, requestHeaders: shown.headers, requestBody: cut(shown.body),
      status: 0, statusText: "", ms: 0, responseHeaders: [], responseBody: "", ...over,
    });
    try {
      const res = await send(payload);
      onLine(line({ status: res.status, statusText: res.statusText, ms: res.ms, responseHeaders: res.headers, responseBody: cut(res.body) }));
      return res;
    } catch (err) {
      onLine(line({ error: err instanceof Error ? err.message : String(err) }));
      throw err;
    }
  };
}

/** What a script printed, as console lines. */
export const scriptLines = (logs: { level: string; text: string }[], source: string, now = Date.now): ScriptLine[] =>
  logs.map((l) => ({ kind: "script", id: next++, at: now(), source, level: l.level, text: l.text }));
