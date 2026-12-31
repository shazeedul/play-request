import { test } from "node:test";
import assert from "node:assert/strict";
import { Offline, SignedOut } from "./account.ts";
import {
  changeThenRead,
  confirmClick,
  createTeam,
  createWorkspace,
  deleteTeam,
  deleteWorkspace,
  getTeam,
  Gone,
  invitePerson,
  listPeople,
  problem,
  removeTeamMember,
  removeWorkspaceMember,
  renameTeam,
  renameWorkspace,
  resetPerson,
  setPersonDisabled,
  setTeamMember,
  setWorkspaceMember,
  shownRole,
} from "./teams.ts";

const server = "https://api.example.com";

/** A fetch that gives one answer and keeps what it was asked. */
function answers(status: number, body?: unknown) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fake: typeof fetch = async (input, init) => {
    asked.push({ url: String(input), init: init ?? {} });
    const text = typeof body === "string" ? body : body === undefined ? null : JSON.stringify(body);
    return new Response(text, { status });
  };
  return { fake, asked };
}

const team = {
  id: 3,
  name: "Core",
  role: "owner",
  members: [{ userId: 1, email: "a@b.c", role: "owner" }],
  workspaces: [{ id: 4, name: "A", role: "editor", members: [{ userId: 2, email: "d@e.f", role: "viewer" }] }],
};
const people = [{ id: 1, email: "a@b.c", isAdmin: true, disabled: false, invited: false }];

type Case = {
  name: string;
  run: (send: typeof fetch) => Promise<unknown>;
  status: number;
  answer?: unknown;
  method: string;
  path: string;
  body?: object;
  gives?: unknown;
};

const calls: Case[] = [
  { name: "createTeam", run: (f) => createTeam(server, "t1", "Core", f), status: 201, answer: { id: 3 }, method: "POST", path: "teams", body: { name: "Core" }, gives: 3 },
  { name: "getTeam", run: (f) => getTeam(server, "t1", 3, f), status: 200, answer: team, method: "GET", path: "teams/3", gives: team },
  { name: "renameTeam", run: (f) => renameTeam(server, "t1", 3, "New", f), status: 204, method: "PATCH", path: "teams/3", body: { name: "New" } },
  { name: "deleteTeam", run: (f) => deleteTeam(server, "t1", 3, f), status: 204, method: "DELETE", path: "teams/3" },
  { name: "setTeamMember", run: (f) => setTeamMember(server, "t1", 3, "d@e.f", "member", f), status: 204, method: "PUT", path: "teams/3/members", body: { email: "d@e.f", role: "member" } },
  { name: "removeTeamMember", run: (f) => removeTeamMember(server, "t1", 3, 2, f), status: 204, method: "DELETE", path: "teams/3/members/2" },
  { name: "createWorkspace", run: (f) => createWorkspace(server, "t1", 3, "A", f), status: 201, answer: { id: 4 }, method: "POST", path: "teams/3/workspaces", body: { name: "A" }, gives: 4 },
  { name: "renameWorkspace", run: (f) => renameWorkspace(server, "t1", 4, "B", f), status: 204, method: "PATCH", path: "workspaces/4", body: { name: "B" } },
  { name: "deleteWorkspace", run: (f) => deleteWorkspace(server, "t1", 4, f), status: 204, method: "DELETE", path: "workspaces/4" },
  { name: "setWorkspaceMember", run: (f) => setWorkspaceMember(server, "t1", 4, "d@e.f", "viewer", f), status: 204, method: "PUT", path: "workspaces/4/members", body: { email: "d@e.f", role: "viewer" } },
  { name: "removeWorkspaceMember", run: (f) => removeWorkspaceMember(server, "t1", 4, 2, f), status: 204, method: "DELETE", path: "workspaces/4/members/2" },
  { name: "listPeople", run: (f) => listPeople(server, "t1", f), status: 200, answer: people, method: "GET", path: "admin/users", gives: people },
  { name: "invitePerson", run: (f) => invitePerson(server, "t1", "d@e.f", f), status: 201, answer: { link: "https://x/#invite=1" }, method: "POST", path: "admin/users", body: { email: "d@e.f" }, gives: "https://x/#invite=1" },
  { name: "resetPerson", run: (f) => resetPerson(server, "t1", 2, f), status: 200, answer: { link: "https://x/#reset=1" }, method: "POST", path: "admin/users/2/reset", gives: "https://x/#reset=1" },
  { name: "setPersonDisabled", run: (f) => setPersonDisabled(server, "t1", 2, true, f), status: 204, method: "PATCH", path: "admin/users/2", body: { disabled: true } },
];

for (const c of calls) {
  test(`${c.name} sends ${c.method} ${c.path}`, async () => {
    const { fake, asked } = answers(c.status, c.answer);
    assert.deepEqual(await c.run(fake), c.gives);
    assert.equal(asked.length, 1);
    const { url, init } = asked[0];
    assert.equal(url, `${server}/api/${c.path}`);
    assert.equal(init.method, c.method);
    const headers = new Headers(init.headers);
    assert.equal(headers.get("authorization"), "Bearer t1");
    assert.equal(headers.get("content-type"), c.body ? "application/json" : null);
    assert.deepEqual(init.body === undefined ? undefined : JSON.parse(init.body as string), c.body);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal);
  });

  test(`${c.name} tells a dead session, a thing that is gone and a refusal apart`, async () => {
    await assert.rejects(c.run(answers(401, { error: "Sign in." }).fake), SignedOut);
    await assert.rejects(c.run(answers(404, { error: "Not found." }).fake), (e) => e instanceof Gone && e.name === "Gone");
    await assert.rejects(c.run(answers(403, { error: "You are not allowed to do that." }).fake), { name: "Error", message: "You are not allowed to do that." });
    await assert.rejects(c.run(answers(503).fake), Offline);
  });

  test(`${c.name} names an answer that is not the server's`, async () => {
    await assert.rejects(c.run(answers(200, "<!doctype html>").fake), /like a Play Request server/);
  });
}

test("a 404 keeps the server's words", async () => {
  const unknown = answers(404, { error: "No account has that email. Ask an admin to invite them." });
  await assert.rejects(setTeamMember(server, "t1", 3, "x@y.z", "member", unknown.fake), {
    name: "Gone",
    message: "No account has that email. Ask an admin to invite them.",
  });
});

test("a problem is said in the words the page shows", () => {
  assert.deepEqual(problem(new SignedOut("You are signed out.")), { signedOut: true });
  assert.deepEqual(problem(new Offline("The server is not working right now (500).")), { message: "The server cannot be reached.", gone: false });
  assert.deepEqual(problem(new Gone("Not found.")), { message: "It is no longer there.", gone: true });
  const noAccount = "No account has that email. Ask an admin to invite them.";
  assert.deepEqual(problem(new Gone(noAccount)), { message: noAccount, gone: false });
  assert.deepEqual(problem(new Error("A team needs an owner.")), { message: "A team needs an owner.", gone: false });
});

test("a team's owner is shown as Owner in a workspace, whatever their role there", () => {
  const members = [
    { userId: 1, email: "a@b.c", role: "owner" as const },
    { userId: 2, email: "d@e.f", role: "member" as const },
  ];
  assert.equal(shownRole({ userId: 1, role: "viewer" }, members), "Owner");
  assert.equal(shownRole({ userId: 2, role: "viewer" }, members), "Viewer");
  assert.equal(shownRole({ userId: 2, role: "editor" }, members), "Editor");
});

/** Runs `changeThenRead` with steps that fail on demand, and keeps what happened. */
async function steps(fails: { change?: Error; read?: Error }, stay = true) {
  const done: string[] = [];
  const step = (name: string, error?: Error) => async () => {
    done.push(name);
    if (error) throw error;
  };
  const said: unknown[] = [];
  const ok = await changeThenRead(step("change", fails.change), step("read", fails.read), step("read if gone"), (e) => (said.push(e), stay));
  return { ok, done, said };
}

test("a failed read does not make a change that was made look failed", async () => {
  const read = new Error("read");
  assert.deepEqual(await steps({ read }), { ok: true, done: ["change", "read"], said: [read] });
});

test("a refused change is read again, and says it failed", async () => {
  const change = new Error("A team needs an owner.");
  assert.deepEqual(await steps({ change }), { ok: false, done: ["change", "read"], said: [change] });
});

test("when the page has to close, nothing is read", async () => {
  const change = new SignedOut("You are signed out.");
  assert.deepEqual(await steps({ change }, false), { ok: false, done: ["change"], said: [change] });
});

test("without a read of its own, only what is gone is read again", async () => {
  const done: string[] = [];
  const gone = async () => void done.push("read if gone");
  const fail = (error: Error) => async () => {
    throw error;
  };
  await changeThenRead(fail(new Error("no")), undefined, gone, () => true);
  assert.deepEqual(done, []);
  await changeThenRead(fail(new Gone("Not found.")), undefined, gone, () => true);
  assert.deepEqual(done, ["read if gone"]);
});

test("a button that asks again is not answered by a double click", () => {
  // `detail` counts the clicks in a row; a click from the keyboard has 0.
  assert.equal(confirmClick(false, 1), "arm");
  assert.equal(confirmClick(true, 2), "ignore");
  assert.equal(confirmClick(false, 2), "ignore");
  assert.equal(confirmClick(true, 1), "confirm");
  assert.equal(confirmClick(false, 0), "arm");
  assert.equal(confirmClick(true, 0), "confirm");
});
