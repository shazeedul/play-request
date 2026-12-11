// Keyboard shortcuts. Only keys a browser lets a page have: Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+1..9 and Alt+arrows belong to
// the browser (they open, close and switch its own tabs, or go back), so the web app could never use them, and the
// desktop app uses the same keys so they work the same everywhere.

export type Shortcut =
  | { do: "send" }
  | { do: "save" }
  | { do: "palette" }
  | { do: "newTab" }
  | { do: "closeTab" }
  | { do: "tab"; n: number }
  | { do: "nextTab"; by: 1 | -1 };

type Key = { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean };

/** The shortcut a key press is, or null. Ctrl is Cmd on a Mac. */
export function shortcutFor(e: Key): Shortcut | null {
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && !e.altKey && !e.shiftKey) {
    if (key === "enter") return { do: "send" };
    if (key === "s") return { do: "save" };
    if (key === "k") return { do: "palette" };
    return null;
  }
  if (e.altKey && !mod) {
    if (!e.shiftKey && key === "n") return { do: "newTab" };
    if (!e.shiftKey && key === "w") return { do: "closeTab" };
    if (!e.shiftKey && /^[1-9]$/.test(key)) return { do: "tab", n: Number(key) };
    if (key === "pagedown") return { do: "nextTab", by: 1 };
    if (key === "pageup") return { do: "nextTab", by: -1 };
  }
  return null;
}

/** The shortcuts, for the help shown in the command bar. */
export const SHORTCUTS: [string, string][] = [
  ["Ctrl+Enter", "Send the request"],
  ["Ctrl+S", "Save the request"],
  ["Ctrl+K", "Search or run a command"],
  ["Alt+N", "New request tab"],
  ["Alt+W", "Close this tab"],
  ["Alt+1 … Alt+9", "Go to tab 1 … 9"],
  ["Alt+PageDown / Alt+PageUp", "Next / previous tab"],
];
