import { DYNAMIC_NAMES } from "./dynamic.ts";
import { parseVars } from "./vars.ts";

/** What a `{{name}}` refers to right now. */
export type Kind = "env" | "dynamic" | "script" | "unknown";
export type Defs = { env: Set<string>; script: Set<string> };

const DYNAMIC = new Set(DYNAMIC_NAMES);

// pm.variables.set("x", ...), pm.environment.set('x', ...), postman.setEnvironmentVariable(`x`, ...), and the globals and
// collection-variable versions. Only a literal name can be seen; a computed one can't.
const SET_CALL = /(?:\b(?:variables|environment|globals|collectionVariables)\.set|\bpostman\.(?:setEnvironmentVariable|setGlobalVariable))\(\s*(["'`])((?:(?!\1).)+)\1/g;

/** The variables that exist: the active environment's, and those the request's scripts set (they exist once Send runs). */
export function definedVars(envText: string, scripts: string[]): Defs {
  const env = new Set(parseVars(envText).map(([k]) => k));
  const script = new Set<string>();
  for (const source of scripts) for (const m of source.matchAll(SET_CALL)) script.add(m[2]);
  return { env, script };
}

// Dynamic names are filled in before the environment is looked at when sending (see fillAll), so they come first here too.
export function kindOf(name: string, d: Defs): Kind {
  if (DYNAMIC.has(name)) return "dynamic";
  if (d.env.has(name)) return "env";
  if (d.script.has(name)) return "script";
  return "unknown";
}

/** The text cut into plain pieces and `{{name}}` pieces (a piece with a `name` is a variable). */
export function splitVars(text: string): { text: string; name?: string }[] {
  const out: { text: string; name?: string }[] = [];
  let last = 0;
  for (const m of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], name: m[1] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Names used in these texts that nothing defines, each once, in the order they first appear. */
export function undefinedVars(texts: string[], d: Defs): string[] {
  const names = new Set<string>();
  for (const t of texts) for (const p of splitVars(t)) if (p.name !== undefined && kindOf(p.name, d) === "unknown") names.add(p.name);
  return [...names];
}

/** Every string inside a value made of objects, arrays and strings (an auth setting, ...). */
export function allStrings(v: unknown): string[] {
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap(allStrings);
  if (typeof v === "object" && v !== null) return Object.values(v).flatMap(allStrings);
  return [];
}

/** Header lines that will actually be sent: `//` lines are comments. */
export const activeLines = (text: string) => text.split(/\r?\n/).filter((l) => !l.trim().startsWith("//")).join("\n");
