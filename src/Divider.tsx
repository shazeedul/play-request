import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { clampSplit, keySplit, readSplit, splitBounds } from "./split";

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
  const bar = useRef<HTMLDivElement>(null);
  // The editor's height and the bar's own, which say how far it can really go. A smaller window only changes what is
  // shown; the kept position stays.
  const [size, setSize] = useState({ height: 0, own: 0 });
  useLayoutEffect(() => {
    const el = bar.current!;
    const measure = () => setSize({ height: el.parentElement!.getBoundingClientRect().height, own: el.offsetHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el.parentElement!);
    return () => watch.disconnect();
  }, []);
  const { lo, hi } = splitBounds(size.height, size.own);
  const shown = clampSplit(value, lo, hi);

  return (
    <div
      ref={bar}
      className="divider"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Resize request and response"
      aria-valuenow={Math.round(shown)}
      aria-valuemin={Math.round(lo)}
      aria-valuemax={Math.round(hi)}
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
        const at = splitBounds(height, own);
        if (at.lo >= at.hi) return; // nowhere to go: a drag here must not replace the kept position
        onChange(clampSplit(((e.clientY - top - own / 2) / (height - own)) * 100, at.lo, at.hi));
      }}
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey) return; // those are the browser's or the system's
        const next = keySplit(value, e.key, lo, hi);
        if (next === null) return;
        e.preventDefault(); // the page must not scroll as well
        if (next !== shown) onChange(next); // a press at the end of the range keeps the saved position
      }}
    />
  );
}
