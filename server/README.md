# Play Request server

The company server: accounts, teams and roles, and sign in and out for the web and desktop apps. It can serve the web
app too, so one address does both. Syncing collections and environments is not built yet (see
[the design](../docs/superpowers/specs/2026-12-30-team-sync-design.md)).

**Databases:** it is developed on MariaDB 12.3. The server tests also pass on MySQL 8, where the
[Server workflow](../.github/workflows/server.yml) runs them.

## Build

Needs Rust 1.94 or newer, and Node 22.18+ with pnpm for the web app. From the top of the repository:

```sh
pnpm install
pnpm build:web                                              # the web app, into dist-web/
cargo build --release --manifest-path server/Cargo.toml     # server/target/release/play-request-server
```

The program carries its database schema inside it. To deploy, copy the program and the `dist-web` folder.

## Database

As the database's administrator, with a password of your own in place of `CHANGE_ME`:

```sql
CREATE DATABASE `play-request` CHARACTER SET utf8mb4;
CREATE USER 'play'@'localhost' IDENTIFIED BY 'CHANGE_ME';
GRANT ALL PRIVILEGES ON `play-request`.* TO 'play'@'localhost';
```

- **The password goes inside an address**, so use only letters and digits, or percent-encode the other characters
  (`@` is `%40`, `#` is `%23`, `/` is `%2F`, `:` is `%3A`, `%` is `%25`).
- **Use a password account.** A MariaDB account that signs in through Windows (`auth_gssapi_client`) does not work.
- On MySQL 8, keep TLS on (it is by default): its usual password sign-in needs it over the network.

## Variables

Set these in the environment. **The program does not read `server/.env`** or any other file, so `DATABASE_URL` has to be
in the environment of every command below (a service's settings, or your shell). `PUBLIC_URL` has to be there too for
`serve` and for every `admin` command: without it, the invite and reset links they print start with
`http://localhost:8787`, and a warning says so. The links that admins make in the app start with the server's
`PUBLIC_URL` too: without it they point at `localhost`, and the app shows no warning.

| Variable | Default | What it is |
|---|---|---|
| `DATABASE_URL` | none, required | `mysql://user:password@host:3306/play-request` (`mysql://` for MariaDB too) |
| `LISTEN` | `127.0.0.1:8787` | The address and port to listen on |
| `PUBLIC_URL` | `http://localhost:8787` | Where people reach the server. Invite and reset links start with it |
| `WEB_DIR` | none | The built web app (`dist-web`), served at `/`. A relative path starts where the program is started |
| `ALLOWED_ORIGINS` | none | Other web pages that may call the API from a browser, separated by commas |

```sh
export DATABASE_URL='mysql://play:CHANGE_ME@localhost:3306/play-request'
export PUBLIC_URL='https://play.example.com'
export WEB_DIR='/srv/play-request/dist-web'
```

In PowerShell: `$env:DATABASE_URL = 'mysql://…'`. Keep a real password out of shell history and out of Git.

`PUBLIC_URL` is a scheme and host (and port), with no path: the server has to be at the top of its address. It has to
start with `http://` or `https://`, or `serve` and `admin` stop with an error.

`ALLOWED_ORIGINS` is usually empty. The desktop app is always allowed, and the web app that this server serves needs no
permission. An entry is an origin such as `https://other.example.com`; `*` is ignored. To try the apps from the source
(`pnpm tauri dev`, or `pnpm exec vite --mode web`), add `http://localhost:1420`.

Invite and reset links open a page of the web app, which sends the new password to the address it was loaded from. So
they work only where this server (with `WEB_DIR` set) serves that page.

## Upgrading

Stop the server, [back up the database](#backups), replace the program, run `play-request-server migrate`, then
`serve`. The workspaces upgrade turns the old `editor` and `viewer` team roles into `member`.

**If `migrate` fails part-way**, the changes it had made stay: MariaDB and MySQL cannot undo a change to a table. The
next `migrate` then stops with `migration 2 is partially applied` (2 is the workspaces upgrade). Do not only remove
that row from `_sqlx_migrations`: the upgrade would start over on tables it has already changed. Put the database back
from the backup instead. It has to be empty first, or the tables the upgrade made stay behind. **This deletes everything
in it, so check that you have the backup.** As the database's administrator:

```sql
DROP DATABASE `play-request`;
CREATE DATABASE `play-request` CHARACTER SET utf8mb4;
```

Restore the backup, fix what made `migrate` fail, and run it again.

## First start

```sh
play-request-server migrate                          # creates the tables; run it again after every upgrade
play-request-server admin create you@example.com     # the first admin: prints an invite link
play-request-server serve
```

Open the printed link in a browser and set a password (12 to 128 characters). Then sign in under **Account** in the web
or desktop app, with the server's address. The app takes `https://` addresses only, except `localhost`, `127.0.0.1` and
`[::1]`.

## People

There is no public sign-up and no email is sent: the commands print a link, and you pass it on yourself. A link works
once and expires after 7 days. If an invite runs out unused, send a `reset` link: the account already exists.

```sh
play-request-server admin invite someone@example.com     # a new account: prints the invite link
play-request-server admin reset someone@example.com      # prints a link that sets a new password
play-request-server admin disable someone@example.com    # ends their sessions at once, and spends unused links
play-request-server admin enable someone@example.com
```

**If an account is stolen, disable it first.** A reset alone leaves its open sessions working until the link is used.
Disable it, and when the person is ready, enable it and send a `reset` link: the links made before no longer work.

A session ends after 30 days without use. Five wrong passwords lock an account for 15 minutes; a reset link lifts the
lock.

## Teams

Everyone has a personal team of their own. Anyone signed in can make another team, in the web or desktop app under
**Manage teams** or over the API, and its owners manage its members and workspaces. Being in a team opens no workspace:
an owner adds people to each one, as editor or viewer. Teams can also be made here:

```sh
play-request-server team create "Payments" owner@example.com   # prints the team's number
play-request-server team add 7 someone@example.com member      # owner or member; also changes a role
play-request-server team remove 7 someone@example.com
play-request-server team list                                  # number and name
```

A team always keeps at least one owner.

## HTTPS

The server speaks plain HTTP. Keep it on `127.0.0.1` and put the company's HTTPS proxy in front of it. With nginx:

```nginx
server {
    listen 443 ssl;
    server_name play.example.com;
    ssl_certificate     /etc/ssl/play.example.com.crt;
    ssl_certificate_key /etc/ssl/play.example.com.key;

    location / {
        proxy_pass http://127.0.0.1:8787;
    }

    # The address of this call holds an invite or reset token: keep it out of the log.
    location /api/links/ {
        access_log off;
        proxy_pass http://127.0.0.1:8787;
    }
}
```

`access_log off` does not cover nginx's `error_log`. When the server can't be reached or answers badly, nginx writes the
request line there, link token included. Restrict who can read the error log. A link whose call failed may still
work: send the person a `reset` link, because setting a password with it spends every older link.

The server limits wrong passwords for each account, not for each caller. If it is reachable from outside the company, add
a request limit for `/api/` at the proxy.

## Backups

Everything the server keeps is in the database, so back up the database:

```sh
mariadb-dump --single-transaction --no-tablespaces -u play -p play-request > play-request.sql   # mysqldump on MySQL
mariadb -u play -p play-request < play-request.sql                             # restore into the empty database
```

A backup holds email addresses and password and token hashes: protect it like the database. Restoring an old one also
brings back its state: an account disabled since then can sign in again, so disable it again.

## Tests

```sh
pnpm test:server
```

The tests need `DATABASE_URL` for a user that may create databases, because each test makes its own. They read it from
the environment or from `server/.env` (not committed). Use a development database server for this, never the one with
real accounts.
