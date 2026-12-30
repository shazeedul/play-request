# Accounts and Teams (team sync, step 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A company server with accounts, teams and roles, and sign in and out from the web and desktop apps.

**Architecture:** A new Cargo package `server/` (axum + sqlx) answers a small JSON API and can serve the built web app. The app talks to it with `fetch` from TypeScript shared by web and desktop; only token storage goes through `src/host.ts`. Administration in this step is by commands on the server.

**Tech Stack:** Rust 2024, axum, sqlx (mysql), argon2, tower-http; MySQL 8 (MariaDB locally); React 19 + TypeScript.

**Spec:** `docs/superpowers/specs/2026-12-30-team-sync-design.md`

## Global Constraints

- pnpm only. `node --test` for TypeScript, `cargo test` for Rust.
- Server code must run on MySQL 8 and on MariaDB (this machine has MariaDB 12.3): no features of only one of them.
- Server tests need `DATABASE_URL` for a database user that may create databases. The owner sets it; never type or commit a database password.
- Passwords: 12 to 128 characters, argon2id. No public sign-up. No password on a command line.
- Invite and reset links work once and expire after 7 days. Sessions end after 30 days without use.
- Tokens: 32 random bytes; the server stores only their SHA-256.
- The app refuses a server address that isn't `https://`, except `localhost`, `127.0.0.1` and `[::1]`.
- Signing in is optional: nothing else in the app may depend on the server.
- Web and desktop behave the same. No two file names differ only by case.
- New dependencies are only those in Tech Stack, plus `serde`, `serde_json`, `tokio`, `sha2`, `getrandom`, `base64`, `tower`.
- Commit after a task only when the owner has said so; never push unasked.

## Review Focus

- An email typed with capitals or spaces signs in to the same account.
- The server is unreachable when the app starts: the app works, stays signed in and says it is offline.
- A server address with a trailing slash or a path, or without a scheme, is tidied or gets a clear message.
- An invite link that was used or has expired says so, and sets no password.
- A disabled user's open session stops working at once.

---

### Task 1: Server skeleton and schema

**Files:** Create `server/Cargo.toml`, `server/src/{main.rs,lib.rs,config.rs}`, `server/migrations/0001_accounts.sql`, `server/tests/health.rs`. Modify `.gitignore` (`server/target`), `package.json` (script `test:server`: `cargo test --manifest-path server/Cargo.toml`).

**Interfaces:**
- Produces: `pub fn app(state: AppState) -> axum::Router`; `pub struct AppState { pub db: sqlx::MySqlPool, pub config: Arc<Config> }`; `Config { listen: SocketAddr, public_url: String, web_dir: Option<PathBuf>, allowed_origins: Vec<String> }` read from `LISTEN` (default `127.0.0.1:8787`), `PUBLIC_URL` (default `http://localhost:8787`), `WEB_DIR`, `ALLOWED_ORIGINS` (comma separated); `DATABASE_URL` is required. Commands `migrate` and `serve`.
- Tables: `users(id, email unique, password_hash null, is_admin, disabled, failed_logins, locked_until)`, `links(token_hash pk, user_id, kind 'invite'|'reset', expires_at, used_at)`, `sessions(token_hash pk, user_id, last_used_at)`, `teams(id, name, personal_user_id null unique)`, `members(team_id, user_id, role 'owner'|'editor'|'viewer', pk(team_id,user_id))`.

- [ ] Ask the owner to set `DATABASE_URL`; check `cargo test` can reach it.
- [ ] Write the failing test with `#[sqlx::test]`: `health_answers_ok` asserts `GET /api/health` is 200 with body `{"ok":true}`.
- [ ] Run `pnpm test:server`; expect a compile failure.
- [ ] Add the package, migration, config and `app()`.
- [ ] Run `pnpm test:server`; expect 1 passed. Commit.

### Task 2: Accounts and one-time links

**Files:** Create `server/src/{accounts.rs,tokens.rs,admin.rs,error.rs}`, `server/tests/links.rs`, `server/tests/common/mod.rs`. Modify `lib.rs`, `main.rs`.

**Interfaces:**
- Produces: `tokens::new() -> (String /*token*/, String /*sha256 hex*/)`, `tokens::hash(&str) -> String`; `accounts::normalize_email(&str) -> Result<String, ApiError>`; `accounts::invite(db, email, is_admin) -> Result<String /*token*/, ApiError>` (creates the user and its personal team, where it is owner); `accounts::reset(db, email)`; `accounts::set_disabled(db, email, bool)`; `ApiError` turning into `{"error": "<message>"}` with its status.
- HTTP: `POST /api/links/{token}` `{password}` → 204; 404 `This link is not valid.`; 410 `This link was already used or has expired.`; 422 `Use a password of 12 to 128 characters.`
- Commands: `admin create <email>`, `admin invite <email>`, `admin reset <email>`, `admin disable <email>`, `admin enable <email>`. Invite and reset print `<PUBLIC_URL>/#invite=<token>` or `#reset=<token>`.

- [ ] Write failing tests: `a_link_sets_the_password_once` (204, then 410), `an_expired_link_is_refused` (410, `password_hash` still null), `a_short_password_is_refused_and_the_link_stays_usable` (422 then 204), `emails_are_one_account_whatever_the_case` (`invite(" A@X.test ")` then `reset("a@x.test")` finds it; a second invite is 409), `a_reset_ends_open_sessions`.
- [ ] Run; expect failures. Implement. Run; expect all passed. Commit.

### Task 3: Sign in, sign out, who am I

**Files:** Create `server/src/sessions.rs`, `server/tests/sessions.rs`. Modify `lib.rs`.

**Interfaces:**
- Produces: extractor `sessions::User { id: u64, email: String, is_admin: bool }` from `Authorization: Bearer <token>`, used by every later signed-in route.
- HTTP: `POST /api/login` `{email,password}` → 200 `{token, user:{id,email,isAdmin}}`; 401 `Wrong email or password.`; 429 `Too many attempts. Try again in 15 minutes.` after 5 wrong passwords in a row. `POST /api/logout` → 204. `GET /api/me` → 200 `{user, teams:[{id,name,role,personal}]}`.
- An unknown email gets the same 401 after a password check against a fixed dummy hash, so timing tells nothing.

- [ ] Write failing tests: `signing_in_gives_a_token_that_works_until_sign_out`, `wrong_password_and_unknown_email_answer_alike`, `five_wrong_passwords_lock_for_a_while` (the right password then gets 429; with `locked_until` moved into the past, 200), `a_disabled_user_loses_the_open_session`, `an_unused_session_expires_after_30_days`, `capitals_and_spaces_in_the_email_sign_in`, `me_lists_the_personal_team_as_owner`.
- [ ] Run; expect failures. Implement. Run; expect all passed. Commit.

### Task 4: Teams and roles

**Files:** Create `server/src/teams.rs`, `server/tests/teams.rs`. Modify `main.rs`.

**Interfaces:**
- Produces: `teams::create(db, name, owner_email) -> u64`; `teams::set_member(db, team_id, email, role: Role)`; `teams::remove_member(db, team_id, email)`; `pub enum Role { Owner, Editor, Viewer }`; `teams::role_of(db, team_id, user_id) -> Option<Role>` (step 2 checks it on every request).
- Commands: `team create <name> <owner-email>`, `team add <team-id> <email> <role>` (also changes a role), `team remove <team-id> <email>`, `team list`.

- [ ] Write failing tests: `me_shows_each_team_with_its_role`, `the_last_owner_cannot_be_removed_or_demoted` (409 `A team needs an owner.`), `a_personal_team_takes_no_other_members` (409), `a_removed_member_no_longer_sees_the_team`.
- [ ] Run; expect failures. Implement. Run; expect all passed. Commit.

### Task 5: Talking to the server from the app

**Files:** Create `src/account.ts`, `src/account.test.ts`.

**Interfaces:**
- Produces:
  - `serverUrl(typed: string): string` — the origin only; adds `https://` when no scheme; throws `Error` with a readable message for other schemes and for `http://` off this computer.
  - `type Me = { user: { id: number; email: string; isAdmin: boolean }; teams: { id: number; name: string; role: "owner" | "editor" | "viewer"; personal: boolean }[] }`
  - `signIn(server, email, password, fetch?): Promise<string /*token*/>`, `signOut(server, token, fetch?)`, `whoAmI(server, token, fetch?): Promise<Me>`, `useLink(server, token, password, fetch?)`
  - `class SignedOut extends Error` (a 401 from `whoAmI`), `class Offline extends Error` (fetch failed or 5xx); other answers throw `Error` with the server's `error` text.
  - `linkFrom(hash: string): { kind: "invite" | "reset"; token: string } | null`

- [ ] Write failing tests: `serverUrl("api.example.com/x/")` is `https://api.example.com`; `serverUrl("http://localhost:8787/")` is `http://localhost:8787`; `http://example.com` and `ftp://x` throw; `signOut` succeeds when the server is unreachable; `whoAmI` throws `SignedOut` on 401 and `Offline` when fetch rejects; `linkFrom("#invite=abc")` and `linkFrom("#x")`.
- [ ] Run `node --test src/account.test.ts`; expect failure. Implement. Run; expect passed. Commit.

### Task 6: Keeping the token

**Files:** Modify `src-tauri/src/vault.rs`, `src-tauri/src/lib.rs`, `src/host.ts`, `src/engine.ts`, `src/hostWeb.ts`, `src/hostAgent.ts`, `src/host.test.ts`, `src/hostWeb.test.ts`.

**Interfaces:**
- Produces on `Host`: `sessionToken(): Promise<string | null>`, `saveSessionToken(token: string | null): Promise<void>`.
- Desktop: commands `session_token` and `save_session_token(token: Option<String>)`, keyring entry `session` under the app's identifier; `None` deletes it. Web, with or without the agent: `localStorage["session"]` (never the agent's keychain: the token belongs to this browser).

- [ ] Write failing tests: Rust `a_session_token_is_saved_read_and_removed`; TypeScript: the two commands and argument names in `host.test.ts`; in `hostWeb.test.ts` a save, read and `null` round trip.
- [ ] Run `pnpm test`; expect failures. Implement. Run; expect passed. Commit.

### Task 7: Account panel

**Files:** Create `src/AccountPanel.tsx`, `src/LinkPanel.tsx`. Modify `src/App.tsx` (in `extra`, next to the Proxy button), `src/App.css` if needed.

**Interfaces:**
- Consumes: Task 5 and Task 6 names.
- Server address is kept in `localStorage["server"]`; it starts as `location.origin` when the web app is served over `https://` or from `localhost`, else empty.
- Panel "Account", closed by default: signed out → Server, Email, Password, **Sign in**; signed in → email, teams with roles, **Sign out**; `Offline` → "Offline. You are still signed in."; `SignedOut` → the token is dropped and the form returns. `whoAmI` runs at start and when the panel opens. The password is never stored.
- `LinkPanel` shows on web when `linkFrom(location.hash)` matches: one password field, **Set password**, then "Password set. Sign in under Account." and the hash is removed.

- [ ] Write the components.
- [ ] Run `pnpm build` and `pnpm build:web`; expect no errors.
- [ ] Check by hand against `serve` with a test account: invite link, sign in, reload, sign out; stop the server and reload (offline message, app usable). Desktop with a separate app identifier, as the project's smoke tests do. Commit.

### Task 8: Serving the web app, CI and docs

**Files:** Modify `server/src/lib.rs`. Create `server/tests/web.rs`, `server/README.md`, `.github/workflows/server.yml`. Modify `README.md`, `PROGRESS.md`.

**Interfaces:**
- `WEB_DIR` is served at `/`; unknown non-`/api` paths get `index.html`; unknown `/api` paths are 404.
- CORS allows `http://tauri.localhost`, `tauri://localhost` and `ALLOWED_ORIGINS`, with `Authorization` and `Content-Type`; no other origin.
- Workflow: on push to `server/**`, `ubuntu-latest` with a `mysql:8` service and a throwaway password set in the workflow, runs `cargo test --manifest-path server/Cargo.toml`.

- [ ] Write failing tests: `the_web_app_is_served_with_its_fallback`, `an_unknown_api_path_is_404`, `only_listed_origins_get_cors_headers`.
- [ ] Run; expect failures. Implement. Run; expect passed.
- [ ] `server/README.md`: database, variables, first admin, invite, teams, HTTPS proxy, backups. Add a short README section and the PROGRESS.md lines. Commit.
