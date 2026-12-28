// Every request sent with Send, newest first, so one can be found and sent again later. Kept with the app (like
// environments), the same way on the desktop and in a browser. Runs of a collection are not recorded: their results are
// in the runner.

/** The request as it was in the editor when it was sent: `{{variables}}` as typed, so no environment value is kept. */
export type SentRequest = { method: string; url: string; headers: string; bodyType: string; body: string; auth: unknown; settings?: unknown; pathVars?: Record<string, string> };

export type HistoryEntry = {
  id: string;
  /** ISO time it was sent. */
  at: string;
  request: SentRequest;
  /** The collection it was in and its saved name, if it had one. */
  root: string | null;
  name: string | null;
  /** What came back; status 0 with `error` when nothing did. */
  status: number;
  ms: number;
  error?: string;
  /** The body was too long to keep, so it was left out (the request opens with an empty body). */
  bodyLeftOut?: true;
};

/** How many sends are kept; older ones drop off. */
export const MAX_ENTRIES = 300;
/** A longer body isn't kept, so one large upload can't fill the app's storage. */
export const MAX_BODY = 64 * 1024;

/** The history with `entry` added at the top, and the oldest dropped past `max`. */
export function addEntry(list: HistoryEntry[], entry: Omit<HistoryEntry, "bodyLeftOut">, max = MAX_ENTRIES): HistoryEntry[] {
  const tooLong = entry.request.body.length > MAX_BODY;
  const kept: HistoryEntry = tooLong ? { ...entry, request: { ...entry.request, body: "" }, bodyLeftOut: true } : entry;
  return [kept, ...list].slice(0, max);
}

/** Entries that match every word typed, in the method, URL, name or status. */
export function filterHistory(list: HistoryEntry[], query: string): HistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((e) => {
    const hay = `${e.request.method} ${e.request.url} ${e.name ?? ""} ${e.status || ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** Entries under a heading for each day: "Today", "Yesterday", then the date. `now` is for tests. */
export function groupByDay(list: HistoryEntry[], now = new Date()): { day: string; entries: HistoryEntry[] }[] {
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const label = (d: Date) =>
    dayKey(d) === dayKey(now) ? "Today" : dayKey(d) === dayKey(yesterday) ? "Yesterday" : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  const out: { day: string; entries: HistoryEntry[] }[] = [];
  for (const e of list) {
    const day = label(new Date(e.at));
    const last = out[out.length - 1];
    if (last?.day === day) last.entries.push(e);
    else out.push({ day, entries: [e] });
  }
  return out;
}

/** Reads a stored history, keeping only entries of the right shape (a hand-edited or older store can't break the app). */
export function cleanHistory(v: unknown): HistoryEntry[] {
  if (!Array.isArray(v)) return [];
  const str = (x: unknown) => (typeof x === "string" ? x : "");
  const out: HistoryEntry[] = [];
  for (const e of v) {
    if (typeof e !== "object" || e === null) continue;
    const x = e as Record<string, unknown>;
    const r = x.request as Record<string, unknown> | undefined;
    if (!r || typeof r !== "object" || typeof r.method !== "string" || typeof r.url !== "string" || typeof x.at !== "string") continue;
    out.push({
      id: str(x.id) || `${x.at}-${out.length}`,
      at: x.at,
      request: { method: r.method, url: r.url, headers: str(r.headers), bodyType: str(r.bodyType) || "none", body: str(r.body), auth: r.auth ?? { type: "none" }, ...(r.settings ? { settings: r.settings } : {}) },
      root: typeof x.root === "string" ? x.root : null,
      name: typeof x.name === "string" ? x.name : null,
      status: typeof x.status === "number" ? x.status : 0,
      ms: typeof x.ms === "number" ? x.ms : 0,
      ...(typeof x.error === "string" && x.error ? { error: x.error } : {}),
      ...(x.bodyLeftOut === true ? { bodyLeftOut: true as const } : {}),
    });
  }
  return out.slice(0, MAX_ENTRIES);
}
