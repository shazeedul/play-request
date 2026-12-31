# Play Request

Open-source, local-first API client (Tauri + Rust + React). See [SCOPE.md](SCOPE.md) for the feature plan, and
[DEVELOPING.md](DEVELOPING.md) for how to set up, run, build and test it.

## Installers

Push a tag like `v0.1.0` (or start **Desktop release** in the Actions tab): GitHub builds installers for Windows
(`.exe`, `.msi`), macOS (`.dmg`, Apple silicon and Intel) and Linux (`.AppImage`, `.deb`, `.rpm`). A tag makes a draft
release for you to publish. The builds aren't signed. `pnpm tauri build` makes the installers for the system you are on,
in `src-tauri/target/release/bundle/`.

## Run

Needs Node 22.18+ (for running the TypeScript tests), pnpm, and Rust with the Tauri prerequisites: https://tauri.app/start/prerequisites/

```sh
pnpm install
pnpm tauri dev   # run the app
pnpm test        # frontend + CLI + Rust tests
```

## Web version

The same app as a static site, with no server of its own:

```sh
pnpm build:web     # writes dist-web/, which can be hosted anywhere
pnpm preview:web   # try it at http://localhost:4173
```

On its own a browser limits it: requests go out with `fetch`, so only servers that allow cross-origin calls (CORS)
answer, a browser can't read files from a path, turn off the certificate check or show a redirect, and it can't listen
for a mock server or a sign-in. Collections are kept in the browser: export one to keep a copy (Export), and Import
brings it back. **The local agent removes every one of those limits.**

Without the agent the web app can still do these:

- **Real folders** (Chrome and Edge): **Open folder** works on a folder of this app's request files, the same files the
  desktop app uses. The browser asks for access again after a restart (**Allow access**). A folder renamed in the collection tree
  leaves its empty directory behind.
- **OAuth 2.0 authorization code:** register the callback address the Auth tab shows (`…/oauth-callback.html`) with the
  provider. The token call still needs the provider to allow browser calls (CORS).
- **Installing and offline use:** the browser can install it as an app, and after the first visit its pages open without
  a network. Sending still needs the server.

### The local agent

The agent is the desktop app's own engine (the Rust code that sends requests, reads files and folders, runs the mock
server and listens for the OAuth redirect) as a small program on your computer. Start it, paste the pairing code it
prints into **Local agent** (under **Settings** in the web app), and the web app does everything the desktop app does:

```sh
pnpm agent                 # prints a pairing code and listens on 127.0.0.1:47831
pnpm agent -- --port 5000  # another port (put the same one in the web app)
pnpm agent -- --new-code   # a new pairing code (the web app has to be paired again)
```

Without Rust, download it instead: the **Agent release** workflow (`.github/workflows/agent-release.yml`) builds it for
Windows, macOS and Linux when a tag like `agent-v0.1.0` is pushed, and publishes the three files as a GitHub release. The
same options work on the downloaded file (`play-request-agent --port 5000`).

If you already run the desktop app you don't need the second program: open **Settings** on the rail, then **Web app link**, press Turn on,
and paste the code it shows into the web app. It is off until you turn it on, and it comes back on when the app starts if
you left it on. The standalone agent and the desktop app share one pairing code, so you pair once whichever you use (only
one of them can listen on the port at a time).

Only your computer can reach it (it listens on 127.0.0.1 and checks the Host header), and only a page that has the
pairing code gets answers, so another website can't use it. The code is saved in your user folder, so you pair once. A
recent Chrome asks once whether the page may reach a program on your own computer; allow it. Keep the agent's window
open while you use the web app. To build it without `pnpm`: `cargo build --release --bin play-request-agent` in
`src-tauri/`.

## Company server

An optional server for a company's own accounts and teams. The web and desktop apps sign in to it under **Account**, and
it can serve the web app. Nothing else in the app needs it, and it does not sync collections yet. To set it up, see
[server/README.md](server/README.md).

## Command line

Runs a collection without the app, for CI (Node 22.18+). The collection is a folder in the app's format, a Postman
Collection v3 folder (the YAML files Postman keeps in Git), or a Postman collection `.json` file; the environment is
`key: value` lines, a Postman environment (`.json` or `.environment.yaml`), or a `.env` file.

It is on npm as [`play-request`](https://www.npmjs.com/package/play-request) and needs Node 22 or newer:

```sh
pnpm dlx play-request run ./my-collection -e ci.env -r cli,junit
```

From a copy of this repository:

```sh
pnpm cli run ./my-collection -e dev.env -d people.csv -r cli,junit --bail
pnpm cli run export.postman_collection.json -e prod.postman_environment.json
pnpm cli run "postman/collections/Shop API" -e postman/environments/local.environment.yaml
pnpm cli request "{{base}}/users" -e dev.env -i    # one request: status, headers, body
pnpm cli lint ./my-collection                      # files, JSON bodies and script syntax, without sending
pnpm cli run ./my-collection --proxy http://127.0.0.1:8080 --ssl-extra-ca-certs ca.pem
pnpm cli --help
```

The desktop installers carry the command line too, as one script in the app's `cli` folder. It needs Node 22 or newer;
nothing is added to your `PATH`.

| Installed from | Run |
|---|---|
| Windows `.exe` | `& "$env:LOCALAPPDATA\play-request\cli\play-request.cmd" --help` |
| Windows `.msi` | `& "$env:ProgramFiles\play-request\cli\play-request.cmd" --help` |
| macOS | `node /Applications/play-request.app/Contents/Resources/cli/play-request.mjs --help` |
| Linux `.deb`, `.rpm` | `node /usr/lib/play-request/cli/play-request.mjs --help` |

The command line has its own proxy and certificate options (it doesn't read the app's settings or `HTTP_PROXY`):
`--proxy` (`http://`, `socks5://`, `socks5h://`), `--no-proxy`, `--ssl-extra-ca-certs`, `--ssl-client-cert` and
`--ssl-client-key`.

`-r html` writes a results page (`--reporter-html-export` names it); the runner panel's **Save HTML report** writes the
same. It holds no response bodies or headers. Errors (a request or script that didn't work) are listed apart from failed
tests.

**Import** also takes an OpenAPI 3 description (JSON or YAML): one request per operation, in a folder per first tag, with
the server URL and any secrets as collection variables. Swagger 2.0 has to be converted first. The command line does not
read OpenAPI files; run the imported collection folder.

It also takes a HAR file (saved from a browser's network tab) and an Insomnia export (v4 JSON or v5 YAML). A HAR file
holds real cookies and tokens, so check the requests before sharing them. Insomnia sub-environments become environments here, and its template tags become dynamic variables or variables to
set (the import says which). Insomnia scripts are not imported.

**Auth** also offers **AWS Signature v4**, **OAuth 1.0** and **JWT bearer** (HS256, HS384, HS512). All are worked out just before the
request is sent. AWS signing can't cover a file or multipart body except for S3.

**Cookies** a response sets are stored and sent back to the same site (desktop app, local agent and command line; a
browser on its own keeps cookies itself). The response's Cookies tab lists and removes them.

**Live** on the rail (WebSocket / SSE) connects to `ws://`/`wss://` addresses or reads an event stream. An event stream's server has to allow the app (CORS).

**Git** next to a collection folder shows what changed in it and commits just those files, after pointing out anything
that looks like a secret typed into them. It needs `git` installed (desktop app or local agent).

**GraphQL** is a body type with a query and variables. **Load schema** asks the address for its schema, then suggests
fields under the query and lists what the schema says is wrong.

`await pm.execution.runRequest("folder/Name")` runs another saved request of the collection with its own scripts, and
the variables it sets are seen right after. It takes the request's name (Postman takes an id), up to three deep.

Scripts can `require` lodash, crypto-js, uuid, chai, ajv, cheerio, moment and xml2js.

**Export → HTML docs** on a collection writes one page listing its requests, headers, bodies and saved examples. Auth
and variable values are left out and secret-looking headers and query parameters are hidden, but bodies and example
responses are shown as they are, so read the page before sharing it.

[docs/github-action-example.yml](docs/github-action-example.yml) runs a collection in GitHub Actions.

## Importing

**Import file** takes Postman collections and environments (`.json`), a single `.environment.yaml`, a `.env` file, or a
collection exported from this app. **Import folder** takes a Postman Collection v3 folder: pick the collection's folder
(or the `postman/` folder with several collections and environments). It works the same on the desktop and in the browser.
Scripts and auth stay where they were: what the collection or a folder sets is kept in its `folder.json` and runs or
applies for the requests below it (scripts in Postman's order: collection, folder, request), and the requests that didn't
set their own auth say "Inherit from parent". Whatever can't be
imported (GraphQL bodies, some auth types) is listed in the summary.

## Proxy and certificates

**Proxy and certificates** under **Settings** sets a proxy (HTTP or SOCKS5), extra certificate authorities and a client
certificate (PEM files, the key without a passphrase) for every request from the desktop app or the local agent. They stay
on this computer and are never written into a collection. The web app without the agent uses the browser's and system's,
and the command line has no option for them yet.

## Side column

Each collection is a tree: its folders (closed until you open them), then its requests. A request's folder is what comes
before the `/` in its name (`users/Get user`). Click a collection's name to fold it away. Point at a folder for its
**new request** and **rename** buttons. The requests you had open come back after a restart (unsaved edits don't), and
**Theme** under **Settings** picks light, dark or the system's.

## Folder scripts

Under **Pre-request** and **Tests**, a request can also edit the script of its collection or of a folder above it. Those
run for every request below, the collection's first, each on its own, then the request's. They are kept in `folder.json`
(`preScript`, `testScript`). A Postman import puts
folder scripts here too.

**Add a snippet…** under a script editor appends a ready-made line or two (status check, set a variable, and so on).

## Params

The **Params** tab edits the URL's query parameters, and gives a value to each `:name` segment of its path
(`/users/:id`). The query lives in the URL; path values are saved with the request, and go to and from Postman.

## Responses

A response has Body (formatted and coloured), Raw, Preview (an HTML page, shown safely), Cookies and Headers. **Find in
the body** searches the Body or Raw text (Enter for the next match). A body that isn’t text (a picture, a PDF, a zip) is
kept as its bytes: a picture is shown as one, and **Save to file** saves any body exactly as it came.

## History

Every Send is kept under **History** on the rail, newest first, by day, with its status; search it, and click one to
open it again in a new tab. Ctrl+K finds them too: type part of a URL. It is kept in the app (not in your collections), the request as you typed it: the values of
its `{{variables}}` are not kept. The last 300 sends are kept; Clear history empties it.

## Keyboard shortcuts

| Keys | Does |
|---|---|
| Ctrl+Enter | Send the request |
| Ctrl+S | Save it |
| Ctrl+K | Search or run a command |
| Alt+N / Alt+W | New request tab / close this tab |
| Alt+1 … Alt+9 | Go to tab 1 … 9 |
| Alt+PageDown / Alt+PageUp | Next / previous tab |

Cmd stands in for Ctrl on a Mac. They are the same in the web app: none of them is a key the browser keeps for itself.

## Timing

Click the time next to a response’s status to see where it went: **Prepare** (building the request), **Wait** (until the
answer starts: finding the server, connecting, TLS and the server’s own time) and **Download** (reading the body).

## Console

The **Console** under the editors lists every request sent this session (from Send and from runs) as it really went out,
variables filled in, with its answer; open one for the headers and bodies. What scripts print with `console.log` is there
too. It is kept in memory only, until the app closes.

## Exporting

**Export** next to a collection's name saves a copy in one file: **Postman v2.1** (opens in Postman and anything that reads
its format: requests in their folders, the auth and variables the collection and folders share, scripts, saved examples,
the redirect and certificate settings) or **this app's format** (everything as saved, for importing here again). The
desktop app asks where to save it; the web app downloads it. Tokens are never exported.

**Export** next to the environment list saves the selected environment as a Postman environment file. It holds every
value, secrets included.

## Variables

A request sees, in this order (the first definition of a name wins): the active **environment**, the variables of the
**folders** it is in (nearest first), the **collection's** own, then the **globals**. Edit them above the tabs: Edit (the
environment), Collection variables (the collection's or a folder's, saved in its `folder.json`, so they travel with the
collection in Git: keep secrets in an environment), and Globals. Scripts write to the right one: `pm.environment.set`,
`pm.collectionVariables.set`, `pm.globals.set`. A Postman collection's own variables are imported as its collection variables.
The command line takes globals with `-g` and writes them back with `--export-globals`. **Hide values** under any of these
editors shows every value as dots, for sharing your screen.

Values of environments and globals whose name looks secret (token, password, secret, API key, auth, cookie, signature)
are stored encrypted, with the key in the OS keychain (desktop app, and the web app with the local agent). The web app on
its own keeps them unencrypted in the browser; values encrypted while the agent was connected need it to be read. The
command line reads its environment files as they are, and an exported environment holds every value.

## Auth

None, Bearer, Basic, **Digest**, **NTLM**, API key and OAuth 2.0 (client credentials, authorization code with PKCE, refresh). Digest
sends the request once without credentials and answers the server's 401 challenge (MD5 and SHA-256, qop auth). NTLM (version 2) sends twice over one connection; the web app needs the local agent for it. A request can
**inherit** its auth: the nearest folder above it that sets one, else the collection. Change what a folder or the collection
shares from the request's Auth tab ("Change the auth for the collection or a folder"); every request that inherits follows.

Exit code 0 when everything passed, 1 when a request or test failed, 2 when the command or a file was wrong. Reports:
`cli` (terminal), `json` and `junit`. Not supported yet: OAuth 2.0 authorization code (it needs the app's browser
sign-in; client credentials work), and a `GET` with a body.
