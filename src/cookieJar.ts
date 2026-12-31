// The cookies responses set, sent back with later requests to the same site, as Postman does. It works where the response
// headers can be seen: the desktop app, the local agent and the command line. A browser on its own keeps cookies itself.
import { cookiesOf } from "./cookies.ts";
import { resolveVars } from "./vars.ts";

export type Stored = { name: string; value: string; domain: string; /** only that host, not its subdomains */ hostOnly: boolean; path: string; secure: boolean; /** ms since 1970; 0 lasts as long as the jar */ expires: number };

const KEY = "cookieJar";
// Only a page keeps the jar: merely touching `localStorage` in Node (the command line) prints a warning.
const pageStorage = () => (typeof document === "undefined" ? undefined : globalThis.localStorage);
let memory: Stored[] | null = null;

export function cookies(now = Date.now()): Stored[] {
  if (!memory) {
    try {
      const saved: unknown = JSON.parse(pageStorage()?.getItem(KEY) ?? "[]");
      memory = Array.isArray(saved) ? (saved as Stored[]) : [];
    } catch {
      memory = [];
    }
  }
  return memory.filter((c) => !c.expires || c.expires > now);
}

export function setCookies(list: Stored[]) {
  memory = list;
  try {
    pageStorage()?.setItem(KEY, JSON.stringify(list));
  } catch {
    // storage is full or blocked: the jar still works until the app is closed
  }
}

const urlOf = (url: string, vars: string) => {
  const text = resolveVars(url, vars).trim();
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return null;
  }
};
const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
const pathWithin = (path: string, at: string) => path === at || path.startsWith(at.endsWith("/") ? at : `${at}/`);

/** Keeps what a response from `url` set. A cookie set already expired removes the one it names. */
export function store(url: string, vars: string, headers: [string, string][], now = Date.now()) {
  const from = urlOf(url, vars);
  const set = cookiesOf(headers);
  if (!from || !set.length) return;
  let list = cookies(now);
  for (const c of set) {
    const domain = c.domain.replace(/^\./, "").toLowerCase();
    // A server may only set cookies for itself or a parent domain, and not for a whole top-level domain.
    if (domain && domain !== from.hostname && (!domain.includes(".") || !within(from.hostname, domain))) continue;
    const next: Stored = {
      name: c.name,
      value: c.value,
      domain: domain || from.hostname,
      hostOnly: !domain,
      path: c.path.startsWith("/") ? c.path : from.pathname.slice(0, from.pathname.lastIndexOf("/")) || "/",
      secure: c.flags.includes("Secure"),
      expires: c.expires.startsWith("in ") ? now + (parseInt(c.expires.slice(3), 10) || 0) * 1000 || now : Date.parse(c.expires) || 0,
    };
    list = list.filter((x) => !(x.name === next.name && x.domain === next.domain && x.path === next.path));
    if (!next.expires || next.expires > now) list.push(next);
  }
  setCookies(list);
}

/** The stored cookies a request to `url` gets, the most specific path first. */
export function cookiesFor(url: string, vars: string, now = Date.now()): Stored[] {
  const to = urlOf(url, vars);
  if (!to) return [];
  const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(to.hostname);
  return cookies(now)
    .filter((c) => (c.hostOnly ? to.hostname === c.domain : within(to.hostname, c.domain)) && pathWithin(to.pathname, c.path) && (!c.secure || to.protocol === "https:" || local))
    .sort((a, b) => b.path.length - a.path.length);
}

/** The `Cookie` header for a request to `url`, or `""`. */
export function cookieHeader(url: string, vars: string, now = Date.now()): string {
  return cookiesFor(url, vars, now)
    .map((c) => (c.name ? `${c.name}=${c.value}` : c.value))
    .join("; ");
}

/** The request with the stored cookies added, unless it has a `Cookie` header of its own. */
export function withCookies<T extends { url: string; headers: string; vars: string }>(p: T): T {
  if (p.headers.split("\n").some((l) => /^\s*cookie\s*:/i.test(l))) return p;
  const value = cookieHeader(p.url, p.vars);
  return value ? { ...p, headers: [p.headers, `Cookie: ${value}`].filter(Boolean).join("\n") } : p;
}
