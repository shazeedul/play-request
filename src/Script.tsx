import type { ScriptOutput } from "./pipeline";
import { addSnippet, SNIPPETS } from "./scriptSnippets";

const PLACEHOLDER = {
  prerequest: [
    "// Runs before the request is sent. For example:",
    '// pm.environment.set("timestamp", Date.now());',
    '// pm.request.headers.add({ key: "X-Request-Id", value: require("uuid").v4() });',
  ].join("\n"),
  test: [
    "// Runs after the response arrives. For example:",
    '// pm.test("Status is 200", () => pm.response.to.have.status(200));',
    '// pm.environment.set("token", pm.response.json().token);',
  ].join("\n"),
};

const HINT = {
  prerequest:
    "pm.environment / pm.variables, pm.request (headers, url, body, method), pm.sendRequest, console.log. Also _ (lodash), CryptoJS, and require('uuid').",
  test: "pm.test, pm.expect (chai), pm.response, pm.environment / pm.variables, pm.sendRequest, console.log. Also _ (lodash) and CryptoJS.",
};

export function ScriptEditor({ kind, value, onChange }: { kind: "prerequest" | "test"; value: string; onChange: (v: string) => void }) {
  return (
    <>
      <textarea
        className="script"
        aria-label={kind === "test" ? "Test script" : "Pre-request script"}
        spellCheck={false}
        placeholder={PLACEHOLDER[kind]}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <select
        className="snippets"
        aria-label={`Add a snippet to the ${kind === "test" ? "test" : "pre-request"} script`}
        value=""
        onChange={(e) => onChange(addSnippet(value, SNIPPETS[kind][Number(e.target.value)].code))}
      >
        <option value="" disabled>
          Add a snippet…
        </option>
        {SNIPPETS[kind].map((s, i) => (
          <option key={s.label} value={i}>
            {s.label}
          </option>
        ))}
      </select>
      <p className="hint">{HINT[kind]}</p>
    </>
  );
}

export const hasOutput = (o: ScriptOutput) => !!o.error || o.tests.length > 0 || o.logs.length > 0;

/** Label for the response tab that holds this output. */
export function scriptLabel(o: ScriptOutput): string {
  const n = o.tests.length;
  if (n) return `Test results (${o.tests.filter((t) => t.passed).length}/${n})`;
  return o.error ? "Script error" : "Console";
}

export function ScriptResults({ out }: { out: ScriptOutput }) {
  return (
    <div className="results">
      {out.error && <p className="error">{out.error}</p>}
      {out.tests.length > 0 && (
        <ul className="tests">
          {out.tests.map((t, i) => (
            <li key={i} className={t.passed ? "ok" : "bad"}>
              <strong>{t.passed ? "PASS" : "FAIL"}</strong> {t.name}
              {t.error && <span> — {t.error}</span>}
            </li>
          ))}
        </ul>
      )}
      {out.logs.length > 0 && (
        <pre className="console" aria-label="Console">
          {out.logs.map((l) => (l.level === "log" ? l.text : `[${l.level}] ${l.text}`)).join("\n")}
        </pre>
      )}
    </div>
  );
}
