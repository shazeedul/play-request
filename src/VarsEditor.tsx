import { useEffect, useState } from "react";
import { maskVars } from "./vars";

const KEY = "hideValues";
const listeners = new Set<(on: boolean) => void>();

/** Whether variable values are hidden: one setting for every editor, remembered across restarts. */
export function useHidden() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) === "on");
  useEffect(() => {
    listeners.add(setOn);
    return () => void listeners.delete(setOn);
  }, []);
  const set = (v: boolean) => {
    if (v) localStorage.setItem(KEY, "on");
    else localStorage.removeItem(KEY);
    listeners.forEach((l) => l(v));
  };
  return [on, set] as const;
}

/**
 * A `key: value` editor (an environment, collection or folder variables, the globals) with a switch to hide the values,
 * for sharing a screen or working where others can see it. Hidden, it can't be edited: show the values to change them.
 */
export function VarsEditor({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [hidden, setHidden] = useHidden();
  return (
    <div className="vars-editor">
      {hidden ? (
        <pre className="masked" aria-label={`${label} (values hidden)`}>
          {value.trim() ? maskVars(value) : placeholder ? "(none yet)" : ""}
        </pre>
      ) : (
        <textarea aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />
      )}
      <label className="hide-values">
        <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hide values
      </label>
    </div>
  );
}
