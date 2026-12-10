import { useEffect, useId, useMemo, useState } from "react";
import { filterCommands, type Command } from "./commands";

const MAX_SHOWN = 50;

/** The command bar (Ctrl K): type to narrow the list, arrow keys and Enter to pick, Esc to close. */
export function CommandBar({ commands, onClose }: { commands: Command[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const shown = useMemo(() => filterCommands(commands, query).slice(0, MAX_SHOWN), [commands, query]);
  const listId = useId();
  const optionId = (i: number) => `${listId}-${i}`;

  useEffect(() => {
    setIndex(0);
  }, [query]);
  // A block, not an arrow that returns: scrollIntoView returns a Promise in current Chromium, and React unmounts the whole
  // app when an effect returns anything but a cleanup function.
  useEffect(() => {
    document.getElementById(optionId(index))?.scrollIntoView({ block: "nearest" });
  }, [index]);

  function pick(i: number) {
    const c = shown[i];
    if (!c) return;
    onClose();
    c.run();
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setIndex((i) => Math.max(0, Math.min(shown.length - 1, i + (e.key === "ArrowDown" ? 1 : -1))));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(index);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Tab") {
      e.preventDefault(); // the list is reached with the arrow keys; keep the focus in the dialog
    }
  }

  return (
    <div className="palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command bar">
        <input
          autoFocus
          role="combobox"
          aria-label="Search requests or run a command"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={shown.length ? optionId(index) : undefined}
          placeholder="Search requests or run a command"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <ul id={listId} role="listbox" aria-label="Results">
          {shown.map((c, i) => (
            <li key={c.id} id={optionId(i)} role="option" aria-selected={i === index} onMouseMove={() => setIndex(i)} onClick={() => pick(i)}>
              <span>{c.label}</span>
              {c.hint && <small>{c.hint}</small>}
            </li>
          ))}
        </ul>
        {shown.length === 0 && <p className="hint">Nothing matches "{query}".</p>}
      </div>
    </div>
  );
}
