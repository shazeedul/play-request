import { errorsOf, resultsJson, summarize, type Step } from "../src/runner.ts";

export type EndedBy = "done" | "stopped" | "failure";

const paint = (on: boolean, code: number, s: string) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** What went wrong in a step, one sentence each: why it couldn't run, a script error, and every failed test. */
export function problems(step: Step): string[] {
  return [step.error, step.out.error, ...step.out.tests.filter((t) => !t.passed).map((t) => `${t.name}${t.error ? `: ${t.error}` : ""}`)].filter(Boolean);
}

/** One request's result for the terminal: its line, then each test, error and console line under it. */
export function formatStep(step: Step, o: { color: boolean; multi: boolean }): string {
  const c = o.color;
  const status = step.res ? `${step.res.status} ${step.res.statusText}`.trim() : "no response";
  const facts = [status, step.res ? size(step.res.size) : "", `${step.ms} ms`].filter(Boolean).join(", ");
  const lines = [`${step.ok ? paint(c, 32, "✓") : paint(c, 31, "✗")} ${o.multi ? `#${step.iteration} ` : ""}${step.name}  ${paint(c, 90, facts)}`];
  for (const e of [step.error, step.out.error].filter(Boolean)) lines.push(`    ${paint(c, 31, e.replace(/\n/g, "\n    "))}`);
  for (const t of step.out.tests) {
    lines.push(`  ${t.passed ? paint(c, 32, "✓") : paint(c, 31, "✗")} ${t.name}`);
    if (!t.passed && t.error) lines.push(`      ${paint(c, 90, t.error.replace(/\n/g, "\n      "))}`);
  }
  for (const l of step.out.logs) lines.push(`    ${paint(c, 90, `console.${l.level}: ${l.text}`.replace(/\n/g, "\n    "))}`);
  return lines.join("\n");
}

export function formatSummary(steps: Step[], ms: number, endedBy: EndedBy, o: { color: boolean; multi: boolean }): string {
  const c = o.color;
  const s = summarize(steps);
  const row = (label: string, total: number, bad: number) => `  ${label.padEnd(9)} ${total} total, ${bad ? paint(c, 31, `${bad} failed`) : "0 failed"}`;
  const lines = ["", row("requests", s.requests, s.failedRequests), row("tests", s.tests, s.failedTests), `  ${"time".padEnd(9)} ${(ms / 1000).toFixed(1)} s`];
  if (endedBy === "failure") lines.push("", "Stopped at the first failure.");
  if (endedBy === "stopped") lines.push("", "Interrupted.");
  // Errors (the request or a script didn't work) apart from tests that ran and failed.
  const at = (x: { iteration: number; name: string }) => `${o.multi ? `#${x.iteration} ` : ""}${x.name}`;
  const section = (title: string, list: string[]) => {
    if (list.length) lines.push("", title, ...list.map((l, i) => `  ${i + 1}. ${l}`));
  };
  section("Errors", errorsOf(steps).map((e) => `${at(e)}: ${e.error}`));
  section("Failures", steps.flatMap((x) => x.out.tests.filter((t) => !t.passed).map((t) => `${at(x)}: ${t.name}${t.error ? `: ${t.error}` : ""}`)));
  return lines.join("\n");
}

export const jsonReport = (steps: Step[], run: { collection: string; endedBy: EndedBy; ms: number }) => ({ ...resultsJson(steps), run });

/** XML 1.0 can't hold most control characters, and the five markup characters must be escaped. */
const xml = (s: string) =>
  s
    .replace(/[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** JUnit XML: one test suite per request run, one test case per pm.test, and an error case if the request couldn't run. */
export function junitReport(steps: Step[], collection: string, ms: number, multi: boolean): string {
  const secs = (n: number) => (n / 1000).toFixed(3);
  const suites = steps.map((step) => {
    const name = xml(multi ? `${step.name} (iteration ${step.iteration})` : step.name);
    const errors = [step.error, step.out.error].filter(Boolean);
    const failures = step.out.tests.filter((t) => !t.passed).length;
    const cases = [
      ...errors.map((e) => `    <testcase name="request" classname="${name}" time="0"><error message="${xml(e.split("\n")[0])}">${xml(e)}</error></testcase>`),
      ...step.out.tests.map((t) =>
        t.passed
          ? `    <testcase name="${xml(t.name)}" classname="${name}" time="0"/>`
          : `    <testcase name="${xml(t.name)}" classname="${name}" time="0"><failure message="${xml((t.error ?? "failed").split("\n")[0])}">${xml(t.error ?? "failed")}</failure></testcase>`,
      ),
    ];
    return { failures, errors: errors.length, tests: cases.length, text: `  <testsuite name="${name}" tests="${cases.length}" failures="${failures}" errors="${errors.length}" time="${secs(step.ms)}">\n${cases.join("\n")}${cases.length ? "\n" : ""}  </testsuite>` };
  });
  const sum = (k: "tests" | "failures" | "errors") => suites.reduce((n, s) => n + s[k], 0);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites name="${xml(collection)}" tests="${sum("tests")}" failures="${sum("failures")}" errors="${sum("errors")}" time="${secs(ms)}">\n${suites.map((s) => s.text).join("\n")}${suites.length ? "\n" : ""}</testsuites>\n`;
}
