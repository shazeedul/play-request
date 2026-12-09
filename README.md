# Play Request

Open-source, local-first API client (Tauri + Rust + React). See [SCOPE.md](SCOPE.md) for the feature plan.

## Run

Needs Node 22.18+ (for running the TypeScript tests), pnpm, and Rust with the Tauri prerequisites: https://tauri.app/start/prerequisites/

```sh
pnpm install
pnpm tauri dev   # run the app
pnpm test        # frontend + CLI + Rust tests
```

## Command line

Runs a collection without the app, for CI (Node 22.18+). The collection is a folder in the app's format, or a Postman
collection `.json` file; the environment is `key: value` lines or a Postman environment `.json`.

```sh
pnpm cli run ./my-collection -e dev.env -d people.csv -r cli,junit --bail
pnpm cli run export.postman_collection.json -e prod.postman_environment.json
pnpm cli --help
```

Exit code 0 when everything passed, 1 when a request or test failed, 2 when the command or a file was wrong. Reports:
`cli` (terminal), `json` and `junit`. Not supported yet: OAuth 2.0 authorization code (it needs the app's browser
sign-in; client credentials work), and a `GET` with a body.
