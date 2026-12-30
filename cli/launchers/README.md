# play-request (command line)

Runs API collections from the terminal and in CI: the command line of [play-request](https://github.com/shazeedul/play-request),
an open-source API client. A collection is a play-request folder, a Postman Collection v3 folder or a Postman collection
`.json` file. Needs Node 22 or newer.

```sh
pnpm dlx play-request run ./my-collection -e ci.env -r cli,junit
pnpm dlx play-request request https://example.com -i
pnpm dlx play-request lint ./my-collection
pnpm dlx play-request --help
```

Pre-request and test scripts run with the `pm` API. Exit code 0 when everything passed, 1 when a request or test failed,
2 when the command or a file was wrong.
