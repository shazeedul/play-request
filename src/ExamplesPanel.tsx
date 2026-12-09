import { useState } from "react";
import { defaultName, exampleRes, type Example } from "./examples";
import { ResponseView, type Res } from "./Response";

/** The "Save as example" control on a response: a button that asks for a name in place, without a pop-up. */
export function SaveExample({ res, onSave }: { res: Res; onSave: (name: string) => void }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [saved, setSaved] = useState("");

  const commit = () => {
    const finalName = name.trim() || defaultName(res);
    onSave(finalName);
    setNaming(false);
    setSaved(`Added "${finalName}" to Examples. Save the request (Ctrl+S) to keep it.`);
  };

  if (!naming) {
    return (
      <>
        <button
          type="button"
          onClick={() => {
            setName(defaultName(res));
            setSaved("");
            setNaming(true);
          }}
        >
          Save as example
        </button>
        {saved && <span role="status">{saved}</span>}
      </>
    );
  }
  return (
    <span className="inline-form">
      <input
        aria-label="Example name"
        value={name}
        autoFocus
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") setNaming(false);
        }}
      />
      <button type="button" onClick={commit}>
        Save
      </button>
      <button type="button" onClick={() => setNaming(false)}>
        Cancel
      </button>
    </span>
  );
}

/** The request's saved examples: rename, view, delete. They are part of the request, so they are saved with it. */
export function ExamplesTab({ examples, onChange }: { examples: Example[]; onChange: (e: Example[]) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const update = (i: number, patch: Partial<Example>) => onChange(examples.map((e, j) => (j === i ? { ...e, ...patch } : e)));

  const note = (
    <p className="hint">
      Examples are saved in the request file with the response's headers and body, so take out anything secret (tokens,
      cookies) before sharing the folder.
    </p>
  );
  if (!examples.length) {
    return (
      <>
        <p className="hint">No examples yet. Send the request, then press "Save as example" on the response.</p>
        {note}
      </>
    );
  }
  return (
    <>
      <ul className="examples">
        {examples.map((ex, i) => (
          <li key={i}>
            <div className="bar">
              <input aria-label={`Example name ${i + 1}`} value={ex.name} onChange={(e) => update(i, { name: e.target.value })} />
              <strong className={ex.response.status < 400 ? "ok" : "bad"}>
                {ex.response.status} {ex.response.statusText}
              </strong>
              <button type="button" aria-pressed={open === i} onClick={() => setOpen(open === i ? null : i)}>
                {open === i ? "Hide" : "Show"}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (confirm !== i) return setConfirm(i);
                  onChange(examples.filter((_, j) => j !== i));
                  setConfirm(null);
                  setOpen(null);
                }}
              >
                {confirm === i ? "Click again to delete" : "Delete"}
              </button>
            </div>
            {open === i && (
              <div className="example-view">
                <p className="hint">
                  {ex.savedAt ? `Saved ${new Date(ex.savedAt).toLocaleString()}` : "Imported"} from {ex.request.method} {ex.request.url || "(no URL)"}
                  {ex.response.truncated ? ". The body was cut at 512 KB." : ""}
                </p>
                <ResponseView res={exampleRes(ex)} showTime={false} />
              </div>
            )}
          </li>
        ))}
      </ul>
      {note}
    </>
  );
}
