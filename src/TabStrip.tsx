import type { Tab } from "./openTabs";

/** The open requests, side by side: click one to show it, × to close it, + for a new request. */
export function TabStrip({
  tabs,
  active,
  onSelect,
  onClose,
  onNew,
}: {
  tabs: Tab<unknown>[];
  active: number;
  onSelect: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
}) {
  return (
    <div className="open-tabs">
      <div className="open-list" role="tablist" aria-label="Open requests">
        {tabs.map((t) => (
          <div key={t.id} className="open-tab" data-active={t.id === active}>
            <button type="button" role="tab" aria-selected={t.id === active} title={t.label} onClick={() => onSelect(t.id)}>
              {t.label.split("/").pop()}
              {t.dirty && " •"}
            </button>
            <button type="button" aria-label={`Close ${t.label}`} title="Close" onClick={() => onClose(t.id)}>
              ×
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="open-new" aria-label="New request" title="New request" onClick={onNew}>
        +
      </button>
    </div>
  );
}
