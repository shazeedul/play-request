import { defaultContentType } from "./bodyTypes.ts";
import { fillAll } from "./dynamic.ts";
import type { HostRequest } from "./scriptCore.ts";
import type { RequestSettings } from "./settings.ts";
import { oneLine, parseVars, resolveVars } from "./vars.ts";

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
  /** How to send it (timeout, redirects, certificate check). Not part of what is on the wire, so `prepareRequest` ignores it. */
  settings?: Partial<RequestSettings>;
};

/** What goes on the wire, as plain data. */
export type Prepared = { method: string; url: string; headers: [string, string][]; body: string | null };

type AuthFields = { type?: string; token?: string; username?: string; password?: string; key?: string; value?: string; in?: string };

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/** A multipart body of text fields: one part per field, CRLF line ends, closed by `--boundary--` (same as `multipart` in http.rs). */
function multipart(fields: [string, string][], boundary: string): string {
  // A quote or line break in a name would end its quoted string, so those are percent-escaped (as browsers do).
  const escape = (name: string) => name.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
  return fields.map(([name, value]) => `--${boundary}\r\nContent-Disposition: form-data; name="${escape(name)}"\r\n\r\n${value}\r\n`).join("") + `--${boundary}--\r\n`;
}

/** A random boundary that appears nowhere in the fields. */
function newBoundary(fields: [string, string][]): string {
  for (;;) {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const boundary = "----PlayRequestBoundary" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (!fields.some(([k, v]) => k.includes(boundary) || v.includes(boundary))) return boundary;
  }
}

/** Applies variables, auth and defaults. Throws an Error with a plain message when the request can't be built. */
export function prepareRequest(p: Payload): Prepared {
  const fill = (s: string) => resolveVars(s, p.vars);
  const auth: AuthFields = typeof p.auth === "object" && p.auth !== null ? (p.auth as AuthFields) : {};
  if (auth.type && !["none", "bearer", "basic", "apiKey", "oauth2"].includes(auth.type)) throw new Error(`Unsupported auth type "${auth.type}".`);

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
  if (p.bodyType !== "none") {
    // A form body is `name: value` lines; variables are filled per field, then the field is encoded.
    const fields = () => parseVars(p.body).map(([k, v]): [string, string] => [fill(k), fill(v)]);
    if (p.bodyType === "formdata") {
      const form = fields();
      const boundary = newBoundary(form);
      out.push(["Content-Type", `multipart/form-data; boundary=${boundary}`]);
      body = multipart(form, boundary);
    } else {
      if (!typed("content-type")) out.push(["Content-Type", defaultContentType(p.bodyType)]);
      body = p.bodyType === "urlencoded" ? new URLSearchParams(fields()).toString() : fill(p.body);
    }
  }
  return { method: p.method, url: url.href, headers: [...out, ...headers], body };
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
