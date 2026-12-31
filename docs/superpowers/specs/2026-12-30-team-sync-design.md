# Accounts, teams and sync

Design, 2026-12-30. Step 1 (accounts) is built and merged into master; the other steps are not built.

## Why

A team that uses play-request passes export files around. Its members should sign in, share workspaces, and see the same
collections and environments in the web app and the desktop app.

The server is run by one company, for its own people. It does not separate several companies from each other.

## Goals

- Sign in with a company account, from the web app and the desktop app.
- Teams with members and roles. A team holds workspaces; a workspace holds collections and environments.
- The same data on every signed-in device. Work offline and catch up later.
- Nothing is overwritten silently: two changes to one item show both, and the user picks.
- Signing in is optional. Without it the app works exactly as today.

## Not in the first version

Comments, forking and merge requests, live co-editing, company single sign-on, email sending, billing, a public sign-up,
sync from the command line, sharing of history, cookies, open tabs, globals, theme or network settings.

It is a failure if sync loses work, if a teammate's secret reaches the server without its owner choosing that, or if the
app stops working without the server.

## Constraints

- The server is written in Rust and keeps its data in MySQL.
- Web and desktop behave the same (project rule). The sync logic is TypeScript and runs in both, through `src/host.ts`.
- Collections stay plain files (`<name>.req.json`, `folder.json`). The server stores their text as it is.
- pnpm only for the JavaScript side.

## Approaches

| Way | For | Against |
|---|---|---|
| Laravel server | Accounts and invites come ready-made | PHP to host; a second language in the repository |
| **Rust server (chosen)** | One program; a language the project uses | Accounts and passwords are written here |
| The company's Git server as the sync | Least to build; accounts exist | Poor on the web; not the account system asked for |

Chosen by the owner: Rust, with MySQL (in place of the SQLite first proposed). Hosting Supabase was set aside as many
services for a small job.

## The parts

### Server (`server/`, its own Cargo package, not part of the desktop app)

- HTTP with `axum`, MySQL 8 with `sqlx` and migrations, passwords with `argon2` (argon2id).
- Configured by environment variables: database URL, listen address, allowed web origins.
- Serves the built web app too, so the usual deployment has one address and no cross-origin setup.
- Runs behind the company's HTTPS proxy. The clients refuse a server address that isn't `https://`, except `localhost`.
- Commands: `migrate`, `admin create <email>`, `serve`.

### Accounts

- Email and password (at least 12 characters). No public sign-up.
- The first admin is made on the server's command line. Admins create invite links and password reset links, and pass
  them on themselves; a link works once and expires after 7 days.
- Signing in gives a random token, kept hashed on the server, valid for 30 days of use; "sign out" and an admin's
  "disable user" end it. Repeated wrong passwords slow down and then block sign-in for a while.
- The desktop app keeps the token in the OS keychain (as `vault.rs` does for its key); the web app in browser storage.

### Teams and workspaces

Changed 2026-12-31 by the owner: access is given per workspace, not per team.

- A team is a named list of members, each an **owner** or a **member**. Anyone signed in creates a team and becomes
  its owner, as in Postman. A team always has an owner.
- A workspace belongs to one team and has its own **editors** and **viewers**. Being a team member opens no workspace.
- Team owners create, rename and delete workspaces, add and remove people, and see every workspace of their team.
- A member sees only the workspaces they were added to, not even the names of the others, and may leave the team.
- Owners add people who already have an account. Only an admin creates accounts (invite link), makes reset links, and
  disables or enables an account, in the app or on the server's command line.
- Every user also has a personal workspace (comes with sync).
- The server checks all of this on every request. The app's greyed-out buttons are not the protection.

### What is synced

- Collections: each request file and `folder.json`, as text.
- Environments: name and variables. Each workspace has its own list.
- Saved examples, with their response headers and bodies, as part of the request file (the owner's choice; see Secrets).
- Each item shows who changed it last and when.
- Not synced: files that a binary or form-data body points to (they are paths on one computer).

### Secrets

- A secret variable (the ones the app already encrypts) is sent with its name and an empty value. Each person types
  their own, and it stays on their device; a pull never clears it. "Secret" is decided by the name, so a variable like
  `AUTH_URL` counts too; each variable has a "Share with team" switch, off by default.
- A request file with a password, key or token typed into it (what `secrets.ts` already detects) is not uploaded. The
  app lists it and says to move the value into a variable. The user can choose "Upload anyway" for that file; it asks
  again when what was detected changes. Meanwhile teammates keep the last uploaded copy, and the app says so.
- The same detection looks at example response headers (`Set-Cookie`, `Authorization`) and at known secret shapes in
  example bodies.
- The detection is a guess from names and shapes, so a secret can slip past it. The app says so where sync is set up.

### Sync

- Every item has a version number; a deleted item stays as a marker. Each workspace has a counter that grows with every
  change.
- Pull: "give me the changes after counter N". Push: "here is item X, based on version V". If the server has a newer
  version it refuses and returns its copy.
- The app remembers, for each item, the version and a fingerprint of the text it last synced, so it can tell local
  changes from remote ones.
- Changed on both sides: the app shows both and the user keeps theirs or the team's. Nothing is merged by itself.
  A rename is a delete and a new item.
- It runs when a workspace is opened, a few seconds after a save, every 30 seconds while open, and from a "Sync now"
  button. A small mark shows synced, waiting, offline or conflict.
- Names follow the existing rules and are unique ignoring case, so a workspace works on Windows and macOS.

### Where a synced collection lives

- Desktop: a folder under the app's data folder, or one the user picks. Git can still be used on it.
- Web: browser storage.
- Removing a synced collection from the app only unlinks it on that device. Deleting it for the team is a separate
  action for owners, with a confirmation.

### Data already on the device

On first sign-in the collections and environments on the device are uploaded to the user's personal workspace, under the
rules above. The sign-in screen says so, including that saved examples go with them. Collections stay where they are on
disk and become synced. Moving or copying one into a team workspace is a separate action.

### Leaving a team or being disabled

At the next sync the device deletes its copies of that team's workspaces. Changes not yet uploaded are first saved as
a local collection. The personal workspace of a disabled user stays on the device as local collections, so nothing that
was theirs before signing in is lost. Signing out keeps the files and stops syncing. Signing in as another person does
not upload the previous person's synced collections. What was already copied or exported can't be taken back.

### History

The server keeps the old version of every changed or deleted item. Owners see the list in the app and restore one, which
makes a new version.

## Order of work

Each step gets its own plan and works on its own.

1. Server with accounts, teams and roles; sign in and out from web and desktop.
2. Workspaces and who can open them, with the screens for teams, members and accounts.
3. Collection sync into those workspaces, with offline, conflicts, history and restore.
4. Environment sync with the secrets rules.

## Done when

Two people on different machines, one on web and one on desktop, share a workspace: each sees the other's saved change,
an edit made offline arrives after reconnecting, a clash shows both versions, a viewer can't change anything (checked
against the server, not only the screen), an owner restores a deleted request, a removed member's device drops the team's
copies, and no value of a secret variable (with sharing off) is found in the MySQL database.

## Left to the builder

Table layout, endpoint names, screen layout, the exact slow-down for wrong passwords, and size limits.

## For the company to provide later

A machine to run the server, a MySQL database, and a domain with HTTPS. Backups are the MySQL backups.
