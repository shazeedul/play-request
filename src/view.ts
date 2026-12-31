// What the working area shows. A collection's runner, mock server or git panel can be put behind the requests without
// closing it, so its options and a half-typed commit message are there when it is opened again.

export type View = "page" | "panel" | "requests";

/** A page (Live, Teams, Settings) covers everything; otherwise an open panel shows unless it was put behind. */
export function shownView(page: string | null, panelOpen: boolean, panelBehind: boolean): View {
  if (page !== null) return "page";
  return panelOpen && !panelBehind ? "panel" : "requests";
}
