import type { RequestFile } from "./postman";

export type CurlImport = {
  request: RequestFile;
  /** Things in the command this app can't do yet, one sentence each. */
  notes: string[];
};

/** Splits a bash command line: '...', "...", $'...', backslash escapes and backslash-newline continuations. */
function splitBash(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let open = false; // a token has started (so '' still counts as a token)
  const skipNewline = (i: number) => (s[i + 1] === "\n" ? 1 : s[i + 1] === "\r" && s[i + 2] === "\n" ? 2 : 0);
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\") {
      const skip = skipNewline(i);
      if (skip) i += skip;
      else if (i + 1 < s.length) (cur += s[++i]), (open = true);
    } else if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw new Error("unclosed ' quote");
      cur += s.slice(i + 1, end);
      open = true;
      i = end;
    } else if (c === '"') {
      open = true;
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\") {
          const skip = skipNewline(i);
          if (skip) {
            i += skip;
            continue;
          }
          if ('"\\$`'.includes(s[i + 1] ?? "")) i++; // other backslashes stay literal inside "..."
        }
        cur += s[i];
      }
      if (i >= s.length) throw new Error('unclosed " quote');
    } else if (c === "$" && s[i + 1] === "'") {
      open = true;
      for (i += 2; i < s.length && s[i] !== "'"; i++) {
        if (s[i] !== "\\") {
          cur += s[i];
          continue;
        }
        const e = s[++i];
        const hex = (n: number) => {
          const h = /^[0-9a-fA-F]*/.exec(s.slice(i + 1, i + 1 + n))![0];
          i += h.length;
          return h ? String.fromCodePoint(parseInt(h, 16)) : "\\" + e;
        };
        const simple: Record<string, string> = { n: "\n", r: "\r", t: "\t", "\\": "\\", "'": "'", '"': '"', a: "\x07", b: "\b", f: "\f", v: "\v" };
        cur += e in simple ? simple[e] : e === "x" ? hex(2) : e === "u" ? hex(4) : e === "U" ? hex(8) : "\\" + (e ?? "");
      }
      if (i >= s.length) throw new Error("unclosed $' quote");
    } else if (/\s/.test(c)) {
      if (open) out.push(cur), (cur = ""), (open = false);
    } else {
      cur += c;
      open = true;
    }
  }
  if (open) out.push(cur);
  return out;
}

/**
 * Chrome's "Copy as cURL (cmd)" on Windows: every quote is ^" and every special character is ^-escaped,
 * so removing the carets leaves what curl.exe itself would parse with the C runtime's rules.
 */
function splitWindows(s: string): string[] {
  s = s.replace(/\^(\r?\n|[\s\S])/g, (_m, c: string) => (c.includes("\n") ? "" : c));
  const out: string[] = [];
  let cur = "";
  let open = false;
  let quoted = false;
  for (let i = 0; i < s.length; ) {
    if (s[i] === "\\") {
      let n = 0;
      while (s[i] === "\\") n++, i++;
      open = true;
      if (s[i] === '"') {
        cur += "\\".repeat(n >> 1); // 2n backslashes + quote = n backslashes, quote toggles; odd = literal quote
        if (n & 1) (cur += '"'), i++;
      } else cur += "\\".repeat(n);
    } else if (s[i] === '"') {
      quoted = !quoted;
      open = true;
      i++;
    } else if (!quoted && /\s/.test(s[i])) {
      if (open) out.push(cur), (cur = ""), (open = false);
      i++;
    } else {
      cur += s[i++];
      open = true;
    }
  }
  if (open) out.push(cur);
  return out;
}

// Options that take a value, and the short letters mapped to their long names.
const SHORT: Record<string, string> = {
  X: "request", H: "header", d: "data", u: "user", F: "form", A: "user-agent", b: "cookie", e: "referer", o: "output",
  x: "proxy", m: "max-time", w: "write-out", T: "upload-file", D: "dump-header", c: "cookie-jar", K: "config",
  G: "get", I: "head", L: "location", k: "insecure", s: "silent", S: "show-error", v: "verbose", i: "include", f: "fail",
  g: "globoff", N: "no-buffer", "#": "progress-bar",
};
const TAKES_VALUE = new Set([
  "request", "header", "data", "data-raw", "data-binary", "data-ascii", "data-urlencode", "json", "user", "form", "form-string",
  "user-agent", "cookie", "referer", "output", "proxy", "max-time", "connect-timeout", "write-out", "upload-file", "dump-header",
  "cookie-jar", "config", "url", "cacert", "cert", "key", "retry", "max-redirs", "resolve", "interface", "limit-rate",
  "proxy-user", "oauth2-bearer",
]);
// Harmless here: no effect on what is sent, or already how this app behaves.
const IGNORED = new Set([
  "location", "silent", "show-error", "verbose", "include", "compressed", "http1.1", "http2", "no-buffer", "globoff", "fail",
  "progress-bar", "output", "write-out", "dump-header", "cookie-jar",
]);
const encode = (s: string) => encodeURIComponent(s);

export function parseCurl(source: string): CurlImport {
  const tokens = /\^(?:"|\r?\n)/.test(source) ? splitWindows(source) : splitBash(source);
  if (!tokens.length || !/^curl(\.exe)?$/i.test(tokens[0])) throw new Error("it doesn't start with curl");

  let method = "";
  let url = "";
  let useGet = false;
  let head = false;
  let json = false;
  let multipart = false;
  let auth = { type: "none" } as RequestFile["auth"];
  let digest = false; // --digest turns what --user gives into Digest instead of Basic
  let ntlm = false; // and --ntlm into NTLM
  const settings: NonNullable<RequestFile["settings"]> = {};
  const positional: string[] = [];
  const headers: string[] = [];
  const data: string[] = [];
  const form: string[] = []; // -F fields, as the `name: value` lines of a multipart body
  let partTypes = false; // some -F field had a ;type= or ;filename= that can't be kept
  let binaryFile = ""; // --data-binary @path: the file is the body
  const ignored: string[] = [];
  const notes: string[] = [];
  const fromFile = (flag: string) => notes.push(`${flag} reading from a file (@name) isn't supported yet, so that part of the body was left out.`);

  const apply = (name: string, value?: string) => {
    if (TAKES_VALUE.has(name) && value === undefined) throw new Error(`the option --${name} needs a value`);
    const v = value ?? "";
    switch (name) {
      case "request": method = v.toUpperCase(); break;
      case "header": headers.push(v); break;
      case "data": case "data-ascii":
        v.startsWith("@") ? fromFile("-d") : data.push(v);
        break;
      case "data-binary":
        v.startsWith("@") ? (binaryFile = v.slice(1)) : data.push(v);
        break;
      case "data-raw": data.push(v); break;
      case "data-urlencode": {
        const at = v.indexOf("@");
        const eq = v.indexOf("=");
        if (at >= 0 && (eq < 0 || at < eq)) fromFile("--data-urlencode");
        else data.push(eq < 0 ? encode(v) : `${v.slice(0, eq)}${eq ? "=" : ""}${encode(v.slice(eq + 1))}`);
        break;
      }
      case "json": data.push(v); json = true; break;
      case "form": case "form-string": {
        multipart = true;
        const eq = v.indexOf("=");
        if (eq < 1) {
          notes.push(`-F ${v}: expected name=value, so it was left out.`);
          break;
        }
        const field = v.slice(0, eq);
        let content = v.slice(eq + 1);
        // -F sends a file with name=@path and reads a value from one with name=<path; --form-string never does either.
        if (name === "form" && content.startsWith("<")) {
          notes.push(`-F ${field}: reading the value from a file (<path) isn't supported yet, so that field was left out.`);
          break;
        }
        if (name === "form" && /;(type|filename)=/.test(content)) {
          content = content.replace(/;(type|filename)=[^;]*/g, "");
          partTypes = true;
        }
        if (/[:\r\n]/.test(field) || field.startsWith("//")) {
          notes.push(`-F ${field}: a field name can't contain a colon, start with //, or span lines, so it was left out.`);
          break;
        }
        // A form line that starts with @ is a file here too, so a --form-string value that does is escaped.
        const value = name === "form-string" && content.startsWith("@") ? `\\${content}` : content;
        form.push(`${field}: ${value.replace(/\s*[\r\n]+\s*/g, " ")}`);
        break;
      }
      case "user": {
        const colon = v.indexOf(":");
        auth = { type: "basic", username: colon < 0 ? v : v.slice(0, colon), password: colon < 0 ? "" : v.slice(colon + 1) };
        break;
      }
      case "digest": digest = true; break;
      case "ntlm": ntlm = true; break;
      case "oauth2-bearer": auth = { type: "bearer", token: v }; break;
      case "user-agent": headers.push(`User-Agent: ${v}`); break;
      case "referer": headers.push(`Referer: ${v}`); break;
      case "cookie": v.includes("=") ? headers.push(`Cookie: ${v}`) : notes.push("A cookie file (-b name) isn't supported."); break;
      case "insecure": settings.verifySsl = false; break;
      case "max-time": {
        const secs = Number(v);
        // curl takes fractions of a second; a timeout is whole seconds here, so round up rather than cut it short
        if (v.trim() !== "" && Number.isFinite(secs) && secs >= 0) settings.timeoutSecs = Math.ceil(secs);
        else notes.push(`--max-time ${v}: not a number of seconds, so the default timeout is kept.`);
        break;
      }
      case "get": useGet = true; break;
      case "head": head = true; break;
      case "url": url = v; break;
      default: if (!IGNORED.has(name)) ignored.push(name.length === 1 ? `-${name}` : `--${name}`);
    }
  };

  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith("--") && t.length > 2) {
      const name = t.slice(2);
      apply(name, TAKES_VALUE.has(name) ? tokens[++i] : undefined);
    } else if (t.startsWith("-") && t.length > 1) {
      for (let j = 1; j < t.length; j++) {
        const name = SHORT[t[j]] ?? t[j];
        if (TAKES_VALUE.has(name)) {
          apply(name, t.slice(j + 1) || tokens[++i]); // -XPOST or -X POST
          break;
        }
        apply(name);
      }
    } else positional.push(t);
  }

  if (ntlm) {
    if (auth.type === "basic") {
      const [, domain = "", username] = /^(?:([^\\]*)\\)?([\s\S]*)$/.exec(auth.username)!; // curl takes DOMAIN\name
      auth = { type: "ntlm", username, password: auth.password, domain, workstation: "" };
    } else notes.push("--ntlm only does something with --user name:password, so it was left out.");
  }
  if (digest) {
    if (auth.type === "basic") auth = { type: "digest", username: auth.username, password: auth.password };
    else notes.push("--digest only does something with --user name:password, so it was left out.");
  }

  // A value-taking option this parser doesn't know leaves its value in `positional`, so prefer a token that looks like a URL.
  url ||= positional.find((p) => /^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.startsWith("{{")) ?? positional[0] ?? "";
  if (!url) throw new Error("no URL found");

  const isForm = form.length > 0;
  let body = isForm ? form.join("\n") : data.join("&");
  if (isForm && data.length) notes.push("Both -d and -F were given; only the -F fields were kept.");
  // A file as the whole body, unless other body options were given too (curl would join them; this can't).
  const isBinary = binaryFile !== "" && !isForm && !data.length;
  if (isBinary) body = binaryFile;
  else if (binaryFile) notes.push("--data-binary @file was left out because other body options were given.");
  if (useGet && body && !isForm) {
    url += (url.includes("?") ? "&" : "?") + body;
    body = "";
  }
  if (partTypes) notes.push("A content type or file name on a -F field (;type=, ;filename=) isn't supported yet, so it was dropped.");
  if (ignored.length) notes.push(`Ignored (no equivalent yet): ${[...new Set(ignored)].join(", ")}.`);

  // `Name:` (no value) means "don't send this header" in curl; there is nothing to import for it.
  const lines = headers.filter((h) => /^[^:\s][^:]*:\s*\S/.test(h)).map((h) => h.replace(/^([^:]*?)\s*:\s*/, "$1: "));
  const header = (name: string) => lines.find((l) => l.toLowerCase().startsWith(name + ":"));
  if (body && !isForm && !header("content-type")) lines.push(`Content-Type: ${json ? "application/json" : "application/x-www-form-urlencoded"}`);
  if (json && !header("accept")) lines.push("Accept: application/json");

  const type = header("content-type") ?? "";
  return {
    request: {
      method: method || (head ? "HEAD" : useGet ? "GET" : body || multipart ? "POST" : "GET"),
      url,
      headers: lines.join("\n"),
      bodyType: !body ? "none" : isForm ? "formdata" : isBinary ? "binary" : /json/i.test(type) ? "json" : "text",
      body,
      auth,
      ...(Object.keys(settings).length ? { settings } : {}),
    },
    notes,
  };
}
