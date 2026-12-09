# Postman Feature Analysis & Open-Source Clone Scope

## Context
This project is an open-source API client in the spirit of Postman. This document:
- lists what Postman offers,
- ranks each feature by its value to an open-source clone,
- turns that ranking into a phased scope: MVP → v1 → v2 → out of scope.

> **Source note:** the inventory below comes from Postman's documented features as of mid-2026. It was not checked against live docs. Skim Postman's current release notes before turning this into tickets.
>
> **Naming/IP note:** copy the *workflows*, not the brand. Use your own name, logo and UI, and your own collection format. Support import/export of Postman Collection v2.1, which has a publicly documented JSON schema.

---

## 1. Postman feature inventory (grouped by domain)

| # | Domain | Postman features |
|---|---|---|
| A | **Request building** | HTTP methods; URL and query-param editor; path variables (`:id`); headers (bulk edit, presets); body: none / form-data (files) / x-www-form-urlencoded / raw (JSON, XML, text, HTML, JS) / binary / GraphQL; cookie manager; request settings (SSL verify, redirects, timeouts, encoding) |
| B | **Auth** | No auth, API key, Bearer, Basic, Digest, OAuth 1.0, OAuth 2.0 (auth code, PKCE, client credentials, implicit, password, token refresh), Hawk, AWS SigV4, NTLM, Akamai EdgeGrid, JWT Bearer, ASAP; auth inherited from collection/folder |
| C | **Response viewer** | Pretty/raw/preview views; syntax highlighting; search; JSON path filter; headers, cookies, status, time, size; timing breakdown (DNS/TCP/TLS/TTFB); save response as example; visualizer (Handlebars templates); download file responses |
| D | **Protocols** | REST/HTTP, GraphQL (schema introspection, autocomplete), WebSocket, Socket.IO, gRPC (proto/reflection, all 4 streaming modes), MQTT, SOAP/XML over HTTP, Server-Sent Events, AI/LLM requests and MCP request types |
| E | **Organization** | Workspaces (personal/team/partner/public); collections → folders → requests; tabs, drafts, history; search; forking, pull requests and merging for collections; version tags; comments |
| F | **Variables & environments** | Scopes: global, collection, environment, data, local; initial vs current value; secret type; Vault (local secrets, plus 1Password/Azure/AWS/HashiCorp integrations); dynamic vars (`{{$guid}}`, `{{$randomEmail}}`, etc., backed by faker) |
| G | **Scripting** | Pre-request and post-response (test) scripts at request/folder/collection level; `pm.*` sandbox API (variables, request mutation, `pm.sendRequest`, `pm.test`, chai-style `pm.expect`); built-in libraries (lodash, moment, crypto-js, cheerio, ajv, tv4, xml2js, uuid, csv-parse); Package Library (reusable scripts); `setNextRequest` flow control; snippets |
| H | **Testing & running** | Collection Runner (iterations, delay, CSV/JSON data files, run order, persist vars); test results and export; performance testing (virtual users, load profiles); Newman CLI; Postman CLI; CI integration (GitHub Actions, Jenkins, etc.) |
| I | **Mock servers** | Mocks built from collection examples; matching on method/path/headers/body; private mocks (API key); response delays |
| J | **Monitors** | Scheduled cloud runs of collections, run regions, alerts (email/Slack), run history |
| K | **API design** | API Builder: OpenAPI 2/3/3.1, RAML, GraphQL SDL, AsyncAPI, protobuf; schema editor with linting; generate a collection from a spec; contract tests; versioning; API governance rules |
| L | **Documentation** | Docs generated automatically from collections; markdown descriptions; publishing public docs; code samples inside docs |
| M | **Code generation** | Request → code snippets (cURL, JS fetch/axios, Python requests, Go, Java, C#, PHP, Ruby, Swift, etc.); cURL import |
| N | **Import/Export** | Postman collections, environments and data dumps; OpenAPI 2/3/3.1, RAML, WSDL, GraphQL, protobuf, cURL; Git repo sync (GitHub/GitLab/Bitbucket/Azure DevOps); JSON export |
| O | **Collaboration** | Real-time team workspaces, roles/permissions, activity feed, comments, share links, Public API Network, Private API Network, SSO/SCIM, audit logs |
| P | **Network/tools** | Proxy (traffic capture), Interceptor (browser extension), cookie sync, certificates (CA + client certs/mTLS), Postman Console (raw request log), Flows (visual no-code workflows) |
| Q | **AI** | Postbot / Postman AI agent (writes tests, explains responses, fixes scripts, generates docs); AI Agent Builder; MCP server generation |
| R | **Platform** | Desktop app (Electron); web app (uses a desktop agent to get around CORS); cloud sync; offline Lightweight API Client mode; theming; keyboard shortcuts; settings |

---

## 2. Scope for the open-source clone

Guiding principles:
- **Local-first:** files on disk, git-friendly, no account required.
- **Plain-text collection format.**
- **Postman v2.1 import/export**, so users can move over easily.

### Phase 0 – Architecture decisions
- **App shell:** pick Electron + TypeScript + React if matching Postman's `pm.*` script behavior matters most (Node runtime). Pick Tauri (Rust core) if binary size and memory matter most.
- **HTTP engine:** runs in the main process (Node `undici`, or Rust `reqwest`). That avoids CORS limits and gives full timing, cookie jar, proxy and certificate control.
- **Storage:** one folder per collection, one YAML/JSON file per request, so changes diff cleanly in git (like Bruno). SQLite holds history and caches only.
- **Script sandbox:** `isolated-vm` or a QuickJS worker that exposes a `pm`-compatible API.
- **Monorepo packages:**
  - `core`: models, runner, scripting
  - `app`: UI
  - `cli`: a Newman equivalent
  - `mock`: mock server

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
| N Import/Export | Postman v2.1 collections and environments, cURL; export to native and Postman formats |
| R Platform | Desktop app (Windows/macOS/Linux), dark/light themes, shortcuts, console log |

**MVP is done when** a real Postman v2.1 collection that uses env vars, OAuth2 and test scripts imports cleanly and runs with the same pass/fail results as in Postman.

### Phase 2 – v1.0 (≈ 3 more months)
- **Scripting depth:** folder- and collection-level scripts, `setNextRequest`, full `pm` API parity, more libraries (cheerio, ajv, xml2js, moment), snippets panel
- **Collection Runner:** iterations, delay, CSV/JSON data files, results view, JUnit/HTML/JSON reporters
- **CLI (Newman-compatible):** `run <collection> -e <env> -d <data> --reporters`, CI-friendly exit codes, a GitHub Action example
- **Protocols:** GraphQL (introspection, schema autocomplete), WebSocket, SSE
- **Network:** HTTP/SOCKS proxy, custom CA, client certs (mTLS), cookie manager UI
- **More auth types:** AWS SigV4, OAuth 1.0, NTLM, JWT
- **Import:** OpenAPI 3.x → collection, plus HAR and Insomnia exports (beyond what Postman imports)
- **Docs:** static HTML docs generated from a collection
- **Git workflow:** collections are plain files, so version control works out of the box. Add a built-in git status/commit panel.

### Phase 3 – v2 (later, or community-driven)
- **Mock server:** local mocks from saved examples, with match rules and delays, also runnable from the CLI
- **More protocols:** gRPC (proto + reflection, streaming), Socket.IO, MQTT, SOAP helpers
- **API design:** OpenAPI editor with Spectral linting, spec ↔ collection sync, contract tests
- **Response visualizer** (sandboxed HTML templates)
- **Basic load testing:** virtual users, ramp-up, p95 latency
- **Plugin system:** auth helpers, codegen targets, importers, themes
- **Optional self-hosted sync server** for team sharing (CRDT- or git-backed), with role-based access control
- **AI assistant (bring your own API key):** generates tests, explains responses, writes docs; optional MCP client requests
- **Secrets integration:** OS keychain, 1Password/HashiCorp Vault CLI

### Out of scope (not cloned)
- Postman cloud account, Public API Network, marketplace
- Hosted monitors (instead, run the CLI from the user's cron or CI)
- Enterprise SSO/SCIM, audit logs, governance dashboards
- Flows (visual no-code builder) and the browser Interceptor extension (revisit after v2)
- Partner workspaces, billing

---

## 3. Priority matrix (value vs effort)

| Feature | User value | Effort | Phase |
|---|---|---|---|
| Request builder + response viewer | Very high | Medium | MVP |
| Postman v2.1 import | Very high (migration) | Medium | MVP |
| Env/variables | Very high | Low–Medium | MVP |
| `pm.*` script compatibility | High | **High** | Core in MVP, full in v1 |
| OAuth 2.0 | High | Medium | MVP |
| Collection runner + CLI | High | Medium | v1 |
| GraphQL / WebSocket | Medium–High | Medium | v1 |
| Mock server | Medium | Medium | v2 |
| gRPC | Medium | High | v2 |
| Team sync | Medium | **Very high** | v2 (optional) |
| Monitors / cloud | Low for OSS | Very high | Out |

## 4. Main risks
1. **Script sandbox parity:** the `pm` API is large. Build a compatibility test suite from real exported collections.
2. **OAuth2 edge cases:** browser callback handling, token refresh, and many provider quirks.
3. **Trademark:** keep "Postman" out of the name and logo. Saying "imports Postman collections" is fine.
4. **Scope creep and differentiation:** Bruno, Hoppscotch, Insomnia and Yaak already exist. Study them, and pick the one or two things this project does better.

## 5. Next steps
- Settle the Phase 0 decisions, especially Electron vs Tauri and the on-disk collection format.
- Break Phase 1 into tickets, one per row of the MVP table.
- Collect 5–10 real exported Postman collections to use as the import and `pm.*` compatibility test suite.
