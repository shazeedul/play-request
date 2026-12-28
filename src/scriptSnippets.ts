// Ready-made pieces of script, offered under the script editors.
import type { ScriptKind } from "./scriptCore.ts";

export type ScriptSnippet = { label: string; code: string };

const COMMON: ScriptSnippet[] = [
  { label: "Set an environment variable", code: `pm.environment.set("name", "value");` },
  { label: "Get a variable", code: `const value = pm.variables.get("name");` },
  { label: "Set a global variable", code: `pm.globals.set("name", "value");` },
  { label: "Send a request", code: `pm.sendRequest("https://example.com", (err, res) => {\n  console.log(err || res.code);\n});` },
];

export const SNIPPETS: Record<ScriptKind, ScriptSnippet[]> = {
  prerequest: [
    ...COMMON,
    { label: "Add a header", code: `pm.request.headers.add({ key: "X-Request-Id", value: require("uuid").v4() });` },
    { label: "Sign with HMAC SHA-256", code: `const signature = CryptoJS.HmacSHA256(pm.request.body.toString(), pm.environment.get("secret")).toString();\npm.environment.set("signature", signature);` },
  ],
  test: [
    { label: "Status is 200", code: `pm.test("status is 200", () => pm.response.to.have.status(200));` },
    { label: "Body contains text", code: `pm.test("body contains text", () => pm.expect(pm.response.text()).to.include("text"));` },
    { label: "JSON value equals", code: `pm.test("JSON value", () => pm.expect(pm.response.json().name).to.eql("value"));` },
    { label: "Header is present", code: `pm.test("has Content-Type", () => pm.response.to.have.header("Content-Type"));` },
    { label: "Response time under 500 ms", code: `pm.test("fast enough", () => pm.expect(pm.response.responseTime).to.be.below(500));` },
    { label: "Keep a value for later", code: `pm.environment.set("token", pm.response.json().token);` },
    { label: "Run another request next", code: `pm.execution.setNextRequest("request name");` },
    ...COMMON,
  ],
};

/** `script` with the snippet added on its own line at the end. */
export const addSnippet = (script: string, code: string) => (script.trim() ? `${script.replace(/\s+$/, "")}\n${code}\n` : `${code}\n`);
