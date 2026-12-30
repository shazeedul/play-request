# Postman Feature Analysis & Open-Source Clone Scope

## Context
This project is an open-source API client in the spirit of Postman. This document:
- lists what Postman offers,
- ranks each feature by its value to an open-source clone,
- turns that ranking into a phased scope: MVP → v1 → v2 → out of scope,
- targets two platforms, **Desktop + Web**, from one codebase (section 2, "Platforms: Desktop + Web").

> **Source note:** the inventory below comes from Postman's documented features as of mid-2026, and was updated on 2026-12-09 against Postman's v12 release notes (March–December 2026) and its product posts (September 2025 onward). Postman was still publishing which features are free and which are paid, so recheck that before positioning. Skim Postman's current release notes again before turning this into tickets.
>
> **Naming/IP note:** copy the *workflows*, not the brand. Use your own name, logo and UI, and your own collection format. Support import/export of Postman Collection v2.1, which has a publicly documented JSON schema.

---

## 1. Postman feature inventory (grouped by domain)

| # | Domain | Postman features |
|---|---|---|
| A | **Request building** | HTTP methods; URL and query-param editor; path variables (`:id`); headers (bulk edit, presets); body: none / form-data (files) / x-www-form-urlencoded / raw (JSON, XML, text, HTML, JS) / binary / GraphQL; cookie manager; request settings (SSL verify, redirects, timeouts, encoding) |
| B | **Auth** | No auth, API key, Bearer, Basic, Digest, OAuth 1.0, OAuth 2.0 (auth code, PKCE, client credentials, implicit, password, token refresh), Hawk, AWS SigV4, NTLM, Akamai EdgeGrid, JWT Bearer, ASAP; auth inherited from collection/folder |
| C | **Response viewer** | Pretty/raw/preview views; syntax highlighting; search; JSON path filter; headers, cookies, status, time, size; timing breakdown (DNS/TCP/TLS/TTFB); save response as example; visualizer (Handlebars templates); download file responses |
| D | **Protocols** | REST/HTTP, GraphQL (schema introspection, autocomplete), WebSocket, Socket.IO, gRPC (proto/reflection, all 4 streaming modes), MQTT, SOAP/XML over HTTP, Server-Sent Events, AI/LLM requests and MCP request types; Kafka (producer and consumer requests, scripting hooks, a collection generated from AsyncAPI). MCP requests cover tools, prompts, resources and event subscriptions (push, poll or webhook delivery) with OAuth sign-in. AI requests call any model, including a self-hosted OpenAI-compatible one. One collection can mix all of these (Collection 3.0) |
| E | **Organization** | Workspaces (personal/team/partner/public); collections → folders → requests; tabs, drafts, history; search; forking, pull requests and merging for collections; version tags; comments |
| F | **Variables & environments** | Scopes: global, collection, environment, data, local; initial vs current value; secret type; Vault (local secrets, plus 1Password/Azure/AWS/HashiCorp integrations); dynamic vars (`{{$guid}}`, `{{$randomEmail}}`, etc., backed by faker); one value per variable, private by default and shared by choice; secure variables (the value lives in a vault and the variable holds a reference); automatic detection of secrets, which move into a local vault; Datasets (named CSV/JSON/Excel or database sources with saved SQL "views", reused by runs, load tests, mocks and scripts) |
| G | **Scripting** | Pre-request and post-response (test) scripts at request/folder/collection level; `pm.*` sandbox API (variables, request mutation, `pm.sendRequest`, `pm.test`, chai-style `pm.expect`); built-in libraries (lodash, moment, crypto-js, cheerio, ajv, tv4, xml2js, uuid, csv-parse); Package Library (reusable scripts); `setNextRequest` flow control; `pm.execution.runRequest` (run another request from a script); `pm.require` for packages from the Package Library, npm and JSR; scripts shared across protocols; snippets |
| H | **Testing & running** | Collection Runner (iterations, delay, CSV/JSON data files, run order, persist vars); test results and export; performance testing (virtual users, load profiles); Newman CLI; Postman CLI; CI integration (GitHub Actions, Jenkins, etc.); an Errors tab in run results (network, script and timeout errors listed apart from failed tests) and console output per request; load tests that re-run the existing `pm.test` assertions, headless from the CLI, with setup and teardown collections; the CLI also sends single requests, runs mocks, lints collections and ships with the app |
| I | **Mock servers** | Mocks built from collection examples; matching on method/path/headers/body; private mocks (API key); response delays; local code-based mocks kept in the Git repo (scripted logic, state, packages) and runnable in CI; Simulator (several mocks grouped into one simulation, with injected delays and errors); pass-through of unmatched requests to the real server |
| J | **Monitors** | Scheduled cloud runs of collections, run regions, alerts (email/Slack), run history |
| K | **API design** | API Builder: OpenAPI 2/3/3.1, RAML, GraphQL SDL, AsyncAPI, protobuf; schema editor with linting; generate a collection from a spec; contract tests; versioning; API governance rules |
| L | **Documentation** | Docs generated automatically from collections; markdown descriptions; publishing public docs; code samples inside docs |
| M | **Code generation** | Request → code snippets (cURL, JS fetch/axios, Python requests, Go, Java, C#, PHP, Ruby, Swift, etc.); cURL import |
| N | **Import/Export** | Postman collections, environments and data dumps; OpenAPI 2/3/3.1, RAML, WSDL, GraphQL, protobuf, cURL; Git repo sync (GitHub/GitLab/Bitbucket/Azure DevOps); JSON export; Collection 3.0 (collections split into YAML files, Git-native); ReadyAPI and SoapUI import; `.env` import into an environment |
| O | **Collaboration** | Real-time team workspaces, roles/permissions, activity feed, comments, share links, Public API Network, Private API Network, SSO/SCIM, audit logs |
| P | **Network/tools** | Proxy (traffic capture), Interceptor (browser extension), cookie sync, certificates (CA + client certs/mTLS), Postman Console (raw request log), Flows (visual no-code workflows); webhook testing (a public URL for providers, live payload inspection, forwarding to localhost, signature checks) |
| Q | **AI** | Postbot / Postman AI agent (writes tests, explains responses, fixes scripts, generates docs); AI Agent Builder; MCP server generation; Postman's own MCP server and a plugin that let coding agents (Claude Code, Cursor, Codex) run collections; the agent explains and fixes failing runs |
| R | **Platform** | Desktop app (Electron); web app (uses a desktop agent to get around CORS); cloud sync; offline Lightweight API Client mode; theming; keyboard shortcuts; settings; command palette (Ctrl+Shift+P) |

---

## 2. Scope for the open-source clone

Guiding principles:
- **Local-first:** files on disk, git-friendly, no account required.
- **Plain-text collection format.**
- **Postman v2.1 import/export**, so users can move over easily.

### Phase 0 – Architecture decisions
- **App shell:** one React + TypeScript UI in two shells: a desktop app on Tauri (Rust core; chosen over Electron for binary size and memory) and a static web app built from the same UI (see "Platforms: Desktop + Web"). Neither needs an account or a server.
- **HTTP engine:** on desktop, Rust `reqwest` in the main process. That avoids CORS limits and gives full timing, cookie jar, proxy and certificate control. On the web, browser `fetch` (CORS-limited) or the desktop agent.
- **Storage:** one folder per collection, one `<name>.req.json` file per request, so changes diff cleanly in git (like Bruno). History is kept in app storage, outside the collection. On the web: a real folder through the File System Access API where the browser has it, otherwise browser storage.
- **Script sandbox:** a Web Worker that exposes a `pm`-compatible API (built; it runs unchanged on desktop and web). `isolated-vm` or QuickJS only if stronger isolation turns out to be needed.
- **Monorepo packages:**
  - `core`: models, runner, scripting
  - `app`: UI (one build, two shells)
  - `host`: the platform layer, with a Tauri and a web implementation
  - `cli`: a Newman equivalent
  - `mock`: mock server

### Platforms: Desktop + Web
One UI and one TypeScript core (variables, scripting, runner, importers, snippets, examples) serve both platforms. Only a thin **host** layer differs. It covers the 12 native calls the UI makes today (send, prepare a request for the Code panel, list/load/save/delete a request file, OAuth listen/wait/cancel, mock start/stop/log) plus the folder picker and open-in-browser. All of it now sits behind one interface, `src/host.ts`; the desktop implementation is `src/hostTauri.ts`, and a web build adds its own.

| Capability | Desktop (Tauri) | Web (static site, installable PWA) |
|---|---|---|
| Send requests | Rust `reqwest`: any server, all headers, redirects, timing, proxy, custom CA, mTLS | Browser `fetch`: only servers that allow CORS; cannot set `Host`, `Cookie`, `Origin` or `User-Agent`; no manual redirects, timing breakdown, proxy or certificates. Full desktop behaviour through the **agent** (below) |
| Collections | Folder on disk, one file per request | Chromium: a real folder via the File System Access API, same files, so git still works. Firefox and Safari: browser storage plus import/export |
| Environments, OAuth tokens | Webview storage | Browser storage, per site; clearing site data deletes it, so offer export |
| Scripts, runner, importers, snippets, dynamic variables, examples | Full | Full: all pure TypeScript, and scripts already run in a Web Worker. The runner needs a working send path |
| OAuth 2.0 | Loopback listener on 127.0.0.1 | Redirect back to a callback page of the app itself. The token call needs CORS or the agent. Warn before a client secret is typed into a browser |
| Mock server, webhook receiver | Local listener | Not possible in a browser: runs through the agent or the CLI |
| Offline | Always | After first load, from the PWA cache |

**Getting around CORS** (the one hard web problem), in the order to build:
1. **Direct** — the default, no setup. When the browser blocks a call, say so plainly and point to option 2.
2. **Agent** — the desktop app (later also the CLI) listens on 127.0.0.1 and sends on the web app's behalf, giving full desktop behaviour. It must be safe: off by default, a pairing token typed into the web app, requests accepted only from the web app's origin. Otherwise any web page could make the user's computer send requests into their internal network.
3. **Self-hosted relay** — a small server (container image) for teams. v2.

Not planned: a relay hosted by the project, because it would see everybody's tokens and traffic.

Browser behaviour to verify before building the agent: whether Chrome asks permission for a public page to reach localhost, and whether Safari blocks an https page from calling `http://127.0.0.1`.

**Phasing**
- **Phase 0 (done):** the host interface (`src/host.ts`), and the final request (variable substitution, auth, body) also built in TypeScript (`src/request.ts`, shared test cases with the Rust version), used by the command line and the web app. The desktop app still sends through Rust; both builders are held to the same test cases. The web has its own host implementation (`src/hostWeb.ts`).
- **Web alpha (built):** static web build, direct fetch, browser-storage collections, import/export, and a clear message when CORS blocks a call. Done when the MVP's real Postman collection imports and runs in the browser against a CORS-enabled API with the same pass/fail results as on desktop.
- **v1:** the agent with pairing, File System Access folders, the OAuth callback page, PWA install.
- **v2:** self-hosted relay; mock server through the agent.

### Phase 1 – MVP (rough estimate: 8–12 weeks, 2–3 devs)
| Area | Included |
|---|---|
| A Request builder | All HTTP methods, params/path vars, headers, all body types including multipart files, request settings |
| B Auth | None, API key, Bearer, Basic, Digest, OAuth 2.0 (auth code + PKCE, client credentials, refresh), inheritance |
| C Response | Pretty/raw/preview, highlighting, headers/cookies, status/time/size, timing breakdown, save as example |
| E Organization | Collections, folders, tabs, history, search (single local workspace) |
| F Variables | Global / collection / environment / local scopes; `{{var}}` highlighting and autocomplete; secret masking; dynamic `$` vars |
| G Scripting | Request-level pre-request and test scripts; core `pm.*` (variables, test/expect, sendRequest); lodash, crypto-js, uuid |
| M Codegen | cURL import/export, plus 6 snippet targets (JS fetch, axios, Python, Go, Java, C#) |
| N Import/Export | Postman v2.1 and Collection 3.0 (YAML) collections and environments, cURL, `.env` files; export to native and Postman formats |
| R Platform | Desktop app (Windows/macOS/Linux), dark/light themes, shortcuts, command palette, console log. The web app follows right after (see "Platforms: Desktop + Web") |

**MVP is done when** a real Postman collection (v2.1, and the same collection exported as Collection 3.0) that uses env vars, OAuth2 and test scripts imports cleanly and runs with the same pass/fail results as in Postman.

**Checked 2026-12-28:** met for v2.1 with a made-up 7-request collection: the same 12 passes and 1 planned failure in Postman’s desktop runner and here. Its Collection 3.0 form, converted by Postman’s CLI, imports the same and gives the same results here. A folder written by the desktop app (2026-12-30) imports the same as the v2.1 file.

**Status 2026-12-28:** 9 of the 11 Phase 1 tickets are done. Open: P1-R (run the macOS and Linux installers) and P1-W (a real collection against a CORS-enabled API).

### Phase 1 tickets

One ticket per row of the MVP table, then the host interface and the web alpha. What each covers is its row above;
status is in [PROGRESS.md](PROGRESS.md).

| Ticket | Title | Done when |
|---|---|---|
| P1-A | Request builder | Every method, params and path variables, headers and each body type (with files) send what the editor shows, under the request's settings |
| P1-B | Auth | Each listed type reaches the server, OAuth 2.0 gets and refreshes tokens, and "inherit from parent" resolves |
| P1-C | Response | A response can be read pretty, raw or as a preview, with headers, cookies, status, time, size and timing, and saved as an example |
| P1-E | Organization | Requests are saved in collections and folders, opened in tabs, and found again through history and search |
| P1-F | Variables | `{{var}}` resolves by scope, is highlighted and completed, secrets are masked and dynamic `$` variables are filled |
| P1-G | Scripting | Pre-request and test scripts run with the listed `pm.*` calls and libraries, and show pass or fail |
| P1-M | Code generation | cURL imports and exports, and the 6 snippet targets give code that sends the same request |
| P1-N | Import and export | Postman v2.1 and Collection 3.0 collections and environments, cURL and `.env` import; export to both formats imports again |
| P1-R | Platform | Installers for Windows, macOS and Linux install and start; themes, shortcuts, command palette and console work |
| P1-H | Host interface | The UI reaches the platform only through `src/host.ts`, and a test holds the desktop and web hosts to the same calls |
| P1-W | Web alpha | A real Postman collection imports and runs in the browser against a CORS-enabled API with the same pass/fail results as on desktop |

The MVP as a whole is done under the sentence below the table: the same pass/fail results as in Postman.

### Phase 2 – v1.0 (≈ 3 more months)
- **Scripting depth:** folder- and collection-level scripts, `setNextRequest`, full `pm` API parity (including `pm.execution.runRequest`), more libraries (cheerio, ajv, xml2js, moment), snippets panel
- **Collection Runner:** iterations, delay, CSV/JSON data files, results view, JUnit/HTML/JSON reporters; errors (network, script, timeout) listed apart from failed tests; console output per request; OAuth 2.0 tokens fetched for each run without a pre-request script
- **CLI (Newman-compatible):** `run <collection> -e <env> -d <data> --reporters`, CI-friendly exit codes, a GitHub Action example; also `request` (send one request) and `lint`; installable with npm and shipped inside the desktop app
- **Protocols:** GraphQL (introspection, schema autocomplete), WebSocket, SSE
- **Network:** HTTP/SOCKS proxy, custom CA, client certs (mTLS), cookie manager UI
- **More auth types:** AWS SigV4, OAuth 1.0, NTLM, JWT
- **Import:** OpenAPI 3.x → collection, plus HAR and Insomnia exports (beyond what Postman imports)
- **Postman formats:** keep Collection 3.0 import and export working as Postman changes it
- **Docs:** static HTML docs generated from a collection
- **Git workflow:** collections are plain files, so version control works out of the box. Add a built-in git status/commit panel.
- **Secret protection:** a secret variable keeps its value outside the collection files (OS keychain or a git-ignored file) and the files hold only a reference. Warn before a detected secret (token, key, password) is committed. This matters most because collections are plain files in git.

### Phase 2 tickets

What each covers is its bullet above; status is in [PROGRESS.md](PROGRESS.md).

| Ticket | Title | Done when |
|---|---|---|
| P2-1 | Scripting depth | Folder and collection scripts, `setNextRequest`, `pm.execution.runRequest`, the extra libraries and a snippets panel work in the app and the command line |
| P2-2 | Collection runner | Iterations, delay, data files and a results view; JUnit, HTML and JSON reports; errors listed apart from failed tests |
| P2-3 | Command line | `run`, `request` and `lint`, installable from npm and shipped in the desktop app |
| P2-4 | Protocols | GraphQL with schema completion, WebSocket and SSE |
| P2-5 | Network | Proxy, custom CA, client certificates and a cookie manager |
| P2-6 | More auth types | AWS SigV4, OAuth 1.0, NTLM and JWT |
| P2-7 | More imports | OpenAPI 3.x, HAR and Insomnia |
| P2-8 | Postman formats | Collection 3.0 import and export keep working with Postman's own files |
| P2-9 | Docs | Static HTML docs from a collection |
| P2-10 | Git workflow | A git status and commit panel |
| P2-11 | Secret protection | Secret values are kept outside the collection files, and committing a detected secret warns first |

**Status 2026-12-28:** built, needing checks against real files or services: P2-2, P2-8, P2-9, P2-10. In part: P2-3 (npm; added to the desktop installers 2026-12-30), P2-4 (WebSocket and SSE are blocked in the desktop app by its security policy), P2-5 (no proxy or certificates in the command line), P2-6 (NTLM, added 2026-12-30; real services still to check). P2-1 and P2-7 closed 2026-12-30. P2-11 closed 2026-12-30 (encrypted values, key in the OS keychain); details are in [PROGRESS.md](PROGRESS.md).

### Phase 3 – v2 (later, or community-driven)
- **Mock server:** local mocks from saved examples, with match rules and delays, also runnable from the CLI. Then: mocks with script-defined logic and state, mocks generated from an OpenAPI spec, several mocks grouped into one "simulation" with injected delays and errors, and pass-through of unmatched requests to the real server
- **More protocols:** gRPC (proto + reflection, streaming), Socket.IO, MQTT, SOAP helpers, Kafka, MCP requests (tools, prompts, resources, events, OAuth sign-in), AI requests (any model through an OpenAI-compatible endpoint, so local models work)
- **Webhook testing:** a local endpoint that records incoming webhooks, shows payloads, forwards them to localhost and checks signatures (Stripe, GitHub and Slack styles). A public URL only through a tunnel the user brings.
- **Datasets:** named, reusable data sources (CSV, JSON, Excel; SQL databases later) with saved queries, used by the runner, load tests, mocks and scripts
- **Script packages:** `pm.require` for shared local scripts and npm/JSR packages; decide how packages are fetched and sandboxed first
- **API design:** OpenAPI editor with Spectral linting, spec ↔ collection sync, multi-file specs, contract tests
- **Response visualizer** (sandboxed HTML templates)
- **Basic load testing:** virtual users, ramp-up, p95 latency; re-run the existing `pm.test` assertions under load, headless from the CLI, with setup and teardown collections
- **Plugin system:** auth helpers, codegen targets, importers, themes
- **Optional self-hosted sync server** for team sharing (CRDT- or git-backed), with role-based access control
- **AI assistant (bring your own API key):** generates tests, explains responses, writes docs, explains failing runs; coding agents (Claude Code, Cursor, Codex) can drive collections through an MCP server and the CLI
- **Interactive docs (optional):** docs pages with runnable requests
- **Secrets integration:** OS keychain, 1Password/HashiCorp Vault CLI

### Out of scope (not cloned)
- Postman cloud account, Public API Network, marketplace
- Hosted monitors (instead, run the CLI from the user's cron or CI)
- Enterprise SSO/SCIM, audit logs, governance dashboards
- Flows (visual no-code builder) and the browser Interceptor extension (revisit after v2)
- Partner workspaces, billing
- A CORS relay or proxy hosted by the project
- Portfolio features: API Catalog, Context Graph, Application Inventory, governance and lifecycle reports, API security insights
- Organizations, service accounts, private runners, credits and plan management, Sandbox workspaces
- Cloud-hosted load tests, cloud-run agents and agent automations triggered from GitHub
- Slack, Teams and Jira connections on monitors (use the CLI in CI instead)
- SDK generation from specs (Postman's SDK Generator)

---

## 3. Priority matrix (value vs effort)

| Feature | User value | Effort | Phase |
|---|---|---|---|
| Request builder + response viewer | Very high | Medium | MVP |
| Postman v2.1 import | Very high (migration) | Medium | MVP |
| Collection 3.0 (YAML) import | High (migration) | Low–Medium | MVP |
| Env/variables | Very high | Low–Medium | MVP |
| `pm.*` script compatibility | High | **High** | Core in MVP, full in v1 |
| OAuth 2.0 | High | Medium | MVP |
| Secret protection (values outside the files, commit warning) | High | Medium | v1 |
| Web app, direct fetch | High (nothing to install) | Medium | After MVP |
| Web agent (gets around CORS) | High for web users | Medium | v1 |
| Collection runner + CLI | High | Medium | v1 |
| GraphQL / WebSocket | Medium–High | Medium | v1 |
| Mock server | Medium | Medium | v2 |
| MCP and AI requests | Medium–High | Medium | v2 |
| Webhook testing | Medium | Medium | v2 |
| gRPC | Medium | High | v2 |
| Team sync | Medium | **Very high** | v2 (optional) |
| Monitors / cloud | Low for OSS | Very high | Out |

## 4. Main risks
1. **Script sandbox parity:** the `pm` API is large. Build a compatibility test suite from real exported collections.
2. **OAuth2 edge cases:** browser callback handling, token refresh, and many provider quirks.
3. **Trademark:** keep "Postman" out of the name and logo. Saying "imports Postman collections" is fine.
4. **Scope creep and differentiation:** Bruno, Hoppscotch, Insomnia and Yaak already exist. Study them, and pick the one or two things this project does better.
5. **CORS on the web:** a browser can't do everything a desktop HTTP engine can. Set expectations in the UI and make the agent the answer, not a patchwork of workarounds.
6. **Agent security:** a local service that sends requests for web pages is a real attack surface (any website, DNS rebinding). Keep it on loopback, off by default, with a pairing token and an origin check, and have it reviewed before release.
7. **Formats keep moving:** Collection 3.0 is new, and its schema was not reviewed for this scope. Build the importer against real exports, and expect Postman to keep changing formats.
8. **Free vs paid is still shifting:** per its release notes, Postman puts Datasets, webhook testing, shared secrets and Kafka in runs on paid plans, and said more plan details were coming. Free local versions of those are candidates to differentiate on. Recheck before announcing any.

## 5. Next steps
- Phase 0 is settled: the Tauri shell, one `<name>.req.json` file per request, and request building ported to TypeScript (`src/request.ts`, used by the command line and the web app), and a host interface between the UI and the platform (`src/host.ts`). The desktop app still sends through Rust, and both builders are held to the same test cases.
- Phase 1 is broken into tickets (see [Phase 1 tickets](#phase-1-tickets)), and so is Phase 2 (see [Phase 2 tickets](#phase-2-tickets)).
- Collect 5–10 real exported Postman collections to use as the import and `pm.*` compatibility test suite. Include some exported as Collection 3.0 (YAML), and read its format spec first.
