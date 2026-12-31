// Where the divider between a request and its response sits: the request pane's height, in percent.
export const MIN = 20;
export const MAX = 80;
const STEP = 2;
const PANE = 160; // the smallest pane in pixels (Editor.tsx and App.css hold the same)

export const clampSplit = (percent: number, lo = MIN, hi = MAX) => Math.min(hi, Math.max(lo, percent));

/** The range the divider really moves in, for an editor of this height: neither pane goes under its smallest. */
export function splitBounds(height: number, divider: number): { lo: number; hi: number } {
  const free = height - divider;
  const lo = free > 0 ? Math.max(MIN, (PANE / free) * 100) : Infinity;
  return lo > 50 ? { lo: 50, hi: 50 } : { lo, hi: Math.min(MAX, 100 - lo) };
}

/** A kept position; half and half when there is none or it isn't a number. */
export function readSplit(raw: string | null): number {
  const n = raw?.trim() ? Number(raw) : NaN; // Number("") and Number(" ") are 0, not junk
  return Number.isFinite(n) ? clampSplit(n) : 50;
}

/** Where a key puts the divider, stepping from what is shown; null for a key that doesn't move it. */
export function keySplit(percent: number, key: string, lo = MIN, hi = MAX): number | null {
  if (key === "Home") return lo;
  if (key === "End") return hi;
  if (key !== "ArrowUp" && key !== "ArrowDown") return null;
  return clampSplit(clampSplit(percent, lo, hi) + (key === "ArrowUp" ? -STEP : STEP), lo, hi);
}
