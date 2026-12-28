// A run's results as one static page, for keeping or sharing. It holds no response bodies or headers (they can hold secrets)
// and no script, so opening it runs nothing.
import { errorsOf, summarize, type Step } from "./runner.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const STYLE = `body{font:14px/1.5 system-ui,sans-serif;margin:2rem auto;max-width:60rem;padding:0 1rem}
table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}
.ok{color:#0b7a55}.bad{color:#c0243a}ul{margin:0;padding-left:1.2rem}`;

export function htmlReport(steps: Step[], run: { collection: string; endedBy: string; ms: number }): string {
  const s = summarize(steps);
  const errors = errorsOf(steps);
  const rows = steps.map((step) => {
    const tests = step.out.tests
      .map((t) => `<li class="${t.passed ? "ok" : "bad"}">${t.passed ? "PASS" : "FAIL"} ${esc(t.name)}${t.error ? `: ${esc(t.error)}` : ""}</li>`)
      .join("");
    return `<tr><td class="${step.ok ? "ok" : "bad"}">${step.ok ? "PASS" : "FAIL"}</td><td>${step.iteration}</td><td>${esc(step.name)}</td><td>${step.res ? esc(`${step.res.status} ${step.res.statusText}`) : "no response"}</td><td>${step.ms} ms</td><td>${tests ? `<ul>${tests}</ul>` : ""}</td></tr>`;
  });
  const listed = errors.length ? `<h2>Errors</h2><ul>${errors.map((e) => `<li class="bad">${esc(e.name)} (iteration ${e.iteration}): ${esc(e.error)}</li>`).join("")}</ul>` : "";
  const ended = { done: "Finished.", stopped: "Stopped.", failure: "Stopped at the first failure." }[run.endedBy] ?? "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(run.collection)}: run results</title><style>${STYLE}</style></head>
<body><h1>${esc(run.collection)}</h1>
<p>${s.requests} request(s), ${s.failedRequests} failed; ${s.tests} test(s), ${s.failedTests} failed; ${errors.length} error(s); ${(run.ms / 1000).toFixed(1)} s. ${ended}</p>
${listed}<h2>Requests</h2>
<table><tr><th>Result</th><th>Iteration</th><th>Request</th><th>Status</th><th>Time</th><th>Tests</th></tr>
${rows.join("\n")}
</table></body></html>
`;
}
