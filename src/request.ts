import { defaultContentType } from "./bodyTypes.ts";
import { fillAll } from "./dynamic.ts";
import { mimeFor } from "./mime.ts";
import type { HostRequest } from "./scriptCore.ts";
import type { RequestSettings } from "./settings.ts";
import { oneLine, parseVars, resolveVars } from "./vars.ts";
import { isSigned, sign } from "./sign.ts";

// The request the editor describes, built the way `build` in src-tauri/src/http.rs builds it. The desktop app still sends
// through Rust; this copy is for the command line (and, later, the web app), so the two share their test cases.

/** What the editor sends: its fields plus the environment text and the auth settings. */
export type Payload = {
  method: string;
  url: string;
  headers: string;
  bodyType: string;
  body: string;
  vars: string;
  auth?: unknown;
  /** Sends that share this name go over one connection (NTLM answers a challenge that belongs to the connection). */
  connection?: string;
  /** How to send it (timeout, redirects, certificate check). Not part of what is on the wire, so `prepareRequest` ignores it. */
  settings?: Partial<RequestSettings>;
};

/**
 * What goes on the wire, as plain data. `body` is text; when the request has files and the caller could read them
 * (`readFile`), `bytes` is the real body and `body` is a readable stand-in with `<file: path>` where each file goes.
 */
export type Prepared = { method: string; url: string; headers: [string, string][]; body: string | null; bytes?: Uint8Array };

/** Reads a file for a request body (a file field of a multipart form, or a binary body). Throws an Error saying why it can't. */
export type ReadFile = (path: string) => Uint8Array;

type AuthFields = { type?: string; token?: string; username?: string; password?: string; key?: string; value?: string; in?: string };

const enc = new TextEncoder();
const dec = new TextDecoder();
const base64 = (s: string) => btoa(String.fromCharCode(...enc.encode(s)));
const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** What stands in for a file where the file isn't read: code snippets show where it goes. */
const placeholder: ReadFile = (path) => enc.encode(`<file: ${path}>`);

/** One field of a multipart form: text, or a file (then it has a file name and a media type). */
type Part = { name: string; file: { name: string; mime: string } | null; data: Uint8Array };

/**
 * The fields of a multipart form (same as `parts` in http.rs). A value that starts with `@` is a file to send
 * (`photo: @C:\pics\me.png`, like curl's -F); a value that starts with `\@` is a text value that starts with an @.
 */
function formParts(fields: [string, string][], read: ReadFile): Part[] {
  return fields.map(([name, value]): Part => {
    if (!value.startsWith("@")) return { name, file: null, data: enc.encode(value.startsWith("\\@") ? value.slice(1) : value) };
    const path = value.slice(1).trim();
    if (!path) throw new Error(`The file field "${name}" has no file. Write it as ${name}: @path, or \\@ for a text value that starts with @.`);
    const file = path.split(/[\\/]/).pop() ?? path;
    return { name, file: { name: file, mime: mimeFor(file) }, data: read(path) };
  });
}

/** The files a request would send, as paths with its variables filled in: the file fields of a multipart form, or the binary body's file. */
export function filesIn(p: Pick<Payload, "bodyType" | "body" | "vars">): string[] {
  const fill = (s: string) => resolveVars(s, p.vars);
  if (p.bodyType === "binary") return [fill(p.body).trim()].filter(Boolean);
  if (p.bodyType !== "formdata") return [];
  return parseVars(p.body)
    .map(([, v]) => fill(v))
    .filter((v) => v.startsWith("@"))
    .map((v) => v.slice(1).trim())
    .filter(Boolean);
}

/** A multipart body: one part per field, CRLF line ends, closed by `--boundary--` (same as `multipart` in http.rs). */
function multipart(parts: Part[], boundary: string): Uint8Array {
  // A quote or line break in a name would end its quoted string, so those are percent-escaped (as browsers do).
  const escape = (name: string) => name.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    const file = part.file ? `; filename="${escape(part.file.name)}"\r\nContent-Type: ${part.file.mime}` : "";
    chunks.push(enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${escape(part.name)}"${file}\r\n\r\n`), part.data, enc.encode("\r\n"));
  }
  chunks.push(enc.encode(`--${boundary}--\r\n`));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) (out.set(c, at), (at += c.length));
  return out;
}

const includes = (hay: Uint8Array, needle: Uint8Array): boolean => {
  for (let i = hay.indexOf(needle[0]); i >= 0 && i + needle.length <= hay.length; i = hay.indexOf(needle[0], i + 1)) {
    if (needle.every((b, k) => hay[i + k] === b)) return true;
  }
  return false;
};

/** A random boundary that appears nowhere in the parts. */
function newBoundary(parts: Part[]): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const boundary = "----PlayRequestBoundary" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const needle = enc.encode(boundary);
    if (!parts.some((p) => includes(enc.encode(p.name), needle) || includes(p.data, needle))) return boundary;
  }
}

/**
 * Applies variables, auth and defaults. Throws an Error with a plain message when the request can't be built. Files are
 * only read when `readFile` is given (the command line); otherwise a file shows as a stand-in in `body`, which is what
 * code snippets use.
 */
export function prepareRequest(p: Payload, readFile?: ReadFile): Prepared {
  if (isSigned(p.auth) || p.bodyType === "graphql") return prepareRequest(sign(p), readFile);
  const fill = (s: string) => resolveVars(s, p.vars);
  const auth: AuthFields = typeof p.auth === "object" && p.auth !== null ? (p.auth as AuthFields) : {};
  // Digest and NTLM have nothing to send until the server's challenge is known (digest.ts, ntlm.ts send the answer), and
  // inherit has been replaced by the folder's or collection's auth before a request gets here; here both send nothing.
  if (auth.type && !["none", "bearer", "basic", "apiKey", "oauth2", "digest", "ntlm", "inherit"].includes(auth.type)) throw new Error(`Unsupported auth type "${auth.type}".`);

  let text = fill(p.url).trim();
  if (!/^https?:\/\//i.test(text)) text = "http://" + text; // like Postman: no scheme means http
  let url: URL;
  try {
    url = new URL(text);
  } catch (e) {
    throw new Error(`Invalid URL "${text}": ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!METHOD.test(p.method)) throw new Error(`Invalid method "${p.method}".`);
  let headers = parseVars(p.headers).map(([k, v]): [string, string] => [fill(k), fill(v)]);
  // A multipart body sets its own Content-Type, because it carries the boundary; one typed by hand would not match it.
  if (p.bodyType === "formdata") headers = headers.filter(([k]) => k.toLowerCase() !== "content-type");

  // A query-string API key goes onto the URL.
  if (auth.type === "apiKey" && auth.in === "query") {
    const key = fill(auth.key ?? "");
    if (key) url.searchParams.append(key, fill(auth.value ?? ""));
  }

  const out: [string, string][] = [];
  // A header typed by hand wins over the Auth tab, so a hand-written Authorization line isn't sent twice.
  const typed = (name: string) => headers.some(([k]) => k.toLowerCase() === name.toLowerCase());
  // Blank credentials are skipped rather than sent as an empty header.
  if (auth.type === "bearer") {
    const token = fill(auth.token ?? "");
    if (token && !typed("authorization")) out.push(["Authorization", `Bearer ${token}`]);
  } else if (auth.type === "basic") {
    const [user, pass] = [fill(auth.username ?? ""), fill(auth.password ?? "")];
    if (!(user === "" && pass === "") && !typed("authorization")) out.push(["Authorization", "Basic " + base64(`${user}:${pass}`)]);
  } else if (auth.type === "apiKey" && auth.in !== "query") {
    const key = fill(auth.key ?? "");
    if (key && !typed(key)) out.push([key, fill(auth.value ?? "")]);
  }

  let body: string | null = null;
  let bytes: Uint8Array | undefined;
  if (p.bodyType !== "none") {
    // A form body is `name: value` lines; variables are filled per field, then the field is encoded.
    const fields = () => parseVars(p.body).map(([k, v]): [string, string] => [fill(k), fill(v)]);
    if (p.bodyType === "formdata") {
      const form = fields();
      const stand = formParts(form, placeholder);
      const real = readFile && stand.some((part) => part.file) ? formParts(form, readFile) : null;
      const boundary = newBoundary([...stand, ...(real ?? [])]); // one that fits both, so `body` shows what `bytes` holds
      out.push(["Content-Type", `multipart/form-data; boundary=${boundary}`]);
      body = dec.decode(multipart(stand, boundary));
      if (real) bytes = multipart(real, boundary);
    } else if (p.bodyType === "binary") {
      const path = fill(p.body).trim();
      if (!path) throw new Error("Choose a file for the Binary body.");
      if (!typed("content-type")) out.push(["Content-Type", defaultContentType(p.bodyType)]);
      body = dec.decode(placeholder(path));
      if (readFile) bytes = readFile(path);
    } else {
      if (!typed("content-type")) out.push(["Content-Type", defaultContentType(p.bodyType)]);
      body = p.bodyType === "urlencoded" ? new URLSearchParams(fields()).toString() : fill(p.body);
    }
  }
  return { method: p.method, url: url.href, headers: [...out, ...headers], body, ...(bytes ? { bytes } : {}) };
}

/** What `pm.sendRequest` sends: through the same path as the Send button, with this send's variables. */
export function scriptPayload(req: HostRequest, vars: string): Payload {
  return fillAll({
    method: req.method,
    url: req.url,
    headers: req.headers.map(([k, v]) => `${oneLine(k)}: ${oneLine(v)}`).join("\n"),
    bodyType: req.body === null ? "none" : "text",
    body: req.body ?? "",
    vars,
    auth: { type: "none" },
  });
}
