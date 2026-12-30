// Spots passwords, keys and tokens typed straight into a collection file, where they would be committed or shared with
// it. A `{{variable}}` keeps the value in an environment, outside the files, so it doesn't count.

export const SECRET_NAME = /auth|cookie|token|secret|passw|api[-_]?key|signature/i;
/** Fields of an auth object that hold a secret. */
const AUTH_FIELDS = ["token", "password", "clientSecret", "value", "secret", "secretKey", "sessionToken", "consumerSecret", "tokenSecret"];
/** Shapes that are secrets wherever they are. */
const SHAPES: [RegExp, string][] = [
  [/AKIA[0-9A-Z]{16}/, "an AWS access key"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\bgh[pousr]_[A-Za-z0-9]{36}/, "a GitHub token"],
  [/\bsk_live_[A-Za-z0-9]{16}/, "a live payment key"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/, "a JWT"],
];

const literal = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && !/\{\{[^}]*\}\}/.test(v);

/** What looks like a secret in a request file or `folder.json`, named for a message. Empty when nothing does. */
export function secretsIn(text: string): string[] {
  const found = new Set<string>();
  for (const [shape, what] of SHAPES) if (shape.test(text)) found.add(what);
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(text) ?? {};
  } catch {
    return [...found];
  }
  const auth = (typeof file.auth === "object" && file.auth) || {};
  for (const [k, v] of Object.entries(auth)) if (AUTH_FIELDS.includes(k) && literal(v)) found.add(`the auth ${k}`);
  // `key: value` lines: headers, form bodies, and a folder's variables (kept as a list).
  const lines = [file.headers, file.bodyType === "urlencoded" || file.bodyType === "formdata" ? file.body : "", file.variables]
    .flatMap((v) => (Array.isArray(v) ? v : typeof v === "string" ? v.split("\n") : []))
    .map(String);
  for (const line of lines) {
    const at = line.indexOf(":");
    const name = line.slice(0, at).trim();
    if (at > 0 && !name.startsWith("//") && SECRET_NAME.test(name) && literal(line.slice(at + 1))) found.add(`"${name}"`);
  }
  for (const [, name, value] of String(file.url ?? "").matchAll(/[?&]([^=&#]*)=([^&#]*)/g)) {
    if (SECRET_NAME.test(name) && literal(value)) found.add(`"${name}" in the URL`);
  }
  return [...found];
}
