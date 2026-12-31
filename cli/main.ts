#!/usr/bin/env node
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import pkg from "../package.json" with { type: "json" };
import { htmlReport } from "../src/htmlReport.ts";
import { iterationTotal, runCollection, type Step } from "../src/runner.ts";
import { oneLine } from "../src/vars.ts";
import { fillDynamic } from "../src/dynamic.ts";
import { sendWithScripts } from "../src/pipeline.ts";
import { makeAuthFor } from "./auth.ts";
import { UsageError } from "./errors.ts";
import { lint } from "./lint.ts";
import { openCollection, readData, readEnvironment } from "./inputs.ts";
import { formatStep, formatSummary, jsonReport, junitReport } from "./report.ts";
import { makeRun } from "./scripts.ts";
import { readVia } from "./network.ts";
import { send } from "./send.ts";
import type { Payload } from "../src/request.ts";

const HELP = `play-request: run a collection from the command line

Usage:
  play-request run <collection> [options]
  play-request request <url> [-X <method>] [-H "Name: value"] [--body <text>] [-i] [-e <file>] [--env-var <key=value>] [-g <file>]
  play-request lint <collection>

The proxy and certificate options work with \`run\` and \`request\`.
\`request\` sends one request and prints the response body (-i adds the status and headers); it fails on a 4xx or 5xx.
\`lint\` checks a collection's files, JSON bodies and script syntax without sending anything.

<collection> is a collection folder (the app's own format), a Postman Collection v3 folder (YAML files), or a Postman collection .json file.

Options:
  -e, --environment <file>        environment: "key: value" lines, a Postman environment (.json or .environment.yaml), or a .env file
      --env-var <key=value>       set one variable, taking priority over the environment (repeat for more)
  -g, --globals <file>            globals, in any of the environment's formats: every request sees them, below the
                                  environment and the collection's variables
  -d, --iteration-data <file>     CSV or JSON data file; one row per iteration
  -n, --iteration-count <n>       times to run the collection (with data: at most the number of rows)
      --delay-request <ms>        wait between requests
      --folder <name>             run only this folder or request (repeat for more)
      --bail                      stop at the first failed request or test
  -r, --reporters <list>          cli, json, junit, html (comma separated; default cli)
      --reporter-json-export <f>  where the json report goes (default play-request-results.json)
      --reporter-junit-export <f> where the junit report goes (default play-request-results.xml)
      --reporter-html-export <f>  where the html report goes (default play-request-results.html)
      --export-environment <file> write the environment, as scripts left it, after the run
      --export-globals <file>     write the globals, as scripts left them, after the run
      --no-color                  no colors in the terminal output
      --proxy <url>               send through this proxy: http://, socks5:// or socks5h://, with user:password@ if needed
      --no-proxy <hosts>          hosts reached directly, comma separated (default localhost,127.0.0.1,::1)
      --ssl-extra-ca-certs <f>    PEM file of extra certificate authorities to trust
      --ssl-client-cert <f>       PEM client certificate to show the server
      --ssl-client-key <f>        its PEM key (without a passphrase)
  -h, --help                      show this help
  -v, --version                   show the version

Exit code: 0 when everything passed, 1 when a request or test failed, 2 when the command or a file was wrong.
OAuth 2.0 client credentials work; authorization code needs the app (a browser sign-in).
`;

const REPORTERS = ["cli", "json", "junit", "html"];

function whole(name: string, value: string | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`${name} must be a whole number, ${min} or more.`);
  return n;
}

/** `--env-var key=value` pairs as environment lines. */
const envVars = (pairs: string[] = []) =>
  pairs.map((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 1) throw new UsageError(`--env-var takes key=value, not "${pair}".`);
    return `${pair.slice(0, eq).trim()}: ${oneLine(pair.slice(eq + 1))}`;
  });

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

type Send = (p: Payload) => ReturnType<typeof send>;
type One = { method?: string; header?: string[]; body?: string; include?: boolean; environment?: string; globals?: string; "env-var"?: string[] };

/** The `request` command. */
async function sendOne(url: string, values: One, send: Send): Promise<number> {
  const vars = [...envVars(values["env-var"]), values.environment ? readEnvironment(values.environment) : "", values.globals ? readEnvironment(values.globals) : ""];
  // The same steps as `run`, with no scripts: {{$guid}} and the like, cookies and redirects behave alike.
  const { res, error } = await sendWithScripts({
    name: "request",
    request: {
      method: (values.method ?? (values.body === undefined ? "GET" : "POST")).toUpperCase(),
      url,
      headers: (values.header ?? []).join("\n"),
      // {{$randomInt}} without quotes is only JSON once filled in
      bodyType: values.body === undefined ? "none" : isJson(fillDynamic(values.body)) ? "json" : "text",
      body: values.body ?? "",
      auth: { type: "none" },
    },
    preScript: "",
    testScript: "",
    vars: vars.filter(Boolean).join("\n"),
    send,
    run: makeRun(send),
  });
  if (!res) {
    process.stderr.write(`play-request: ${error}\n`);
    return 1;
  }
  if (values.include) process.stdout.write([`${res.status} ${res.statusText}`, ...res.headers.map(([k, v]) => `${k}: ${v}`), "", ""].join("\n"));
  process.stdout.write(res.body);
  return res.status >= 400 ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        environment: { type: "string", short: "e" },
        globals: { type: "string", short: "g" },
        "env-var": { type: "string", multiple: true },
        "iteration-data": { type: "string", short: "d" },
        "iteration-count": { type: "string", short: "n" },
        "delay-request": { type: "string" },
        folder: { type: "string", multiple: true },
        method: { type: "string", short: "X" },
        header: { type: "string", short: "H", multiple: true },
        body: { type: "string" },
        include: { type: "boolean", short: "i" },
        bail: { type: "boolean" },
        reporters: { type: "string", short: "r" },
        "reporter-json-export": { type: "string" },
        "reporter-junit-export": { type: "string" },
        "reporter-html-export": { type: "string" },
        "export-environment": { type: "string" },
        "export-globals": { type: "string" },
        "no-color": { type: "boolean" },
        proxy: { type: "string" },
        "no-proxy": { type: "string" },
        "ssl-extra-ca-certs": { type: "string" },
        "ssl-client-cert": { type: "string" },
        "ssl-client-key": { type: "string" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = args;
  if (values.help) return process.stdout.write(HELP), 0;
  if (values.version) return process.stdout.write(pkg.version + "\n"), 0;
  const [command, target, ...extra] = positionals;
  const via = readVia(values);
  const sendVia: Send = (p) => send(p, via);
  if (command === "request") {
    if (!target || extra.length) throw new UsageError("Give one URL: play-request request <url>");
    return sendOne(target, values, sendVia);
  }
  if (command === "lint") {
    if (!target || extra.length) throw new UsageError("Give the collection to check: play-request lint <collection>");
    const source = openCollection(target);
    for (const note of source.notes) process.stderr.write(`Note: ${note}\n`);
    const problems = await lint(source);
    process.stdout.write([...problems, `${source.label}: ${source.names.length} request(s), ${problems.length} problem(s)`].join("\n") + "\n");
    return problems.length ? 1 : 0;
  }
  if (command !== "run") throw new UsageError(command ? `Unknown command "${command}".` : "Missing command.");
  if (!target || extra.length) throw new UsageError("Give the collection to run: play-request run <collection>");

  // Commas or spaces: PowerShell turns an unquoted `cli,junit` into two arguments, which arrive here joined by a space.
  const reporters = (values.reporters ?? "cli").split(/[\s,]+/).filter(Boolean);
  const unknown = reporters.filter((r) => !REPORTERS.includes(r));
  if (unknown.length || !reporters.length) throw new UsageError(`Unknown reporter "${unknown[0] ?? ""}". Use ${REPORTERS.join(", ")}.`);
  const delayMs = whole("--delay-request", values["delay-request"], 0, 0);

  const source = openCollection(target);
  const rows = values["iteration-data"] ? readData(values["iteration-data"]) : [];
  const count = values["iteration-count"];
  const iterations = count === undefined ? undefined : whole("--iteration-count", count, 1, 1);
  const overrides = envVars(values["env-var"]);
  // The first definition of a variable wins: --env-var, then the environment file, then the folders' and the collection's
  // own variables (read from the collection as each request runs), then the globals.
  const vars = [...overrides, values.environment ? readEnvironment(values.environment) : "", source.vars].filter(Boolean).join("\n");
  const globals = values.globals ? readEnvironment(values.globals) : "";

  let names = source.names;
  if (values.folder?.length) {
    const wanted = values.folder.map((f) => f.replace(/\/+$/, ""));
    for (const f of wanted) if (!names.some((n) => n === f || n.startsWith(f + "/"))) throw new UsageError(`No request or folder named "${f}" in this collection.`);
    names = names.filter((n) => wanted.some((f) => n === f || n.startsWith(f + "/")));
  }
  if (!names.length) throw new UsageError("This collection has no requests.");

  const color = !values["no-color"] && !process.env.NO_COLOR && process.stdout.isTTY === true;
  const total = iterationTotal(iterations, rows.length);
  const multi = total > 1;
  const show = reporters.includes("cli");
  const out = (s: string) => process.stdout.write(s + "\n");
  for (const note of source.notes) process.stderr.write(`Note: ${note}\n`);
  if (show) out(`${source.label}: ${names.length} request(s)${multi ? `, ${total} iterations` : ""}\n`);

  let stop = false;
  process.once("SIGINT", () => (stop = true));
  const steps: Step[] = [];
  const started = Date.now();
  const result = await runCollection({
    names,
    all: async () => source.names,
    load: source.load,
    vars,
    globals,
    options: { iterations, delayMs, stopOnFailure: !!values.bail, data: rows },
    send: sendVia,
    run: makeRun(sendVia),
    authFor: makeAuthFor(sendVia),
    loadFolder: source.loadFolder,
    onStep: (step) => {
      steps.push(step);
      if (show) out(formatStep(step, { color, multi }));
    },
    onVars: () => {},
    shouldStop: () => stop,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
  const ms = Date.now() - started;

  if (show) out(formatSummary(steps, ms, result.endedBy, { color, multi }));
  if (reporters.includes("json")) writeFileSync(values["reporter-json-export"] ?? "play-request-results.json", JSON.stringify(jsonReport(steps, { collection: source.label, endedBy: result.endedBy, ms }), null, 2) + "\n");
  if (reporters.includes("junit")) writeFileSync(values["reporter-junit-export"] ?? "play-request-results.xml", junitReport(steps, source.label, ms, multi));
  if (reporters.includes("html")) writeFileSync(values["reporter-html-export"] ?? "play-request-results.html", htmlReport(steps, { collection: source.label, endedBy: result.endedBy, ms }));
  if (values["export-environment"]) writeFileSync(values["export-environment"], result.vars + "\n");
  if (values["export-globals"]) writeFileSync(values["export-globals"], result.globals + "\n");
  return steps.some((s) => !s.ok) || result.endedBy !== "done" ? 1 : 0;
}

const exit = (code: number) => process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
main(process.argv.slice(2)).then(exit, (e) => {
  if (e instanceof UsageError) process.stderr.write(`play-request: ${e.message}\nRun play-request --help for usage.\n`);
  else process.stderr.write(`play-request: ${e instanceof Error ? e.stack ?? e.message : String(e)}\n`);
  exit(e instanceof UsageError ? 2 : 1);
});
