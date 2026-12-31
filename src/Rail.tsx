import type { ReactNode } from "react";

/** The two lists the side column can show. */
export type Side = "collections" | "history";
/** What opens in the working area instead of the requests. */
export type Page = "live" | "teams" | "settings";

const icon = (paths: ReactNode) => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths}
  </svg>
);

const SIDES: [Side, string, ReactNode][] = [
  ["collections", "Collections", icon(<path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />)],
  ["history", "History", icon(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>)],
];

const PAGES: [Page, string, ReactNode][] = [
  ["live", "Live", icon(<path d="M3 12h4l3-7 4 14 3-7h4" />)],
  ["teams", "Teams", icon(<><circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0 1 12 0M16 5a3 3 0 0 1 0 6M18 14a6 6 0 0 1 3 6" /></>)],
  ["settings", "Settings", icon(<><circle cx="12" cy="12" r="3" /><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" /></>)],
];

/** The strip of sections at the edge of the window: two change the side column, three open in the working area. */
export function Rail({ side, page, onSide, onPage }: { side: Side; page: Page | null; onSide: (s: Side) => void; onPage: (p: Page) => void }) {
  return (
    <nav className="rail" aria-label="Sections">
      {SIDES.map(([id, label, svg]) => (
        <button key={id} type="button" aria-current={page === null && side === id ? "true" : undefined} onClick={() => onSide(id)}>
          {svg}
          {label}
        </button>
      ))}
      {PAGES.map(([id, label, svg]) => (
        <button key={id} type="button" className={id === "settings" ? "rail-end" : undefined} aria-current={page === id ? "true" : undefined} onClick={() => onPage(id)}>
          {svg}
          {label}
        </button>
      ))}
    </nav>
  );
}
