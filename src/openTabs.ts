// The open-request tabs: which requests are open and which one is shown. Pure functions on a plain value, so the rules
// are tested without the UI. `S` is whatever the editor needs to start a tab from (App.tsx keeps the loaded request in it).

export type Tab<S> = { id: number; root: string | null; saved: string | null; label: string; dirty: boolean; start: S };
export type NewTab<S> = Omit<Tab<S>, "id">;
export type TabSet<S> = { tabs: Tab<S>[]; active: number; next: number };

export const single = <S>(t: NewTab<S>): TabSet<S> => ({ tabs: [{ ...t, id: 1 }], active: 1, next: 2 });

/** A new request nobody has typed in or saved: opening something else may take its place. */
const pristine = <S>(t: Tab<S>) => t.saved === null && !t.dirty;

/** Shows a request: the tab it is already open in, else a new tab (taking the place of an untouched new request). */
export function open<S>(set: TabSet<S>, t: NewTab<S>): TabSet<S> {
  const have = t.saved === null ? undefined : set.tabs.find((x) => x.root === t.root && x.saved === t.saved);
  if (have) return { ...set, active: have.id };
  const tab = { ...t, id: set.next };
  const here = set.tabs.find((x) => x.id === set.active);
  // A new id, so the editor starts again from what was opened.
  const tabs = here && pristine(here) ? set.tabs.map((x) => (x === here ? tab : x)) : [...set.tabs, tab];
  return { tabs, active: tab.id, next: set.next + 1 };
}

/** Closes a tab. The last one is replaced by a fresh new request, so there is always one to type in. */
export function close<S>(set: TabSet<S>, id: number, fresh: () => NewTab<S>): TabSet<S> {
  const i = set.tabs.findIndex((x) => x.id === id);
  if (i < 0) return set;
  const tabs = set.tabs.filter((x) => x.id !== id);
  if (tabs.length === 0) return { tabs: [{ ...fresh(), id: set.next }], active: set.next, next: set.next + 1 };
  // The one that slides into its place (the one to its right), or the last when it was the last.
  return { ...set, tabs, active: set.active === id ? tabs[Math.min(i, tabs.length - 1)].id : set.active };
}

export const select = <S>(set: TabSet<S>, id: number): TabSet<S> => (set.tabs.some((x) => x.id === id) ? { ...set, active: id } : set);

/** What the editor reports about its tab: where it is saved, its name, and whether it has unsaved edits. */
export const patch = <S>(set: TabSet<S>, id: number, p: Partial<Pick<Tab<S>, "root" | "saved" | "label" | "dirty">>): TabSet<S> => ({
  ...set,
  tabs: set.tabs.map((x) => (x.id === id ? { ...x, ...p } : x)),
});
