import { pretty } from "./pretty.ts";

/** Bytes as base64 and back, in a browser and in Node alike. */
export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** A body as the engine reports it: text, or (when it isn't text) its bytes as base64 and no text. */
export function decodeBody(bytes: Uint8Array): { body: string; bodyBase64?: string } {
  try {
    return { body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { body: "", bodyBase64: toBase64(bytes) };
  }
}

const EXTENSIONS: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg", "image/bmp": "bmp",
  "image/x-icon": "ico", "image/vnd.microsoft.icon": "ico", "application/pdf": "pdf", "application/zip": "zip", "application/gzip": "gz",
  "application/json": "json", "text/plain": "txt", "text/html": "html", "text/csv": "csv", "application/xml": "xml", "text/xml": "xml",
};

/** The name to save a response body as: the one the server gave (Content-Disposition), else "response" with the type's extension. */
export function fileNameFor(headers: [string, string][]): string {
  const disposition = headers.find(([k]) => k.toLowerCase() === "content-disposition")?.[1] ?? "";
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition)?.[1];
  const given = (star ? decodeURIComponent(star.trim().replace(/^"|"$/g, "")) : plain?.trim()) ?? "";
  const safe = given.split(/[\\/]/).pop()?.replace(/[:*?"<>|\u0000-\u001f]/g, "-").trim();
  if (safe && safe !== "." && safe !== "..") return safe;
  const type = (headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "").split(";")[0].trim().toLowerCase();
  return `response.${EXTENSIONS[type] ?? "bin"}`;
}

/** Where `query` is in `text`, ignoring case: [start, end) of each match, in order, none overlapping. */
export function findRanges(text: string, query: string): [number, number][] {
  if (!query) return [];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const out: [number, number][] = [];
  for (let i = hay.indexOf(needle); i >= 0 && out.length < 10_000; i = hay.indexOf(needle, i + needle.length)) out.push([i, i + needle.length]);
  return out;
}

/** What a response body is, for formatting and colouring. */
export type Kind = "json" | "xml" | "html" | "text";

const headerOf = (headers: [string, string][], name: string) => headers.find(([k]) => k.toLowerCase() === name)?.[1] ?? "";

/** The Content-Type says what the body is; without one (or with a vague one) the first characters do. */
export function kindOf(headers: [string, string][], body: string): Kind {
  const type = headerOf(headers, "content-type").toLowerCase();
  if (type.includes("json")) return "json";
  if (type.includes("html")) return "html";
  if (type.includes("xml")) return "xml";
  if (/^\s*[{[]/.test(body)) return "json";
  if (/^\s*<\?xml/i.test(body)) return "xml";
  if (/^\s*(<!doctype html|<html)/i.test(body)) return "html";
  return "text";
}

/**
 * Indents XML that arrives on one line (SOAP and many APIs minify it). Anything that already has line breaks, or
 * isn't XML, is returned as it came: whitespace in a document someone laid out is theirs.
 */
export function prettyXml(text: string): string {
  const src = text.trim();
  if (!src.startsWith("<") || src.includes("\n")) return text;
  const lines: string[] = [];
  const pad = (n: number) => "  ".repeat(n);
  let depth = 0;
  let state: "" | "open" | "text" = ""; // an open tag, or an open tag and its text, is the last line: a close tag can join it
  for (const [tok] of src.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[^>]+>|[^<]+/g)) {
    if (tok.startsWith("</")) {
      depth = Math.max(0, depth - 1);
      if (state) lines[lines.length - 1] += tok;
      else lines.push(pad(depth) + tok);
      state = "";
    } else if (tok.startsWith("<")) {
      lines.push(pad(depth) + tok);
      const opens = !/^<[!?]/.test(tok) && !tok.endsWith("/>");
      if (opens) depth++;
      state = opens ? "open" : "";
    } else if (tok.trim()) {
      if (state === "open") {
        lines[lines.length - 1] += tok.trim();
        state = "text";
      } else {
        lines.push(pad(depth) + tok.trim());
        state = "";
      }
    }
  }
  return lines.join("\n");
}

/** The body as it is shown in the Body view. */
export function format(body: string, kind: Kind): string {
  return kind === "json" ? pretty(body) : kind === "xml" ? prettyXml(body) : body;
}

/** A run of text and, when it is worth colouring, what it is (a `tk-…` class in App.css). */
export type Span = { text: string; cls?: string };

/** Past this a body is shown plain: tens of thousands of coloured spans make a page sluggish, and nobody reads that much. */
export const MAX_COLOURED = 200_000;

const JSON_TOKENS = /("(?:[^"\\\n]|\\.)*"?)(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b/g;

function colourJson(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(JSON_TOKENS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    if (m[1] !== undefined) {
      out.push({ text: m[1], cls: m[2] ? "tk-key" : "tk-str" });
      if (m[2]) out.push({ text: m[2] });
    } else {
      out.push({ text: m[0], cls: /^-|^\d/.test(m[0]) ? "tk-num" : "tk-lit" });
    }
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

const MARKUP_TOKENS = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[^>]*>?/g;
const ATTRIBUTE = /([\w:.-]+)(\s*=\s*)("[^"]*"|'[^']*')/g;

function colourTag(tag: string, out: Span[]) {
  const name = /^<[/?!]?[\w:.-]*/.exec(tag)?.[0] ?? "<";
  out.push({ text: name, cls: "tk-tag" });
  let at = name.length;
  for (const a of tag.matchAll(ATTRIBUTE)) {
    if (a.index < at) continue;
    if (a.index > at) out.push({ text: tag.slice(at, a.index) });
    out.push({ text: a[1], cls: "tk-attr" }, { text: a[2] }, { text: a[3], cls: "tk-str" });
    at = a.index + a[0].length;
  }
  const rest = tag.slice(at);
  const end = /[/?]?>$/.exec(rest); // a tag that was cut off has no end
  if (end && end.index > 0) out.push({ text: rest.slice(0, end.index) }); // bare words such as `hidden` or `html`
  if (end) out.push({ text: end[0], cls: "tk-tag" });
  else if (rest) out.push({ text: rest });
}

function colourMarkup(text: string): Span[] {
  const out: Span[] = [];
  let at = 0;
  for (const m of text.matchAll(MARKUP_TOKENS)) {
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    if (m[0].startsWith("<!--") || m[0].startsWith("<![CDATA[")) out.push({ text: m[0], cls: "tk-com" });
    else colourTag(m[0], out);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** Splits `text` into spans for colouring. Joining their `text` always gives `text` back. */
export function colour(text: string, kind: Kind): Span[] {
  if (kind === "text" || text.length > MAX_COLOURED) return [{ text }];
  return kind === "json" ? colourJson(text) : colourMarkup(text);
}

const NO_OUTSIDE = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">`;

/**
 * The page a Preview shows. It runs in a sandboxed frame (no scripts, no forms, no access to this app), and this rule
 * keeps it from loading anything from the network, so looking at a response never calls out. It goes right after the
 * doctype, which has to stay first or the browser renders the page in quirks mode.
 */
export const previewDoc = (html: string) => html.replace(/^\s*(<!doctype[^>]*>)?/i, (start) => start + NO_OUTSIDE);
