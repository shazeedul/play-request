// Where the divider between a request and its response sits: the request pane's height, in percent.
export const MIN = 20;
export const MAX = 80;
const STEP = 2;

export const clampSplit = (percent: number) => Math.min(MAX, Math.max(MIN, percent));

/** A kept position; half and half when there is none or it isn't a number. */
export function readSplit(raw: string | null): number {
  const n = raw?.trim() ? Number(raw) : NaN; // Number("") and Number(" ") are 0, not junk
  return Number.isFinite(n) ? clampSplit(n) : 50;
}

/** Where a key puts the divider, or null for a key that doesn't move it. */
export function keySplit(percent: number, key: string): number | null {
  if (key === "Home") return MIN;
  if (key === "End") return MAX;
  if (key === "ArrowUp") return clampSplit(percent - STEP);
  if (key === "ArrowDown") return clampSplit(percent + STEP);
  return null;
}
