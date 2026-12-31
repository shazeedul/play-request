// Talking to the company server: accounts and sessions. The web and desktop apps both run this.

export type Me = {
  user: { id: number; email: string; isAdmin: boolean };
  teams: { id: number; name: string; role: "owner" | "member"; personal: boolean }[];
};

/** The session is over: the token no longer signs anyone in. */
export class SignedOut extends Error {
  name = "SignedOut";
}

/** The server could not be reached, or failed. The session may still be good. */
export class Offline extends Error {
  name = "Offline";
}

const NOT_OURS = "That address did not answer like a Play Request server.";
const UNREACHABLE = "The server cannot be reached.";

/** How long one call may take, reading the answer included. */
const TIMEOUT_MS = 10_000;

/** The origin of a typed server address. Plain http is only for this computer: the password would be readable on the way. */
export function serverUrl(typed: string): string {
  const text = typed.trim();
  if (!text) throw new Error("Enter the server address.");
  const wrong = `"${text}" is not a server address.`;
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    throw new Error(wrong);
  }
  // A mistyped scheme ("https//example.com", "ftp:/x") would otherwise be read as the host's name.
  if (url.hostname === "http" || url.hostname === "https" || (!hasScheme && /^[^/]*:\//.test(text))) throw new Error(wrong);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new Error("The server address must start with https:// (http:// works only for localhost).");
  return url.origin;
}

export const browserFetch: typeof fetch = (input, init) => fetch(input, init);

export async function call(send: typeof fetch, server: string, path: string, token?: string, body?: object, method = "POST"): Promise<Response> {
  const url = `${serverUrl(server)}/api/${path}`;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await send(url, {
      method,
      headers,
      body: body && JSON.stringify(body),
      // A redirect to http:// would send the password or token again, readable on the way.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new Offline(UNREACHABLE);
  }
  if (res.status >= 500) throw new Offline(`The server is not working right now (${res.status}).`);
  return res;
}

/** The answer's JSON, or undefined when it is something else. An answer that stops arriving is Offline. */
async function read(res: Response): Promise<any> {
  try {
    return await res.json();
  } catch (e) {
    if (e instanceof SyntaxError) return undefined;
    throw new Offline(UNREACHABLE);
  }
}

/** The server's own words for a refusal. */
export async function refusal(res: Response): Promise<string> {
  const body = await read(res);
  return typeof body?.error === "string" ? body.error : `The server answered ${res.status}.`;
}

export async function json(res: Response): Promise<any> {
  if (!res.ok) throw new Error(await refusal(res));
  const body = await read(res);
  if (body === undefined) throw new Error(NOT_OURS);
  return body;
}

export async function signIn(server: string, email: string, password: string, fetch = browserFetch): Promise<string> {
  const body = await json(await call(fetch, server, "login", undefined, { email, password }));
  if (typeof body?.token !== "string") throw new Error(NOT_OURS);
  return body.token;
}

/**
 * Ends the session on the server. An unreachable server does not stop signing out: the session ends there by itself.
 * False when the server could not be told.
 */
export async function signOut(server: string, token: string, fetch = browserFetch): Promise<boolean> {
  try {
    const res = await call(fetch, server, "logout", token);
    if (!res.ok && res.status !== 401) throw new Error(await refusal(res));
    return true;
  } catch (e) {
    if (!(e instanceof Offline)) throw e;
    return false;
  }
}

export async function whoAmI(server: string, token: string, fetch = browserFetch): Promise<Me> {
  const res = await call(fetch, server, "me", token, undefined, "GET");
  if (res.status === 401) throw new SignedOut("You are signed out.");
  const me = await json(res);
  if (!me?.user || !Array.isArray(me.teams)) throw new Error(NOT_OURS);
  return me;
}

/** Sets the password through an invite or reset link. */
export async function useLink(server: string, token: string, password: string, fetch = browserFetch): Promise<void> {
  const res = await call(fetch, server, `links/${encodeURIComponent(token)}`, undefined, { password });
  if (res.status !== 204) throw new Error(res.ok ? NOT_OURS : await refusal(res));
}

/** The invite or reset link in the page's address, as the server's commands print it. */
export function linkFrom(hash: string): { kind: "invite" | "reset"; token: string } | null {
  const found = /^#(invite|reset)=([\w-]+)$/.exec(hash);
  return found && { kind: found[1] as "invite" | "reset", token: found[2] };
}

/**
 * What the server address field starts with: the one last signed in to, else the web app's own address when that is one the
 * app may send a password to (the server serves the web app). The desktop app's page is not a server.
 */
export function startServer(saved: string | null, web: boolean, origin: string): string {
  if (saved !== null) return saved;
  if (!web) return "";
  try {
    return serverUrl(origin);
  } catch {
    return "";
  }
}

/** Where the session stands. Only `out` shows the sign-in form: in every other case the token is kept. */
export type Session = { kind: "out" } | { kind: "in"; me: Me } | { kind: "offline" } | { kind: "error"; message: string };

type TokenStore = { sessionToken(): Promise<string | null>; saveSessionToken(token: string | null): Promise<void> };

/** Where the address of the server that issued the kept token is remembered: localStorage in the app. */
type AddressStore = { getItem(key: string): string | null; setItem(key: string, value: string): void };

const SERVER_KEY = "server";

/**
 * Keeps a new session. On the web every tab shares both values, so the old token is removed first: neither token is ever
 * stored beside the other's address.
 */
export async function keepSession(storage: AddressStore, store: TokenStore, server: string, token: string): Promise<void> {
  await store.saveSessionToken(null);
  storage.setItem(SERVER_KEY, server);
  await store.saveSessionToken(token);
}

/**
 * The kept token with the address it must be sent to. That is the saved one, read now: what a tab's field says may be
 * half-typed, or older than a sign-in in another tab. `typed` counts only when none is saved.
 */
export async function keptSession(typed: string, storage: AddressStore, store: TokenStore): Promise<{ server: string; token: string } | null> {
  for (;;) {
    const saved = storage.getItem(SERVER_KEY);
    const token = await store.sessionToken();
    // An address that changed while the token was being read may not be that token's.
    if (storage.getItem(SERVER_KEY) === saved) return token ? { server: saved ?? typed, token } : null;
  }
}

/** Asks the server who the kept token signs in, and drops a token whose session is over. */
export async function checkSession(typed: string, storage: AddressStore, store: TokenStore, fetch = browserFetch): Promise<Session> {
  try {
    const kept = await keptSession(typed, storage, store);
    if (!kept) return { kind: "out" };
    const { server, token } = kept;
    try {
      return { kind: "in", me: await whoAmI(server, token, fetch) };
    } catch (e) {
      if (!(e instanceof SignedOut)) throw e;
      // Signing in again while this answer was on its way has stored a new token, which stays.
      if ((await store.sessionToken()) === token) await store.saveSessionToken(null);
      return { kind: "out" };
    }
  } catch (e) {
    if (e instanceof Offline) return { kind: "offline" };
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
