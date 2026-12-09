import { fillAll } from "./dynamic.ts";
import type { HostRequest } from "./scriptCore.ts";
import { oneLine, parseVars, resolveVars } from "./vars.ts";

// The request the editor describes, built the way `build` in src-tauri/src/http.rs builds it. The desktop app still sends
// through Rust; this copy is for the command line (and, later, the web app), so the two share their test cases.

/** What the editor sends: its fields plus the environment text and the auth settings. */
export type Payload = { method: string; url: string; headers: string; bodyType: string; body: string; vars: string; auth?: unknown };

/** What goes on the wire, as plain data. */
export type Prepared = { method: string; url: string; headers: [string, string][]; body: string | null };

type AuthFields = { type?: string; token?: string; username?: string; password?: string; key?: string; value?: string; in?: string };

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const METHOD = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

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
  const headers = parseVars(p.headers).map(([k, v]): [string, string] => [fill(k), fill(v)]);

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
    if (!typed("content-type")) out.push(["Content-Type", p.bodyType === "json" ? "application/json" : "text/plain"]);
    body = fill(p.body);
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
