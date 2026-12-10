// What the run bar draws: one tick per request of the collection, in run order.

export type Tick = "ok" | "bad" | "next" | "todo";

/**
 * Where each request stands in a run. A request is "bad" if any of its steps failed (a run can go round several times),
 * "ok" if it ran and none did, "next" for the one that comes after the last step while the run goes on, "todo" otherwise
 * (not reached yet, or skipped by setNextRequest).
 */
export function ticks(names: string[], steps: { name: string; ok: boolean }[], running: boolean): Tick[] {
  const result = new Map<string, boolean>();
  for (const s of steps) result.set(s.name, (result.get(s.name) ?? true) && s.ok);
  const last = steps.length ? names.indexOf(steps[steps.length - 1].name) : -1;
  // before the first step it is the first request; after the last request of an iteration, the next one starts again
  const next = !running || names.length === 0 ? -1 : steps.length === 0 ? 0 : last < 0 ? -1 : (last + 1) % names.length;
  return names.map((n, i) => (i === next ? "next" : result.has(n) ? (result.get(n) ? "ok" : "bad") : "todo"));
}
