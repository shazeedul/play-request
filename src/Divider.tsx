import { useSyncExternalStore } from "react";
import { MAX, MIN, clampSplit, keySplit, readSplit } from "./split";

// One position for every open request's editor, kept for the next visit.
let split = readSplit(localStorage.getItem("split"));
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function setSplit(percent: number) {
  split = percent;
  localStorage.setItem("split", String(percent));
  listeners.forEach((l) => l());
}

/** The divider's position (the request pane's height in percent) and the way to move it. */
export function useSplit() {
  return [useSyncExternalStore(subscribe, () => split), setSplit] as const;
}

/** The bar between a request and its response: drag it, or focus it and use the arrow keys, Home and End. */
export function Divider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <div
      className="divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize request and response"
      aria-valuenow={Math.round(value)}
      aria-valuemin={MIN}
      aria-valuemax={MAX}
      tabIndex={0}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // or the drag selects the text it passes over
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const { top, height } = e.currentTarget.parentElement!.getBoundingClientRect();
        // the panes share what the divider leaves, and its middle stays under the pointer
        const own = e.currentTarget.offsetHeight;
        onChange(clampSplit(((e.clientY - top - own / 2) / (height - own)) * 100));
      }}
      onKeyDown={(e) => {
        const next = keySplit(value, e.key);
        if (next === null) return;
        e.preventDefault(); // the page must not scroll as well
        onChange(next);
      }}
    />
  );
}
