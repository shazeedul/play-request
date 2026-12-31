# Team Workspaces and Management Screens Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Teams with workspaces that only invited people can see, managed from the web and desktop apps.

**Architecture:** A second migration turns team roles into owner/member and adds workspaces with their own members. The server gains JSON routes for teams, workspaces and accounts; the app gains one full page, "Manage teams", over them.

**Tech Stack:** Rust (axum, sqlx), MySQL 8 / MariaDB; React 19 + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-30-team-sync-design.md` ("Teams and workspaces", order of work item 2)

## Global Constraints

- pnpm only. No new dependencies. No two file names differ only by case. Web and desktop behave the same.
- Server code runs on MySQL 8 and MariaDB. Never edit `0001_accounts.sql`: real databases have run it.
- Never read, print or commit `server/.env`. Server tests: `pnpm test:server`.
- Team roles: `owner`, `member`. Workspace roles: `editor`, `viewer`.
- Every permission is checked by the server on every request.
- Something the caller may not see answers 404 `Not found.`, the same as something that does not exist. Something they see but may not change answers 403 `You are not allowed to do that.`
- A team needs an owner: 409 `A team needs an owner.` A personal team is never listed, renamed, deleted or shared: 404.
- Names are trimmed, 1 to 100 characters; a workspace name is unique in its team, ignoring case.
- Errors are `{"error": "<message>"}`. Signing in stays optional.

## Review Focus

- A member who guesses another workspace's id gets 404, and its name appears in no answer.
- A removed member, or one removed from a workspace, loses it on the very next request.
- The last owner cannot leave or be demoted, also when two requests arrive together.
- The desktop app can send PATCH, PUT and DELETE (CORS allows them).
- A team or workspace deleted elsewhere: the open page says it is gone and reloads the list, without crashing.

---

### Task 1: Schema and permissions for teams and workspaces

**Files:** Create `server/migrations/0002_workspaces.sql`, `server/src/workspaces.rs`, `server/tests/workspaces.rs`. Modify `server/src/teams.rs`, `server/src/lib.rs`, `server/tests/teams.rs`, `server/README.md` (role names, run `migrate` after upgrading).

**Interfaces:**
- Schema: `members.role ENUM('owner','member')` (existing `editor`/`viewer` rows become `member`); `workspaces(id, team_id, name, UNIQUE(team_id, name), UNIQUE(id, team_id))`; `workspace_members(workspace_id, team_id, user_id, role ENUM('editor','viewer'), PK(workspace_id,user_id))` with cascading foreign keys to `workspaces(id, team_id)` and `members(team_id, user_id)`, so leaving a team removes the workspace access.
- Produces: `teams::Role { Owner, Member }`; `teams::WorkspaceRole { Editor, Viewer }`.
- HTTP (all signed in, `sessions::User`):
  - `POST /api/teams {name}` → 201 `{id}`
  - `GET /api/teams/{id}` → `{id, name, role, members: [{userId, email, role}], workspaces: [{id, name, role, members: [{userId, email, role}]}]}`. An owner gets all members and all workspaces, with `workspaces[].role = "editor"`. A member gets their own workspaces only, and in `members` only the owners, themselves and the people in those workspaces.
  - `PATCH /api/teams/{id} {name}`, `DELETE /api/teams/{id}` → 204 (owner)
  - `PUT /api/teams/{id}/members {email, role}` → 204 (owner; adds or changes); `DELETE /api/teams/{id}/members/{userId}` → 204 (owner, or oneself)
  - `POST /api/teams/{id}/workspaces {name}` → 201 `{id}` (owner)
  - `PATCH /api/workspaces/{id} {name}`, `DELETE /api/workspaces/{id}` → 204 (owner of its team)
  - `PUT /api/workspaces/{id}/members {email, role}` → 204 (owner; also adds the person to the team as `member` when new, never lowers an owner); `DELETE /api/workspaces/{id}/members/{userId}` → 204 (owner, or oneself)
  - An email without an account, or disabled: 404 `No account has that email. Ask an admin to invite them.`
- Command line: `team add <id> <email> <owner|member>`.

- [ ] Write failing tests over HTTP: `creating_a_team_makes_you_owner`, `a_member_sees_only_their_workspaces` (other ids 404, other names absent from the body), `inviting_into_a_workspace_adds_the_member_to_the_team`, `only_an_owner_changes_things` (403), `outsiders_get_404`, `removal_takes_effect_at_once` (team and workspace), `the_last_owner_cannot_leave_or_be_demoted` (including concurrent), `a_personal_team_is_untouchable`, `workspace_names_are_unique_ignoring_case` (409 `That name is already used.`), `old_roles_become_member`.
- [ ] Run; expect failures. Implement; lock the team row before counting owners, as `teams.rs` does now. Run; expect all passed. Commit.

### Task 2: Account administration over HTTP, and CORS

**Files:** Create `server/src/people.rs`, `server/tests/people.rs`. Modify `server/src/lib.rs`, `server/src/accounts.rs` (reuse `invite`, `reset`, `set_disabled`), `server/tests/web.rs`.

**Interfaces:**
- Admin only (others 403): `GET /api/admin/users` → `[{id, email, isAdmin, disabled, invited}]` (`invited`: no password yet); `POST /api/admin/users {email}` → 201 `{link}`; `POST /api/admin/users/{id}/reset` → `{link}`; `PATCH /api/admin/users/{id} {disabled}` → 204; disabling oneself is 409 `You can't disable yourself.`
- Links are `<PUBLIC_URL>/#invite=<token>` and `#reset=<token>`, the same text the commands print.
- CORS also allows `PUT`, `PATCH`, `DELETE`.

- [ ] Write failing tests: `only_an_admin_reaches_people`, `an_invite_link_from_the_app_sets_a_password`, `disabling_ends_the_session_at_once`, `an_admin_cannot_disable_themself`, `preflight_allows_the_new_methods`.
- [ ] Run; expect failures. Implement. Run; expect all passed. Commit.

### Task 3: The app's calls

**Files:** Create `src/teams.ts`, `src/teams.test.ts`. Modify `src/account.ts` (let `call` take a method; export what `teams.ts` needs), `src/account.test.ts`.

**Interfaces:**
- Consumes: the routes of Tasks 1 and 2; `keptSession`.
- Produces: types `TeamDetail`, `Person`; `class Gone extends Error` (404); functions `createTeam, getTeam, renameTeam, deleteTeam, setTeamMember, removeTeamMember, createWorkspace, renameWorkspace, deleteWorkspace, setWorkspaceMember, removeWorkspaceMember, listPeople, invitePerson, resetPerson, setPersonDisabled`, each `(server, token, …, fetch?)`. `SignedOut`, `Offline`, redirects and the 10 s limit as in `account.ts`.
- `Me.teams[].role` becomes `"owner" | "member"`.

- [ ] Write failing tests with a fake fetch: method, path and body of each call; 401 → `SignedOut`; 404 → `Gone`; a 403 carries the server's words.
- [ ] Run `node --test src/teams.test.ts`; expect failure. Implement. Run; expect passed. Commit.

### Task 4: The "Manage teams" page

**Files:** Create `src/TeamsPanel.tsx`, `src/PeoplePanel.tsx`. Modify `src/AccountPanel.tsx` (button **Manage teams** when signed in), `src/App.tsx` (a main view like Proxy & certificates, closed by `closeViews`), `src/App.css`.

**Interfaces:**
- Consumes: Task 3 and `keptSession`.
- Left: your teams with your role, **New team**. Right: team name (owner: **Rename**, **Delete**), **Members** (email, role, **Remove**, **Add member**), **Workspaces** (name, your role, its people with role and **Remove**; owner: **New workspace**, **Invite** = email + Editor/Viewer, **Rename**, **Delete**). A member sees lists only, plus **Leave team**.
- Admin also gets **People**: list, **Invite person**, **Reset password**, **Disable**/**Enable**; a link is shown with **Copy** and the words "Send this link yourself. It works once, for 7 days."
- Delete and Remove ask for confirmation first. Server errors are shown as written. `Offline` → "The server cannot be reached." ; `SignedOut` → the page closes and Account shows the sign-in form; `Gone` → "It is no longer there." and the list reloads. Buttons are disabled while a request runs.

- [ ] Write the components; put any non-trivial decision in `src/teams.ts` with a test.
- [ ] Run `pnpm build` and `pnpm build:web` (outDir on C:); expect no errors.
- [ ] By hand on web and desktop (separate app identifier): User A creates a team, Workspace A and Workspace B, invites User B into A only; User B sees A and not B. Commit.
