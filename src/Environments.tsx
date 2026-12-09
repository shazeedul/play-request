import { useEffect, useState } from "react";
import { DYNAMIC_NAMES } from "./dynamic";

export type Env = { name: string; vars: string };
export type EnvState = { envs: Env[]; active: number };

const KEY = "environments";

// shortcut: environments live in the webview's localStorage; move them to files once collections have a folder on disk.
function load(): EnvState {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "") as EnvState;
  } catch {
    return { envs: [], active: -1 };
  }
}

export function useEnvironments() {
  const [state, setState] = useState(load);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(state)), [state]);
  return [state, setState] as const;
}

export function EnvironmentBar({ state, setState }: { state: EnvState; setState: (f: (s: EnvState) => EnvState) => void }) {
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const env = state.envs[state.active];
  const update = (patch: Partial<Env>) =>
    setState((s) => ({ ...s, envs: s.envs.map((e, i) => (i === s.active ? { ...e, ...patch } : e)) }));

  return (
    <section>
      <div className="bar">
        <select
          aria-label="Environment"
          value={state.active}
          onChange={(e) => {
            setState((s) => ({ ...s, active: Number(e.target.value) }));
            setConfirmDelete(false);
          }}
        >
          <option value={-1}>No environment</option>
          {state.envs.map((e, i) => (
            <option key={i} value={i}>
              {e.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => {
            setState((s) => ({ envs: [...s.envs, { name: `Environment ${s.envs.length + 1}`, vars: "" }], active: s.envs.length }));
            setEditing(true);
          }}
        >
          New
        </button>
        {env && (
          <button type="button" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            Edit
          </button>
        )}
      </div>
      <details className="dynamic">
        <summary>Dynamic variables</summary>
        <p className="hint">
          Fresh values on every send, in the URL, headers, body and auth, and in the values of your own variables. No setup needed.
          Anything else in {"{{double braces}}"} stays as typed.
        </p>
        <p className="hint">
          Type <code>{"{{"}</code> in the URL, headers or body to pick a variable (arrow keys, then Enter or Tab; Esc closes the list).
          Variables there are underlined: <mark className="var env">orange</mark> defined in the environment,{" "}
          <mark className="var dynamic">purple</mark> dynamic, <mark className="var script">blue</mark> set by this request's scripts,{" "}
          <mark className="var unknown">red</mark> not defined.
        </p>
        <p>
          {DYNAMIC_NAMES.map((n) => (
            <code key={n}>{`{{${n}}}`} </code>
          ))}
        </p>
      </details>
      {env && editing && (
        <>
          <div className="bar">
            <input aria-label="Environment name" value={env.name} onChange={(e) => update({ name: e.target.value })} />
            <button
              type="button"
              onClick={() => {
                if (!confirmDelete) return setConfirmDelete(true);
                setState((s) => ({ envs: s.envs.filter((_, i) => i !== s.active), active: -1 }));
                setConfirmDelete(false);
              }}
            >
              {confirmDelete ? "Click again to delete" : "Delete"}
            </button>
          </div>
          <textarea
            aria-label="Variables"
            placeholder={"baseUrl: https://api.example.com\n// lines starting with // are skipped\nUse as {{baseUrl}} in the URL, headers or body."}
            value={env.vars}
            onChange={(e) => update({ vars: e.target.value })}
          />
        </>
      )}
    </section>
  );
}
