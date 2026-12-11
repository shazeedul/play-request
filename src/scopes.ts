import { applyVarChanges, parseVars, type VarChanges } from "./vars.ts";

// Variables come from several places, and a send sees all of them at once: its local variables and data row first, then
// the active environment, then the variables of the folders it is in (nearest first, ending with the collection's own),
// then the globals. The first definition of a name wins.
//
// Everything that sends takes variables as one text of `key: value` lines, which is what `{{name}}` is filled from (here
// and in Rust). So the scopes are put into that one text in order, each after a marker line that is a comment to every
// parser (`//@scope ...`), and split apart again afterwards, so that a script's `pm.environment.set` lands in the
// environment, `pm.collectionVariables.set` in the collection and `pm.globals.set` in the globals.

/** The variables of one folder; `folder` is `""` for the collection itself. */
export type FolderVars = { folder: string; text: string };
export type Scopes = {
  env: string;
  /** Nearest folder first, ending with the collection's own (`""`). */
  folders: FolderVars[];
  globals: string;
};

const MARK = /^\/\/@scope (?:folder (.+)|(collection)|(globals))$/;
const mark = (f: FolderVars) => (f.folder ? `//@scope folder ${f.folder}` : "//@scope collection");

/** One text for sending: the environment, each folder's variables, then the globals, each after its marker. */
export function joinScopes(s: Scopes): string {
  const parts = [s.env.replace(/\n+$/, "")];
  for (const f of s.folders) parts.push(mark(f), ...(f.text.trim() ? [f.text.replace(/\n+$/, "")] : []));
  parts.push("//@scope globals", ...(s.globals.trim() ? [s.globals.replace(/\n+$/, "")] : []));
  return parts.join("\n");
}

/** Like `joinScopes`, but just the environment when no folder and no global has a variable (which is the usual case). */
export const scopedVars = (s: Scopes) => (s.folders.some((f) => f.text.trim()) || s.globals.trim() ? joinScopes(s) : s.env);

/** Whether `text` was put together by `joinScopes` (a plain environment text isn't). */
export const hasScopes = (text: string) => text.split(/\r?\n/).some((l) => MARK.test(l.trim()));

/** The scopes back out of a text made by `joinScopes`. A text without markers is all environment. */
export function splitScopes(text: string): Scopes {
  const out: Scopes = { env: "", folders: [], globals: "" };
  let target: { text: string } = { text: "" };
  const env = target;
  let globals: { text: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = MARK.exec(line.trim());
    if (!m) {
      target.text += (target.text ? "\n" : "") + line;
      continue;
    }
    if (m[3]) target = globals = { text: "" };
    else {
      const f = { folder: m[1] ?? "", text: "" };
      out.folders.push(f);
      target = f;
    }
  }
  out.env = env.text;
  out.globals = globals?.text ?? "";
  return out;
}

const has = (text: string, key: string) => parseVars(text).some(([k]) => k === key);

/**
 * Script changes put back where they belong. Environment and globals changes go to theirs. A collection variable that
 * exists is changed where it is (the nearest folder that has it, the one that was read); a new one goes to the nearest
 * folder that already has variables, else to the collection's own; one that is unset is removed from every folder.
 */
export function applyScopeChanges(text: string, changes: { env: VarChanges; collection?: VarChanges; globals?: VarChanges }): string {
  const touched = (c?: VarChanges) => !!c && (Object.keys(c.set).length > 0 || c.unset.length > 0);
  // A plain environment text with only environment changes stays a plain text, as it always was.
  if (!hasScopes(text) && !touched(changes.collection) && !touched(changes.globals)) return applyVarChanges(text, changes.env);
  const s = splitScopes(text);
  s.env = applyVarChanges(s.env, changes.env);
  if (changes.globals) s.globals = applyVarChanges(s.globals, changes.globals);
  if (touched(changes.collection)) {
    const { set, unset } = changes.collection!;
    if (!s.folders.some((f) => f.folder === "")) s.folders.push({ folder: "", text: "" });
    for (const f of s.folders) if (unset.some((k) => has(f.text, k))) f.text = applyVarChanges(f.text, { set: {}, unset });
    for (const [key, value] of Object.entries(set)) {
      const owner = s.folders.find((f) => has(f.text, key)) ?? s.folders.find((f) => parseVars(f.text).length) ?? s.folders.find((f) => f.folder === "")!;
      owner.text = applyVarChanges(owner.text, { set: { [key]: value }, unset: [] });
    }
  }
  return joinScopes(s);
}

/** What a send's scripts changed: the new text of each scope that changed. */
export type ScopeChanges = { env?: string; globals?: string; folders: FolderVars[] };

/** What changed between the text a send started with and the one it ended with, scope by scope (only what changed). */
export function scopeChanges(before: string, after: string): ScopeChanges {
  if (before === after) return { folders: [] };
  const [a, b] = [splitScopes(before), splitScopes(after)];
  const was = new Map(a.folders.map((f) => [f.folder, f.text]));
  return {
    ...(a.env !== b.env ? { env: b.env } : {}),
    ...(a.globals !== b.globals ? { globals: b.globals } : {}),
    folders: b.folders.filter((f) => (was.get(f.folder) ?? "") !== f.text),
  };
}
