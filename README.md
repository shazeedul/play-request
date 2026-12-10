# Play Request

Open-source, local-first API client (Tauri + Rust + React). See [SCOPE.md](SCOPE.md) for the feature plan, and
[DEVELOPING.md](DEVELOPING.md) for how to set up, run, build and test it.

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

What differs from the desktop app: requests go out with the browser's `fetch`, so only servers that allow
cross-origin calls (CORS) answer, and the browser hides some response headers and won't send others. Collections are
kept in the browser: export one to keep a copy (Export), and Import brings it back. There is no mock server, and
OAuth 2.0 authorization code needs the desktop app (client credentials work if the provider allows browser calls).

## Command line

Runs a collection without the app, for CI (Node 22.18+). The collection is a folder in the app's format, a Postman
Collection v3 folder (the YAML files Postman keeps in Git), or a Postman collection `.json` file; the environment is
`key: value` lines, a Postman environment (`.json` or `.environment.yaml`), or a `.env` file.

```sh
pnpm cli run ./my-collection -e dev.env -d people.csv -r cli,junit --bail
pnpm cli run export.postman_collection.json -e prod.postman_environment.json
pnpm cli run "postman/collections/Shop API" -e postman/environments/local.environment.yaml
pnpm cli --help
```

## Importing

**Import file** takes Postman collections and environments (`.json`), a single `.environment.yaml`, a `.env` file, or a
collection exported from this app. **Import folder** takes a Postman Collection v3 folder: pick the collection's folder
(or the `postman/` folder with several collections and environments). It works the same on the desktop and in the browser.
Whatever can't be imported (collection-level scripts, GraphQL bodies, some auth types) is listed in the summary.

Exit code 0 when everything passed, 1 when a request or test failed, 2 when the command or a file was wrong. Reports:
`cli` (terminal), `json` and `junit`. Not supported yet: OAuth 2.0 authorization code (it needs the app's browser
sign-in; client credentials work), and a `GET` with a body.
