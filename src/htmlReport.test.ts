import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlReport } from "./htmlReport.ts";
import type { Step } from "./runner.ts";

test("the report lists errors apart from failed tests, and escapes what it shows", () => {
  const steps: Step[] = [
    { iteration: 1, name: "<b>", ok: false, res: null, error: "no route", out: { tests: [], logs: [], error: "" }, ms: 1 },
    { iteration: 1, name: "t", ok: false, res: null, error: "", out: { tests: [{ name: "x", passed: false, error: "nope" }], logs: [], error: "" }, ms: 1 },
  ];
  const html = htmlReport(steps, { collection: "C", endedBy: "done", ms: 1000 });
  assert.match(html, /1 error\(s\)/);
  assert.match(html, /<h2>Errors<\/h2><ul><li class="bad">&lt;b&gt; \(iteration 1\): no route<\/li><\/ul>/);
  assert.doesNotMatch(html, /<b>|<script/);
});
