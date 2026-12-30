// Talking to the company server: accounts and sessions. The web and desktop apps both run this.

export type Me = {
  user: { id: number; email: string; isAdmin: boolean };
  teams: { id: number; name: string; role: "owner" | "editor" | "viewer"; personal: boolean }[];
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

/** The origin of a typed server address. Plain http is only for this computer: the password would be readable on the way. */
export function serverUrl(typed: string): string {
  const text = typed.trim();
  if (!text) throw new Error("Enter the server address.");
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new Error(`"${text}" is not a server address.`);
  }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local))
    throw new Error("The server address must start with https:// (http:// works only for localhost).");
  return url.origin;
}

const browserFetch: typeof fetch = (input, init) => fetch(input, init);

async function call(send: typeof fetch, server: string, path: string, token?: string, body?: object): Promise<Response> {
  const url = `${serverUrl(server)}/api/${path}`;
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await send(url, { method: path === "me" ? "GET" : "POST", headers, body: body && JSON.stringify(body) });
  } catch {
    throw new Offline("The server cannot be reached.");
  }
  if (res.status >= 500) throw new Offline(`The server is not working right now (${res.status}).`);
  return res;
}

/** The server's own words for a refusal. */
async function refusal(res: Response): Promise<string> {
  const body = await res.json().catch(() => null);
  return typeof body?.error === "string" ? body.error : `The server answered ${res.status}.`;
}

async function json(res: Response): Promise<any> {
  if (!res.ok) throw new Error(await refusal(res));
  return res.json().catch(() => {
    throw new Error(NOT_OURS);
  });
}

export async function signIn(server: string, email: string, password: string, fetch = browserFetch): Promise<string> {
  const body = await json(await call(fetch, server, "login", undefined, { email, password }));
  if (typeof body?.token !== "string") throw new Error(NOT_OURS);
  return body.token;
}

/** Ends the session on the server. An unreachable server does not stop signing out: the session ends there by itself. */
export async function signOut(server: string, token: string, fetch = browserFetch): Promise<void> {
  let res: Response;
  try {
    res = await call(fetch, server, "logout", token);
  } catch (e) {
    if (e instanceof Offline) return;
    throw e;
  }
  if (!res.ok && res.status !== 401) throw new Error(await refusal(res));
}

export async function whoAmI(server: string, token: string, fetch = browserFetch): Promise<Me> {
  const res = await call(fetch, server, "me", token);
  if (res.status === 401) throw new SignedOut("You are signed out.");
  const me = await json(res);
  if (!me?.user || !Array.isArray(me.teams)) throw new Error(NOT_OURS);
  return me;
}

/** Sets the password through an invite or reset link. */
export async function useLink(server: string, token: string, password: string, fetch = browserFetch): Promise<void> {
  const res = await call(fetch, server, `links/${encodeURIComponent(token)}`, undefined, { password });
  if (!res.ok) throw new Error(await refusal(res));
}

/** The invite or reset link in the page's address, as the server's commands print it. */
export function linkFrom(hash: string): { kind: "invite" | "reset"; token: string } | null {
  const found = /^#(invite|reset)=([\w-]+)$/.exec(hash);
  return found && { kind: found[1] as "invite" | "reset", token: found[2] };
}
