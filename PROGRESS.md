# Progress map

Where the work stands against [SCOPE.md](SCOPE.md). Update it at the end of every task: move rows between the lists
below, fix the "Last updated" line, and don't leave anything marked running that has stopped.

**Last updated:** 2026-12-09, after the developer guide.

## Now

| Status | Task | Notes |
|---|---|---|
| In progress | — | Nothing is being worked on. |
| Running | Release build of the desktop app | `pnpm tauri build --no-bundle`, started to check the build steps in `DEVELOPING.md`. It stops by itself; the program lands at `src-tauri/target/release/play-request.exe`. To stop it early, end the `cargo` process. |

*In progress* = work started and not finished. *Running* = a process that is executing right now (dev app, long build,
background job); name it and say how to stop it.

## Completed

| Task | What it covers | Checked by |
|---|---|---|
| Scope | `SCOPE.md`: Postman feature inventory, phases, Desktop + Web platform plan | Reviewed |
| App shell | Tauri (Rust) + React + TypeScript + Vite, pnpm | Builds and runs |
| Request and response | Methods, URL, headers, body none / JSON / text; response body (pretty), headers, status, time, size | Tests and app run |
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
| Developer guide | `DEVELOPING.md`: setup, a cheat sheet of commands, run, build, test (all of it, and each piece), how to check the real app, rules of the codebase, troubleshooting. Linked from the README | Commands in it were run; tests also pass on Node 22.23, 24.23 and 26.14 |
| Web alpha | `pnpm build:web` makes a static site: browser `fetch` for requests (a plain message when CORS or the network blocks one), collections in IndexedDB under the same rules as the desktop folders, Export to one file and Import of it, no Mock button, OAuth code grant says it needs the desktop app. Imports a Postman collection, runs it in the runner, and keeps it after a reload | 14 tests; run in a real browser against a CORS and a non-CORS server |
| Command-line runner | `pnpm cli run <folder or Postman .json>`: environment, data file, iterations, delay, `--bail`, `--folder`, cli/json/junit reports, exit codes, OAuth client credentials, scripts in worker threads | 13 tests, including real runs against a local server |
| Git | Repo on `master`, `.gitignore`, remote `origin` set to `git@github.com:shazeedul/play-request.git` (nothing pushed yet) | `git log`, `git remote -v` |
| Postman update review | Postman v12 release notes (Mar–Dec 2026), product posts (Sep 2025–Jan 2026, Aug–Dec 2026) and a release tracker compared with `SCOPE.md`. Gaps added to `SCOPE.md`: inventory, MVP/v1/v2, out of scope, matrix, risks | Sources read; new terms checked in the file |

Last checks: 17 Rust tests and 136 TypeScript tests pass, and `pnpm build` and `pnpm build:web` are clean. The web build was run in a real browser (add collection, import, send with and without CORS, runner, export and re-import, reload, save/rename/delete). The desktop app smoke tests for collections, import, mock, runner, examples and code pass after the web changes. Not covered: the desktop folder-picker dialog (a native window the smoke tests can't drive), and the web build in Firefox or Safari.

## Map against the MVP table in SCOPE.md

| Area | State | Built | Still missing |
|---|---|---|---|
| A Request builder | Partial | Methods, URL, headers, JSON and text bodies | Form-data, urlencoded, binary and GraphQL bodies; request settings (timeout is fixed at 30 s); cancel button |
| B Auth | Mostly | Bearer, Basic, API key, OAuth 2.0 | Digest, OAuth 1.0, inheritance from collection or folder |
| C Response | Partial | Pretty body, headers, status/time/size, script results, save as example | Raw and preview views, search, cookies, timing breakdown, binary and download |
| E Organization | Partial | Collections, folders | Open-request tabs, history, search |
| F Variables | Partial | Environments, dynamic variables, highlighting, autocomplete | Global and collection scopes (one scope for now), secret masking, nested variables, environments as files |
| G Scripting | Partial | Request-level scripts, core `pm.*`, runner flow control | Folder- and collection-level scripts, more libraries |
| M Codegen | Done | cURL import, 7 snippet targets | — |
| N Import/Export | Partial | Postman v2.1 import, cURL import | Collection 3.0 (YAML) and `.env` import; export (native and Postman) |
| R Platform | Partial | Desktop app, web app (alpha), light/dark follow the system, Ctrl+S | Command palette, more shortcuts, a global console log |

Built ahead of plan: the collection runner and the command-line runner (v1) and the mock server (v2).

## Next

| Order | Task | From |
|---|---|---|
| 1 | MVP gaps above, starting with the other body types and request settings, then Collection 3.0 import | MVP |
| 2 | Web v1: the local agent that gets around CORS (with pairing), File System Access folders, an OAuth callback page, PWA install | Web v1 |
| 3 | CLI follow-ups: `request` and `lint` commands, a GitHub Action example, publishing to npm | v1 |

The order is a suggestion; change it when priorities change.
