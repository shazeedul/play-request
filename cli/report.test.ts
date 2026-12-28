import { test } from "node:test";
import assert from "node:assert/strict";
import type { Step } from "../src/runner.ts";
import { formatStep, formatSummary, junitReport, problems } from "./report.ts";

const res = (status: number, statusText: string) => ({ status, statusText, headers: [] as [string, string][], body: "", size: 2048, ms: 5 });
const step = (o: Partial<Step> & { name: string }): Step => ({ iteration: 1, ok: true, res: res(200, "OK"), error: "", out: { tests: [], logs: [], error: "" }, ms: 12, ...o });

const good = step({ name: "Login", out: { tests: [{ name: "got token", passed: true }], logs: [{ level: "log", text: "hi\nthere" }], error: "" } });
const bad = step({ name: "Me", ok: false, res: res(500, "Internal Server Error"), out: { tests: [{ name: "a <b> & \"c\"", passed: false, error: "line one\nline two" }, { name: "fine", passed: true }], logs: [], error: "" } });
const broken = step({ name: "Gone\u0001", ok: false, res: null, error: "fetch failed: connect ECONNREFUSED", out: { tests: [], logs: [], error: "Test script: boom" } });

test("a step is one line with its result, then its tests, errors and console", () => {
  assert.equal(formatStep(good, { color: false, multi: false }), "✓ Login  200 OK, 2.0 KB, 12 ms\n  ✓ got token\n    console.log: hi\n    there");
  assert.equal(
    formatStep(bad, { color: false, multi: true }),
    '✗ #1 Me  500 Internal Server Error, 2.0 KB, 12 ms\n  ✗ a <b> & "c"\n      line one\n      line two\n  ✓ fine',
  );
  assert.equal(formatStep(broken, { color: false, multi: false }), "✗ Gone\u0001  no response, 12 ms\n    fetch failed: connect ECONNREFUSED\n    Test script: boom");
  assert.match(formatStep(good, { color: true, multi: false }), /^\x1b\[32m✓\x1b\[0m Login/);
});

test("the summary counts requests and tests and lists every failure", () => {
  const text = formatSummary([good, bad, broken], 2500, "done", { color: false, multi: false });
  assert.match(text, /requests\s+3 total, 2 failed/);
  assert.match(text, /tests\s+3 total, 1 failed/);
  assert.match(text, /time\s+2\.5 s/);
  assert.match(text, /Errors\n {2}1\. Gone\u0001: fetch failed: connect ECONNREFUSED\n {2}2\. Gone\u0001: Test script: boom\n/);
  assert.match(text, /Failures\n {2}1\. Me: a <b> & "c": line one\nline two/);
  assert.match(formatSummary([good], 0, "failure", { color: false, multi: false }), /Stopped at the first failure\./);
  assert.match(formatSummary([good], 0, "stopped", { color: false, multi: false }), /Interrupted\./);
  assert.ok(!formatSummary([good], 0, "done", { color: false, multi: false }).includes("Failures"));
  assert.deepEqual(problems(broken), ["fetch failed: connect ECONNREFUSED", "Test script: boom"]);
});

test("junit: escaped, valid characters only, errors and failures counted apart", () => {
  const xml = junitReport([good, bad, broken], 'My "coll" & <more>', 1500, true);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites name="My &quot;coll&quot; &amp; &lt;more&gt;" tests="5" failures="1" errors="2" time="1.500">/);
  assert.match(xml, /<testsuite name="Login \(iteration 1\)" tests="1" failures="0" errors="0" time="0.012">\n {4}<testcase name="got token" classname="Login \(iteration 1\)" time="0"\/>/);
  assert.match(xml, /<testcase name="a &lt;b&gt; &amp; &quot;c&quot;"[^>]*><failure message="line one">line one\nline two<\/failure>/);
  assert.match(xml, /<testsuite name="Gone \(iteration 1\)" tests="2" failures="0" errors="2"/); // the control character is dropped
  assert.match(xml, /<error message="fetch failed: connect ECONNREFUSED">/);
  // No control characters survive, and an empty run is still well-formed.
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(xml));
  assert.match(junitReport([], "x", 0, false), /<testsuites name="x" tests="0" failures="0" errors="0" time="0.000">\n<\/testsuites>\n$/);
  assert.match(junitReport([good], "x", 0, false), /<testsuite name="Login" /); // not numbered with one iteration
});
