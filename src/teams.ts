// Teams, workspaces and accounts on the company server. The server checks every permission itself.

import { browserFetch, call, json, Offline, refusal, SignedOut } from "./account.ts";

export type TeamRole = "owner" | "member";
export type WorkspaceRole = "editor" | "viewer";

type Member<Role> = { userId: number; email: string; role: Role };

/** A team as the caller may see it: an owner gets all of it, a member only their own workspaces and the people in them. */
export type TeamDetail = {
  id: number;
  name: string;
  role: TeamRole;
  members: Member<TeamRole>[];
  workspaces: { id: number; name: string; role: WorkspaceRole; members: Member<WorkspaceRole>[] }[];
};

/** An account, as an admin sees it. `invited` has no password yet. */
export type Person = { id: number; email: string; isAdmin: boolean; disabled: boolean; invited: boolean };

/** A 404: it was deleted, or the caller may no longer see it. The message is the server's, as it can say more. */
export class Gone extends Error {
  name = "Gone";
}

const NOT_OURS = "That address did not answer like a Play Request server.";

async function ask(send: typeof fetch, server: string, token: string, method: string, path: string, body?: object): Promise<Response> {
  const res = await call(send, server, path, token, body, method);
  if (res.status === 401) throw new SignedOut("You are signed out.");
  if (res.status === 404) throw new Gone(await refusal(res));
  return res;
}

/** A change that answers with nothing. */
async function change(send: typeof fetch, server: string, token: string, method: string, path: string, body?: object): Promise<void> {
  const res = await ask(send, server, token, method, path, body);
  if (res.status !== 204) throw new Error(res.ok ? NOT_OURS : await refusal(res));
}

/** An answer's JSON, refused when it is not what this route gives. */
async function answer(
  send: typeof fetch,
  server: string,
  token: string,
  method: string,
  path: string,
  ours: (body: any) => boolean,
  body?: object,
): Promise<any> {
  const got = await json(await ask(send, server, token, method, path, body));
  if (!ours(got)) throw new Error(NOT_OURS);
  return got;
}

const hasId = (body: any) => typeof body?.id === "number";
const hasLink = (body: any) => typeof body?.link === "string";

/** Gives the new team's number. */
export async function createTeam(server: string, token: string, name: string, fetch = browserFetch): Promise<number> {
  return (await answer(fetch, server, token, "POST", "teams", hasId, { name })).id;
}

export function getTeam(server: string, token: string, team: number, fetch = browserFetch): Promise<TeamDetail> {
  const ours = (body: any) => Array.isArray(body?.members) && Array.isArray(body.workspaces);
  return answer(fetch, server, token, "GET", `teams/${team}`, ours);
}

export function renameTeam(server: string, token: string, team: number, name: string, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "PATCH", `teams/${team}`, { name });
}

export function deleteTeam(server: string, token: string, team: number, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "DELETE", `teams/${team}`);
}

/** Adds a member, or changes the role of one. */
export function setTeamMember(server: string, token: string, team: number, email: string, role: TeamRole, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "PUT", `teams/${team}/members`, { email, role });
}

/** Removes a member; with the caller's own number, leaves the team. */
export function removeTeamMember(server: string, token: string, team: number, userId: number, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "DELETE", `teams/${team}/members/${userId}`);
}

/** Gives the new workspace's number. */
export async function createWorkspace(server: string, token: string, team: number, name: string, fetch = browserFetch): Promise<number> {
  return (await answer(fetch, server, token, "POST", `teams/${team}/workspaces`, hasId, { name })).id;
}

export function renameWorkspace(server: string, token: string, workspace: number, name: string, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "PATCH", `workspaces/${workspace}`, { name });
}

export function deleteWorkspace(server: string, token: string, workspace: number, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "DELETE", `workspaces/${workspace}`);
}

/** Adds a person to a workspace, or changes what they may do in it. */
export function setWorkspaceMember(
  server: string,
  token: string,
  workspace: number,
  email: string,
  role: WorkspaceRole,
  fetch = browserFetch,
): Promise<void> {
  return change(fetch, server, token, "PUT", `workspaces/${workspace}/members`, { email, role });
}

export function removeWorkspaceMember(server: string, token: string, workspace: number, userId: number, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "DELETE", `workspaces/${workspace}/members/${userId}`);
}

/** Every account. For admins, as are the three calls below. */
export function listPeople(server: string, token: string, fetch = browserFetch): Promise<Person[]> {
  return answer(fetch, server, token, "GET", "admin/users", Array.isArray);
}

/** Creates an account, and gives the link that sets its first password. */
export async function invitePerson(server: string, token: string, email: string, fetch = browserFetch): Promise<string> {
  return (await answer(fetch, server, token, "POST", "admin/users", hasLink, { email })).link;
}

/** Gives a link that sets a new password. */
export async function resetPerson(server: string, token: string, userId: number, fetch = browserFetch): Promise<string> {
  return (await answer(fetch, server, token, "POST", `admin/users/${userId}/reset`, hasLink)).link;
}

export function setPersonDisabled(server: string, token: string, userId: number, disabled: boolean, fetch = browserFetch): Promise<void> {
  return change(fetch, server, token, "PATCH", `admin/users/${userId}`, { disabled });
}

/** What a page shows for a failed call. `gone`: what it was showing may no longer exist, so its list is read again. */
export function problem(e: unknown): { signedOut: true } | { signedOut?: false; message: string; gone: boolean } {
  if (e instanceof SignedOut) return { signedOut: true };
  if (e instanceof Offline) return { message: "The server cannot be reached.", gone: false };
  // Other 404s say what is missing (such as no account with that email), and nothing on the page is gone.
  if (e instanceof Gone && e.message === "Not found.") return { message: "It is no longer there.", gone: true };
  return { message: e instanceof Error ? e.message : String(e), gone: false };
}

/**
 * Makes a change, then reads again what is shown, also after a refusal: it may have changed elsewhere. With no `read`,
 * only something gone is read again, by `readIfGone`. False when the change failed: a failed read leaves it made.
 * `failed` says what went wrong, and gives false when the page has to close.
 */
export async function changeThenRead(
  change: () => Promise<unknown>,
  read: (() => Promise<unknown>) | undefined,
  readIfGone: () => Promise<unknown>,
  failed: (e: unknown) => boolean,
): Promise<boolean> {
  let ok = true;
  try {
    await change();
  } catch (e) {
    ok = false;
    if (!failed(e)) return ok;
    const p = problem(e);
    if (!p.signedOut && p.gone) read ??= readIfGone;
  }
  await read?.().catch(failed);
  return ok;
}

/** What a click does on a button that asks again. `detail` counts clicks in a row: a double click is one answer, not two. */
export function confirmClick(armed: boolean, detail: number): "ignore" | "arm" | "confirm" {
  if (detail > 1) return "ignore";
  return armed ? "confirm" : "arm";
}

/** A workspace person's role as shown. A team owner always has full access, whatever their role in the workspace says. */
export function shownRole(person: { userId: number; role: WorkspaceRole }, team: TeamDetail["members"]): "Owner" | "Editor" | "Viewer" {
  if (team.some((m) => m.userId === person.userId && m.role === "owner")) return "Owner";
  return person.role === "editor" ? "Editor" : "Viewer";
}
