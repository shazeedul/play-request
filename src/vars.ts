/** One line of environment text: `key: value`. Same rules as `parse_pairs` in src-tauri/src/http.rs. */
export function parseVars(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("//")) continue;
    const colon = line.indexOf(":");
    const key = (colon < 0 ? line : line.slice(0, colon)).trim();
    if (key) out.push([key, colon < 0 ? "" : line.slice(colon + 1).trim()]);
  }
  return out;
}

/** `{{name}}` replaced from environment text; unknown names stay as typed. Same rules as `resolve` in http.rs. */
export function resolveVars(text: string, vars: string): string {
  const pairs = parseVars(vars);
  return text.replace(/\{\{([^{}]*)\}\}/g, (m, name: string) => pairs.find(([k]) => k === name)?.[1] ?? m);
}

/** Values are one line each in this format, so a line break becomes a space. */
export const oneLine = (s: string) => s.replace(/\s*[\r\n]+\s*/g, " ");

/** Environment text with this send's local variables in front: the first match wins, so they take priority. */
export function withLocals(vars: string, local: Record<string, string>): string {
  const lines = Object.entries(local).map(([k, v]) => `${k}: ${oneLine(v)}`);
  return lines.length ? lines.join("\n") + "\n" + vars : vars;
}

export type VarChanges ={ set: Record<string, string>; unset: string[] };

/**
 * Applies script changes to environment text. Comments and the order of other lines are kept; an existing variable is
 * edited in place (the first match is the one that counts when sending), and new ones are added at the end.
 */
export function applyVarChanges(text: string, { set, unset }: VarChanges): string {
  const done = new Set<string>();
  const lines: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const pair = parseVars(raw)[0];
    const key = raw.trim().startsWith("//") ? undefined : pair?.[0];
    if (key === undefined) lines.push(raw);
    else if (unset.includes(key)) continue;
    else if (key in set) {
      if (!done.has(key)) lines.push(`${key}: ${oneLine(set[key])}`);
      done.add(key); // later duplicates of a changed variable would never be used, so they go
    } else lines.push(raw);
  }
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  for (const [key, value] of Object.entries(set)) if (!done.has(key)) lines.push(`${key}: ${oneLine(value)}`);
  return lines.join("\n");
}

/**
 * Variables text with every value hidden: `token: ••••••••`. Names, comments and blank lines stay as they are, so you can
 * still see what is defined. The length of a value isn't given away.
 */
export function maskVars(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t || t.startsWith("//")) return line;
      const colon = line.indexOf(":");
      if (colon < 0) return line;
      return line.slice(colon + 1).trim() ? `${line.slice(0, colon)}: ••••••••` : line;
    })
    .join("\n");
}
