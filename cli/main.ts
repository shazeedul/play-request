#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { runCollection, type Step } from "../src/runner.ts";
import { oneLine } from "../src/vars.ts";
import { makeAuthFor } from "./auth.ts";
import { UsageError } from "./errors.ts";
import { openCollection, readData, readEnvironment } from "./inputs.ts";
import { formatStep, formatSummary, jsonReport, junitReport } from "./report.ts";
import { makeRun } from "./scripts.ts";
import { send } from "./send.ts";

const HELP = `play-request: run a collection from the command line

Usage:
  play-request run <collection> [options]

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
  -r, --reporters <list>          cli, json, junit (comma separated; default cli)
      --reporter-json-export <f>  where the json report goes (default play-request-results.json)
      --reporter-junit-export <f> where the junit report goes (default play-request-results.xml)
      --export-environment <file> write the environment, as scripts left it, after the run
      --export-globals <file>     write the globals, as scripts left them, after the run
      --no-color                  no colors in the terminal output
  -h, --help                      show this help
  -v, --version                   show the version

Exit code: 0 when everything passed, 1 when a request or test failed, 2 when the command or a file was wrong.
OAuth 2.0 client credentials work; authorization code needs the app (a browser sign-in).
`;

const REPORTERS = ["cli", "json", "junit"];

function whole(name: string, value: string | undefined, fallback: number, min: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`${name} must be a whole number, ${min} or more.`);
  return n;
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
        bail: { type: "boolean" },
        reporters: { type: "string", short: "r" },
        "reporter-json-export": { type: "string" },
        "reporter-junit-export": { type: "string" },
        "export-environment": { type: "string" },
        "export-globals": { type: "string" },
        "no-color": { type: "boolean" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message : String(e));
  }
  const { values, positionals } = args;
  if (values.help) return process.stdout.write(HELP), 0;
  if (values.version) return process.stdout.write(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version + "\n"), 0;
  const [command, target, ...extra] = positionals;
  if (command !== "run") throw new UsageError(command ? `Unknown command "${command}".` : "Missing command.");
  if (!target || extra.length) throw new UsageError("Give the collection to run: play-request run <collection>");

  // Commas or spaces: PowerShell turns an unquoted `cli,junit` into two arguments, which arrive here joined by a space.
  const reporters = (values.reporters ?? "cli").split(/[\s,]+/).filter(Boolean);
  const unknown = reporters.filter((r) => !REPORTERS.includes(r));
  if (unknown.length || !reporters.length) throw new UsageError(`Unknown reporter "${unknown[0] ?? ""}". Use ${REPORTERS.join(", ")}.`);
  const delayMs = whole("--delay-request", values["delay-request"], 0, 0);

  const source = openCollection(target);
  const rows = values["iteration-data"] ? readData(values["iteration-data"]) : [];
  const iterations = whole("--iteration-count", values["iteration-count"], Math.max(1, rows.length), 1);
  const overrides = (values["env-var"] ?? []).map((pair) => {
    const eq = pair.indexOf("=");
    if (eq < 1) throw new UsageError(`--env-var takes key=value, not "${pair}".`);
    return `${pair.slice(0, eq).trim()}: ${oneLine(pair.slice(eq + 1))}`;
  });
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
  const total = rows.length ? Math.min(iterations, rows.length) : iterations;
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
    load: source.load,
    vars,
    globals,
    options: { iterations, delayMs, stopOnFailure: !!values.bail, data: rows },
    send,
    run: makeRun(send),
    authFor: makeAuthFor(send),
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
