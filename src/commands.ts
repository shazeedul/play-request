// What the command bar (Ctrl K) lists, and how typing narrows it. No UI here, so the matching is tested on its own.

export type Command = {
  id: string;
  label: string;
  /** Shown beside the label and matched too, e.g. the collection a request is in. */
  hint?: string;
  run: () => void;
};

/**
 * The commands that match what was typed, best first. Every word has to appear in the label or hint (any order). A label
 * that starts with the first word comes first, then one that contains all the words together, then the rest. Equal
 * matches keep their order in `commands`.
 */
export function filterCommands(commands: Command[], query: string): Command[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  const words = q.split(/\s+/);
  const scored: { c: Command; score: number; i: number }[] = [];
  commands.forEach((c, i) => {
    const label = c.label.toLowerCase();
    if (!words.every((w) => `${label} ${(c.hint ?? "").toLowerCase()}`.includes(w))) return;
    scored.push({ c, score: label.startsWith(words[0]) ? 0 : label.includes(q) ? 1 : 2, i });
  });
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).map((s) => s.c);
}
