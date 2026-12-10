# Progress map

Where the work stands against [SCOPE.md](SCOPE.md). Update it at the end of every task: move rows between the lists
below, fix the "Last updated" line, and don't leave anything marked running that has stopped.

**Last updated:** 2026-12-10, after Collection 3.0 and `.env` import.

## Now

| Status | Task | Notes |
|---|---|---|
| In progress | — | Nothing is being worked on. |
| Running | — | No dev app, build, test run or background job is running. (The preview server on port 4173 is the user's own.) |

*In progress* = work started and not finished. *Running* = a process that is executing right now (dev app, long build,
background job); name it and say how to stop it.

## Completed

| Task | What it covers | Checked by |
|---|---|---|
| Scope | `SCOPE.md`: Postman feature inventory, phases, Desktop + Web platform plan | Reviewed |
| App shell | Tauri (Rust) + React + TypeScript + Vite, pnpm | Builds and runs |
| Request and response | Methods, URL, headers; response body (pretty), headers, status, time, size | Tests and app run |
| Body types | JSON, text, XML, HTML, JavaScript, x-www-form-urlencoded and multipart/form-data (text fields only). A form is `name: value` lines (`//` skips one) with variables filled per field, then encoded; multipart sets its own Content-Type and boundary. Built in Rust and in TypeScript from the same test cases. Postman and cURL import use the types (a file field is reported, not silently dropped) and the runner and CLI keep them | 4 Rust and 5 TypeScript tests (shared vectors, importer, cURL, CLI against a local server); 14 checks in the real desktop app and 6 in the web build in a browser |
| Variables | Environments (`key: value` text), `{{var}}` highlighting and autocomplete, 50 dynamic `{{$vars}}` | Tests and app run |
| Collections | A folder on disk, one `.req.json` per request, sub-folders, sidebar | Rust tests and app run |
| Auth | None, Bearer, Basic, API key, OAuth 2.0 (client credentials, authorization code + PKCE, refresh) | Tests and app run |
| Import | Postman v2.1 collections and environments, cURL import | Tests and app run |
| Code snippets | cURL, fetch, axios, Python, Go, Java, C# | Tests and app run |
| Scripting | Request-level pre-request and test scripts, `pm.*`, chai, lodash, CryptoJS, uuid, `pm.sendRequest` | Tests and app run |
| Examples | Save a response as an example, kept in the request file | Tests and app run |
| Collection runner | Iterations, delay, CSV/JSON data files, `setNextRequest`, stop on failure, results | Tests and app run |
| Mock server | Local server answering from saved examples, match rules, delay, CORS switch, request log | Rust tests and app run |
| Request building in TypeScript | `src/request.ts`: variables, auth, body and defaults, with the Rust tests' cases. The CLI and later the web app use it; the desktop app still sends through Rust | Tests |
| Host interface | `src/host.ts`: the UI reaches the platform (send, collection files, OAuth, mock, folder picker) only through it; `src/hostTauri.ts` is the desktop implementation, and a test holds every call to the Rust command signatures. A web build adds its own implementation | 3 tests; 10 app smoke runs |
| UI design options | Three UI directions for the app, each as a Desktop and a Web image (A Dispatch, B Deck, C Bloom), sent in the chat. B Deck was chosen | Rendered and reviewed; not published anywhere |
| Deck theme (step 1 of 3) | `src/App.css` rebuilt on colour variables: dark is the native look, light follows the system setting. Amber Send button, tabs with a line under the open one, restyled buttons, fields, sidebar and response status, JetBrains Mono (bundled, no CDN) for URLs, bodies and code. No layout change. `vite.config.ts` no longer inlines small assets, so the desktop app's CSP can't block a font | Both builds clean; web build looked at in light and dark in a browser; the {{variable}} highlight test (22 checks, including that the overlay lines up with the field) passes in the real desktop app built with the production CSP |
| Collection 3.0 and `.env` import | **Import folder** reads a Postman Collection v3 folder (the YAML files Postman keeps in Git): `.resources/definition.yaml` for the collection and each folder, `*.request.yaml` for requests (method, URL with its query parameters and path variables, headers as a map or a list, raw/urlencoded/multipart/binary bodies with files, auth with inheritance, inline scripts, settings, saved examples), `*.environment.yaml`, and the collection's variables as an environment. Several collections in one folder import as several. **Import file** now also takes a `.env` file (`KEY=value`, quotes, `export`, comments) and a single `.environment.yaml`. The command line runs a v3 folder directly and takes `.env` and `.environment.yaml` for `-e`. Written from Postman's published 3.0.0 JSON Schema and a real export's file shapes (the format has no spec for the YAML layout beyond that). Not imported, and reported: collection- and folder-level scripts, GraphQL bodies, other request kinds, auth types this app lacks, files kept in `.resources` beside requests. Request order is not kept (a note says so when Postman's order differs from the order requests run in here; the v2.1 import gets the same note). Same code on desktop and web; adds the `yaml` package | 8 tests of the v3 importer, 4 of `.env`, a CLI end-to-end run of a v3 folder (192 TypeScript tests pass); 14 checks in the real desktop app (real files written, environments, the imported collection run against a local server, re-import as `Shop API (2)`, `.env`) and 9 in the web build against `httpbin.org`; the earlier file, settings, run bar, runner, tabs and highlight runs pass again |
| File uploads and binary bodies | In a multipart form a value that starts with `@` is a file: `photo: @C:\pics\me.png` (like curl's `-F`), sent as a file part with its file name and a media type from its extension; `\@` is a text value that starts with an @. A new body type, Binary file, sends the file at a path as the whole body (`application/octet-stream` unless you add a Content-Type). Paths can use `{{variables}}`. The editor has Add a file field… and Choose file… buttons (desktop). The desktop app reads the files in Rust, the command line in Node, and both build the same bytes (shared test vectors). Code snippets and the Code panel never read a file; they show `<file: path>` where it goes. Postman import maps file fields (including a list of files) and binary bodies to paths, and says they are the paths Postman had; cURL import maps `-F name=@path` and `--data-binary @path`. A missing file is a plain message and nothing is sent. In a browser a file can't be sent (it has no path to read): the app says so and the Add buttons are hidden. New: `src/mime.ts` | 8 more Rust tests (29 pass; byte-exact multipart with a binary file, binary body, errors, snippets, media types) and 8 more TypeScript tests (180 pass: the same vectors, importers, web refusal, CLI end to end with real files); 14 checks in the real desktop app against a local server (exact multipart bytes with NUL and 0xFF in a file and a file name with spaces, binary body bytes and Content-Length, a typed Content-Type winning, a missing file, an empty path, a collection run); 6 in the web build; the settings, run bar, runner, tabs and highlight runs pass again |
| Request settings and Cancel | A request has a Settings tab: timeout in seconds (default 30, 0 waits for ever), Follow redirects (off shows the 3xx itself), and Check the server's certificate (off for local or self-signed servers). They are saved in the request file under `settings` (a file without them gets the defaults), apply in the editor, the runner, the run bar and the command line, and come in from Postman (`protocolProfileBehavior`: `followRedirects` and `strictSSL`, inherited from collection and folder) and from cURL (`-k`, `--max-time`). Send turns into Cancel while a request is out; Cancel drops the connection. A timeout says how long it waited and where to change it. In a browser the certificate check can't be turned off, and with Follow redirects off a redirect shows as an explained error (a browser hides it). The command line turns the certificate check off for the process while that request is in flight (a shortcut: Node's fetch has no per-request switch). New: `src/settings.ts`, `src/SettingsTab.tsx`, Rust `cancel_send` | 4 more Rust tests (defaults, redirects followed or shown, a timeout against a silent server, a cancel mid-send; 25 pass) and 11 more TypeScript tests (172 pass); 17 checks in the real desktop app against a local server and a self-signed HTTPS server (redirect followed and shown with its Location, 1 s timeout, Cancel, the server seeing the dropped connection, the certificate refused then accepted, saved in the file, a collection run using each request's settings); 12 checks in the web build against httpbin.org (timeout, cancel, redirect); the earlier run bar, runner, tabs and highlight runs pass again |
| Deck run bar and command bar (step 3 of 3) | A bar along the bottom of the editor runs the collection you are working in with one click: a tick per request (passed, failed, the one running, not run), counts of requests and tests, Stop, and Options / Details that open the runner panel. The run now lives above the panel (`src/useRun.ts`), so the bar and the panel show the same run, a run started from either (or from the command bar) shows in both, and closing the panel no longer matters to a run. Ctrl+K (or the sidebar button) opens a command bar: every request of every collection, new request, close tab, run or open the runner (and mock, on desktop) for a collection, switch environment. Words match anywhere in the name, in any order. New files `RunBar.tsx`, `CommandBar.tsx`, `useRun.ts`, `ticks.ts`, `commands.ts` | 10 more tests (ticks, command matching; 161 TypeScript and 21 Rust pass); 21 checks in the real desktop app (real run with a slow and a failing request, Stop, panel and bar sharing a run, command bar by keyboard, narrow window) plus the older runner, tabs (26) and highlight (22) runs again; the run bar and command bar clicked through in the web build; both builds clean. A browser bug found on the way: `scrollIntoView` returns a Promise in current Chromium, and an effect that returned it blanked the whole app |
| Deck layout and open-request tabs (step 2 of 3) | The request sits left of its response on a window 1100 px or wider (each side scrolls by itself) and above it on a narrower one (the response is capped at 70% of the height). Every open request is a tab with its own fields, response and unsaved edits: opening a request that is already open shows its tab, a new request takes the place of an untouched one, × closes (a tab with unsaved edits asks first), + adds a new one, Ctrl+S saves the shown tab. This replaces the old "unsaved changes" prompt on switching requests. The editor moved out of `App.tsx` into `src/Editor.tsx`; the tab rules are in `src/openTabs.ts` | 10 tests of the tab rules (151 TypeScript and 21 Rust pass); 26 checks in the real desktop app (tabs against real files on disk, Ctrl+S, delete, wide and narrow geometry) and the 22-check highlight test again; 15 checks in the web build; both builds clean |
| Developer guide | `DEVELOPING.md`: setup, a cheat sheet of commands, run, build, test (all of it, and each piece), how to check the real app, rules of the codebase, troubleshooting. Linked from the README | Commands in it were run, including a release build (15 minutes the first time, program 7.6 MB); tests also pass on Node 22.23, 24.23 and 26.14. Not tried: the installer step of `pnpm tauri build`, and running the release program |
| Web alpha | `pnpm build:web` makes a static site: browser `fetch` for requests (a plain message when CORS or the network blocks one), collections in IndexedDB under the same rules as the desktop folders, Export to one file and Import of it, no Mock button, OAuth code grant says it needs the desktop app. Imports a Postman collection, runs it in the runner, and keeps it after a reload | 14 tests; run in a real browser against a CORS and a non-CORS server |
| Command-line runner | `pnpm cli run <folder or Postman .json>`: environment, data file, iterations, delay, `--bail`, `--folder`, cli/json/junit reports, exit codes, OAuth client credentials, scripts in worker threads | 13 tests, including real runs against a local server |
| Git | Repo on `master`, `.gitignore`, pushed to `origin` (`git@github.com:shazeedul/play-request.git`); `master` tracks `origin/master` | `git log`, `git status -sb` |
| Postman update review | Postman v12 release notes (Mar–Dec 2026), product posts (Sep 2025–Jan 2026, Aug–Dec 2026) and a release tracker compared with `SCOPE.md`. Gaps added to `SCOPE.md`: inventory, MVP/v1/v2, out of scope, matrix, risks | Sources read; new terms checked in the file |

Last checks: 29 Rust tests and 192 TypeScript tests pass, and `pnpm build` and `pnpm build:web` are clean. After Collection 3.0 and `.env` import: the new import run (14 checks), the file run (14) and the settings run (17) pass in the real desktop app, and so do the run bar and command bar run (21), the older runner run, the tab run (26) and the highlight run (22), all in the real desktop app built with the production CSP. Not covered: the native file and folder pickers behind Add a file field, Choose file and Import folder (the smoke tests hand the files to the same input, as the picker would, but can't drive the dialog), Collection 3.0 folders that hold saved examples or scripts in `.resources` (their layout is not documented, and none was available to test), a proxy or client certificate (not built), and the certificate switch in the command line (no TLS test there). The older desktop smoke runs that switch between requests (collections, auth, import, example, script) were not re-run since the tabs: they expect the old "unsaved changes" prompt and the first field on the page, which tabs change. Before that, after the body types: a new smoke run of the Body tab in the real desktop app (14 checks) and the web build in a browser (6 checks) pass, and the desktop smoke runs for code, import, runner, examples and collections pass (the import run needed two expectations updated for the new form behaviour). Not covered: the desktop folder-picker dialog (a native window the smoke tests can't drive), and the web build in Firefox or Safari.

## Map against the MVP table in SCOPE.md

| Area | State | Built | Still missing |
|---|---|---|---|
| A Request builder | Done for the MVP | Methods, URL, headers; bodies: JSON, text, XML, HTML, JavaScript, urlencoded form, multipart form with file fields, binary file; request settings (timeout, redirects, certificate check); Cancel | Sending files from a browser (no paths there), GraphQL bodies (v1), a limit on redirects, proxy and client certificates |
| B Auth | Mostly | Bearer, Basic, API key, OAuth 2.0 | Digest, OAuth 1.0, inheritance from collection or folder |
| C Response | Partial | Pretty body, headers, status/time/size, script results, save as example | Raw and preview views, search, cookies, timing breakdown, binary and download |
| E Organization | Partial | Collections, folders, open-request tabs | History, search |
| F Variables | Partial | Environments, dynamic variables, highlighting, autocomplete | Global and collection scopes (one scope for now), secret masking, nested variables, environments as files |
| G Scripting | Partial | Request-level scripts, core `pm.*`, runner flow control | Folder- and collection-level scripts, more libraries |
| M Codegen | Done | cURL import, 7 snippet targets | — |
| N Import/Export | Mostly | Postman v2.1 import, Collection 3.0 (YAML folder) import, environments (JSON and YAML), `.env` import, cURL import | Export (native and Postman); folder- and collection-level scripts in imports; request order is not kept (the import says so) |
| R Platform | Partial | Desktop app, web app (alpha), light/dark follow the system, Ctrl+S, command bar (Ctrl+K) | More shortcuts, a global console log |

Built ahead of plan: the collection runner and the command-line runner (v1) and the mock server (v2).

## Desktop and web: where they still differ

The rule is that every feature works the same on both. These don't yet, and each has the plan that closes it:

| Feature | Desktop | Web today | Closed by |
|---|---|---|---|
| Reaching any server | Any | Only servers that allow CORS | The local agent (the Rust engine as a small local server, paired with a token) |
| Files in a request (file fields, binary body) | Reads the path | Refused: a browser has no paths | The agent reads the path; or the page keeps the picked file (File System Access / stored copy) |
| Certificate check off | Yes | Not possible | The agent |
| Showing a redirect (Follow redirects off) | Shows the 3xx | An explained error | The agent |
| Mock server | Yes | No | The agent (a port to listen on) |
| OAuth 2.0 authorization code | Yes | No (client credentials only) | An OAuth callback page served by the app |
| Collections | A folder on disk | IndexedDB (export / import as one file) | File System Access API, where the browser has it |
| Open the same project files in Git | Yes | Only through export | The same |

Everything else (editor, tabs, run bar, command bar, settings, Cancel, imports, runner, scripts, variables) is the same code on both.

## Next

| Order | Task | From |
|---|---|---|
| 1 | **Parity first** (you asked for every feature on both platforms): the local agent that runs the same Rust engine for the web app, which closes files, certificate switch, shown redirects, CORS, mock server and OAuth code grant on the web; then the response views (raw, preview, colours, cookies, timing), Digest auth and auth inherited from a collection or folder, export | Web v1 + MVP |
| 2 | Rest of Web v1 that needs no agent: File System Access folders (a real folder where the browser has it), an OAuth callback page, PWA install | Web v1 |
| 3 | CLI follow-ups: `request` and `lint` commands, a GitHub Action example, publishing to npm | v1 |
| 4 | Deck polish, if wanted: a manual light/dark switch, open tabs kept across a restart, the runner and mock panels in the Deck look, folders in the sidebar | UI |

The order is a suggestion; change it when priorities change.
