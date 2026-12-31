# Developer guide

How to set up, run, build and test Play Request. For what the product is meant to become, see [SCOPE.md](SCOPE.md); for
where the work stands, see [PROGRESS.md](PROGRESS.md).

The app is a Tauri desktop app (Rust core, React + TypeScript UI). The same UI also builds as a static web app, and a
command-line runner uses the same logic without a UI.

## Cheat sheet

| I want to | Run |
|---|---|
| Run the desktop app with hot reload | `pnpm tauri dev` |
| Work on the UI in a plain browser tab | `pnpm exec vite --mode web` (http://localhost:1420) |
| Run a collection from the terminal | `pnpm cli run <folder or Postman .json> -e env.txt` |
| Give the web app the desktop engine (CORS-free requests, files, folders, mock, sign-in) | `pnpm agent`, or turn on Web app link in the desktop app; paste the code into Settings, then Local agent |
| Check types and bundle the UI | `pnpm build` |
| Build the web app | `pnpm build:web`, then `pnpm preview:web` (http://localhost:4173) |
| Build the desktop app (just the program) | `pnpm tauri build --no-bundle` |
| Build the desktop installers | `pnpm tauri build` |
| Run every test | `pnpm test` |
| Run one TypeScript test file | `node --test src/request.test.ts` |
| Run only the Rust tests | `cargo test --manifest-path src-tauri/Cargo.toml` |

## What you need

- **Node 22.18 or newer.** Node runs the project's TypeScript directly (the tests and the command-line runner have no
  build step), which it only does from 22.18. Checked on 22.23, 24.23 and 26.14.
- **pnpm.** Use pnpm for everything, not npm: the lockfile is `pnpm-lock.yaml`.
- **Rust 1.85 or newer** (the crate uses edition 2024; it is developed on 1.100) and the platform prerequisites Tauri
  lists at <https://tauri.app/start/prerequisites/>. On Windows that is the Microsoft C++ Build Tools and the WebView2
  runtime (already there on current Windows 10 and 11).

```sh
node --version    # v22.18 or newer
pnpm --version
rustc --version   # 1.85 or newer
pnpm install
```

The first Rust build downloads and compiles every dependency and takes a few minutes; later builds are incremental.

## Where things are

```
src/                the UI and all shared logic (TypeScript)
  *.tsx             screens: App (rail, side column, tabs), Editor (one request), Collections, RunnerPanel, MockPanel, Import, Auth, ...
  request.ts        builds the request that is sent: variables, auth, body, defaults
  runner.ts         the collection runner's logic (pure; everything outside is passed in)
  pipeline.ts       one send: pre-request script, send, test script
  digest.ts         Digest auth: sends, reads the 401 challenge, sends again with the answer (above `send`, so every platform
                    does it the same way);  inherit.ts: "Inherit from parent" and folder variables, from each folder.json
  consoleLog.ts     the console: each send as it went out, and script output (memory only);  ConsolePanel.tsx
  history.ts        the history of sends (what is kept, the limit, search, days);  HistoryPanel.tsx shows it
  scopes.ts         variable scopes: environment, folders (nearest first), collection, globals as one text with `//@scope`
                    marker lines (comments to every parser), split again so each script change goes back to its own scope
  scriptCore.ts     the pm.* script API; script.worker.ts runs it in a Web Worker
  postman.ts        Postman v2.1 import;  postmanExport.ts: the export, its inverse (tested by importing what it writes);
                    curl.ts, snippets.ts: cURL import and code snippets
  body.ts           what a response body is, its formatting and colouring, and the Preview page's safety policy;
                    cookies.ts reads Set-Cookie;  Response.tsx shows them (plain TypeScript, so desktop and web agree)
  host.ts           what the UI needs from its platform (the interface)
  engine.ts         the Rust commands as host calls: written once, used by the desktop app and by the agent link
  hostTauri.ts      the desktop implementation: engine.ts over Tauri's invoke
  hostWeb.ts        the web implementation: fetch, and collections in IndexedDB (collectionStore.ts, idbStore.ts)
  agent.ts          the web app's link to the local agent: pairing code, port, state;  hostAgent.ts: the web host that
                    uses the real engine while the agent is connected;  AgentPanel.tsx: Local agent, on the Settings page
  *.test.ts         tests, next to the code they test
cli/                the command-line runner (Node), using the same src/ logic
src-tauri/          the desktop app's Rust side
  src/http.rs       send and prepare_request;  collections.rs: request files, folder.json, and write_text_file (an export,
                    desktop only: the agent doesn't offer it);  oauth.rs: the redirect listener
  src/mock.rs       the local mock server;  lib.rs: registers every command
  src/agent.rs      the local agent: the same commands over 127.0.0.1 with a pairing code, and agent_start / agent_stop /
                    agent_status so the desktop app can run it itself;  src/bin/play-request-agent.rs starts it standalone
  tauri.conf.json   window, build commands, security policy (CSP)
vite.config.ts      one config for the desktop and web builds (--mode web swaps the host)
```

A collection is a folder of `<name>.req.json` files (a `/` in a name is a sub-folder). A folder, and the collection folder
itself, may also hold a `folder.json` with what its requests share:
`{ "auth": { "type": "bearer", "token": "{{token}}" }, "variables": ["baseUrl: https://api.test", "page: 1"] }`. `auth` is any
auth type of the Auth tab, including `none`, which stops the search, and `inherit`, which passes it up; a request whose auth is
`{ "type": "inherit" }` uses the nearest one above it, and none when nothing above sets one. `variables` are `key: value`
lines, as in an environment; the collection folder's are the collection variables. In the browser's own storage the same text
is kept as a hidden entry beside the folder's requests. Environments, globals, OAuth tokens and the list of open collections
are kept in the webview's `localStorage`.

Variables, first definition wins: a send's local variables, the data row of a run, the active environment, the variables of
the folders the request is in (nearest first), the collection's, the globals. Scripts write to their own scope:
`pm.environment` to the environment, `pm.collectionVariables` to where the variable is (a new one to the nearest folder that
has variables, else the collection), `pm.globals` to the globals.

## Run

**Desktop app.** `pnpm tauri dev` starts Vite on port 1420 (fixed; it fails if the port is taken) and builds and opens
the Rust app. UI edits reload at once; Rust edits rebuild and restart the app.

**UI in a browser tab.** `pnpm dev` is what Tauri uses, and it needs Tauri's native side, so a plain browser tab can't
send anything. For quick UI work in a browser use the web mode: `pnpm exec vite --mode web`. That runs the web app
(browser `fetch`, collections in the browser) with hot reload.

**Command line.** `pnpm cli --help` lists the options. For example, `pnpm cli run ./my-collection -e dev.env -d people.csv
-r cli,junit --bail`. There is nothing to build.

## Build

| Command | What it does | Output |
|---|---|---|
| `pnpm build` | Type-checks the app and the CLI, then bundles the UI | `dist/` |
| `pnpm build:web` | Type-checks, then bundles the web app | `dist-web/` (host it anywhere) |
| `pnpm tauri build --no-bundle` | Release build of the desktop program, with no installer | `src-tauri/target/release/play-request.exe` |
| `pnpm tauri build` | The same, plus installers for the platform | `src-tauri/target/release/bundle/` |
| `pnpm tauri build --debug --no-bundle` | A faster debug build that still has the production security policy | `src-tauri/target/debug/play-request.exe` |

`pnpm tauri build` runs `pnpm build` first (see `beforeBuildCommand` in `tauri.conf.json`). The release profile uses full
optimization and link-time optimization, so it is slow: the first build here compiled every dependency and took about
15 minutes (while the machine was also busy), and produced a program of about 8 MB. Building the installers needs
extra tooling that Tauri fetches on first use; that step has not been tried on this project.

## Test

```sh
pnpm test
```

runs the TypeScript tests (`src/**/*.test.ts` and `cli/**/*.test.ts`, with Node's built-in test runner) and then the
Rust tests. The pieces on their own:

| What | Command |
|---|---|
| All TypeScript tests | `node --test "src/**/*.test.ts" "cli/**/*.test.ts"` |
| One file | `node --test src/runner.test.ts` |
| Tests whose name contains a word | `node --test --test-name-pattern "oauth" src/oauth.test.ts` |
| Rust tests | `cargo test --manifest-path src-tauri/Cargo.toml` |
| Rust tests with a name filter | `cargo test --manifest-path src-tauri/Cargo.toml mock` |
| Types only | `pnpm exec tsc` (app) and `pnpm exec tsc -p cli` (CLI); test files are not type-checked |
| Format Rust | `cargo fmt --manifest-path src-tauri/Cargo.toml` (there is no formatter or linter for the TypeScript) |

What the tests cover:

- **Pure logic** (variables, scripts, runner, importers, snippets, request building): small, fast unit tests next to the
  code. Run them while you work.
- **The command line** (`cli/main.test.ts`): starts the real command as a subprocess against a local server, and checks
  output, report files and exit codes.
- **Rust** (`src-tauri`): real HTTP requests to a local listener, the request-file rules, and the mock server over a real
  socket.
- **Both hosts** (`src/host.test.ts`): reads the Rust command signatures and checks that every call in `hostTauri.ts`
  uses a registered command with exactly its parameter names, and that every command has a wrapper.
- **The web host** (`src/hostWeb.test.ts`, `src/collectionStore.test.ts`): browser storage logic against an in-memory
  store, including a check that list order matches a folder on disk.

### Checking the real app

Unit tests can't show that screens work. The app has been checked end to end by driving its real window or page, and
the same approach works for new changes.

- **Desktop.** Start the app with a DevTools port, then talk to the page over the Chrome DevTools Protocol (list pages
  at `http://127.0.0.1:9333/json/list`, connect to the page's WebSocket):

  ```powershell
  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=9333"
  pnpm tauri dev
  ```

  Native dialogs (such as the folder picker) can't be driven this way. The Rust side can't be replaced from the page,
  so the OAuth sign-in has a development-only hook (`window.__openUrl`, in `src/oauthFlow.ts`) that lets a check catch the
  sign-in link instead of opening a real browser. Never write a check that opens one.
- **Web.** `pnpm build:web`, `pnpm preview:web`, and open http://localhost:4173. Point it at a local server that allows
  CORS to see calls succeed, and at one that doesn't to see the explanatory message.
- **Security policy.** The dev server doesn't enforce the CSP the way the built app does (it matters for Web Workers and
  script evaluation). Check anything that depends on it in a built app: `pnpm tauri build --debug --no-bundle`, then run
  `src-tauri/target/debug/play-request.exe`.

The scripts used so far for these checks are not part of the repository.

## Rules that save time

- **Keep logic in files Node can run.** Tests and the command line import `src/*.ts` directly, so those files use
  `.ts` in their relative imports, `import type` for types, and no TypeScript-only syntax that needs compiling (no
  `enum`, `namespace` or constructor parameter properties). The `.tsx` screens and anything that imports Tauri can't be
  imported by a test; put logic you want to test in a plain `.ts` file.
- **The request is built twice.** `build` in `src-tauri/src/http.rs` (the desktop app sends through it) and
  `prepareRequest` in `src/request.ts` (the command line and the web app). Change both together. The cases in
  `src/request.test.ts` mirror the Rust tests, and for bodies (raw types, urlencoded, multipart) they repeat the same
  inputs and expected strings, so the two must agree byte for byte. A new body type goes in `src/bodyTypes.ts` first
  (the editor, the runner and the importers read the list from there), then into both builders. A form body is
  `name: value` lines; a multipart body gets a random boundary per request.
- **Adding a native command.** Write the Rust function with `#[tauri::command]`, register it in `src-tauri/src/lib.rs`,
  then add it to the `Host` type in `src/host.ts` and to `hostTauri.ts` and `hostWeb.ts`. `src/host.test.ts` fails
  until all of them agree. Screens call `host`, never Tauri directly.
- **Desktop and web differences in a screen.** Branch on `host.platform.web` (for example to hide the Mock button on the
  web) rather than guessing the platform.
- **No two files whose names differ only by case.** `oauth.ts` next to `OAuth.tsx` breaks TypeScript on Windows. Give
  components a `Panel` suffix when a logic file has the same name.
- **No `window.confirm`.** In Tauri's webview it silently returns true, so confirmations are drawn in the page.
- **Keep secrets out of saved files.** Request files, examples and run results leave out auth and response bodies on
  purpose.

## Troubleshooting

- **`Port 1420 is already in use`.** Another dev server or app instance has it. Stop it; the port is fixed on purpose.
- **Unknown file extension `.ts`** when running a test or `pnpm cli`: Node is older than 22.18.
- **`'node' is not recognized` from `pnpm build` or `pnpm test`, though `pnpm -v` works.** pnpm is a standalone program,
  but the scripts it runs (`tsc`, `vite`, the tests) need Node. With a version manager such as nvm-windows this happens
  when no Node version is *selected*: `nvm list` shows versions but none marked current, and the folder it links the
  selected version to (`C:\Program Files\nodejs`) doesn't exist. Select one with `nvm use 22.23.5` (any 22.18 or newer;
  nvm-windows needs a terminal opened as administrator for this), then open a new terminal. Or, for one terminal only,
  put a version's folder first on the PATH: `$env:Path = "<nvm folder>\v26.14.0;" + $env:Path`.
- **The Rust build fails because it can't replace `play-request.exe` on Windows.** The app is still running; close it.
- **The first `pnpm tauri dev` seems stuck.** It is compiling the Rust dependencies. Watch the terminal.
- **A request fails in the web app but works on the desktop.** The browser needs the server to allow CORS. The error
  message in the web app says so.
