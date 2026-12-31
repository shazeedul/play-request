import { DYNAMIC_NAMES } from "./dynamic.ts";
import { kindOf, type Defs, type Kind } from "./highlight.ts";

export type Context = {
  /** Index of the `{{` being typed. */
  start: number;
  /** End of what a completion replaces: the caret, or the end of the closing `}}` if it is already there. */
  end: number;
  /** What was typed after the `{{`, up to the caret. */
  query: string;
};

/** Where a `{{name` is being typed at this caret, or null when the caret is not inside one. */
export function completionContext(text: string, caret: number): Context | null {
  const before = text.slice(0, caret);
  const open = before.lastIndexOf("{{");
  if (open < 0) return null;
  const query = before.slice(open + 2);
  if (/[{}\n]/.test(query)) return null; // the token is already closed, or broken by a line break
  // With the caret inside an existing {{na|me}}, the rest of the name and the braces are replaced too.
  const tail = /^[^{}\n]*\}\}/.exec(text.slice(caret));
  return { start: open, end: caret + (tail ? tail[0].length : 0), query };
}

/** The variables that can be offered, best matches first: names starting with the query, then names containing it. */
export function candidates(query: string, d: Defs): { name: string; kind: Kind }[] {
  const q = query.trim().toLowerCase();
  // Environment first, then what scripts set, then the dynamic ones (the order the Set keeps them in).
  const all = [...new Set([...d.env, ...d.script, ...DYNAMIC_NAMES])].map((name) => ({ name, kind: kindOf(name, d) }));
  const hits = q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all;
  const first = hits.filter((c) => c.name.toLowerCase().startsWith(q));
  return [...first, ...hits.filter((c) => !first.includes(c))];
}

/** The text with the completed `{{name}}` in place, and where the caret goes (just after it). */
export function applyCompletion(text: string, ctx: Context, name: string): { value: string; caret: number } {
  const token = `{{${name}}}`;
  return { value: text.slice(0, ctx.start) + token + text.slice(ctx.end), caret: ctx.start + token.length };
}

/**
 * Where the list goes in the window: under the anchor (the caret's line, or a one-line field), above it when there is
 * no room below, and never past an edge. `maxHeight` cuts it to the room there is.
 */
export function placeMenu(
  anchor: { x: number; top: number; bottom: number },
  size: { width: number; height: number },
  view: { width: number; height: number },
): { left: number; top: number; maxHeight: number } {
  const gap = 2;
  const edge = 8;
  const below = view.height - anchor.bottom - gap - edge;
  const above = anchor.top - gap - edge;
  const under = size.height <= below || below >= above;
  const maxHeight = Math.max(0, Math.min(size.height, under ? below : above));
  return {
    left: Math.max(edge, Math.min(anchor.x, view.width - size.width - edge)),
    top: under ? anchor.bottom + gap : anchor.top - gap - maxHeight,
    maxHeight,
  };
}
