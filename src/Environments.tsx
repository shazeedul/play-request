import { useEffect, useState } from "react";
import { folderName } from "./Collections";
import { DYNAMIC_NAMES } from "./dynamic";
import { VarsEditor } from "./VarsEditor";
import { fileSafe } from "./postman";
import { toPostmanEnv } from "./postmanExport";
import { host } from "./host";
import { hasSecrets, isLocked, openVars, sealVars, valuesKey } from "./vault";
import { foldersAbove, parseFolder, updateFolder } from "./inherit";

export type Env = { name: string; vars: string };
export type EnvState = { envs: Env[]; active: number };

const KEY = "environments";

let keyAsked: Promise<CryptoKey> | null = null;

/** The key for secret values, from the OS keychain: null without the engine, or with why it can't be had. */
/** `needed`: there is something to seal or open, so the keychain isn't touched by someone with no secrets. */
function useValuesKey(needed: boolean) {
  const [got, setGot] = useState<{ key: CryptoKey | null; error: string }>({ key: null, error: "" });
  const engine = host.platform.engine;
  useEffect(() => {
    if (!engine || !needed) return;
    let current = true;
    keyAsked ??= host.secretKey().then(valuesKey);
    keyAsked.then(
      (key) => current && setGot({ key, error: "" }),
      (err) => {
        keyAsked = null;
        if (current) setGot({ key: null, error: String(err) });
      },
    );
    return () => {
      current = false;
    };
  }, [engine, needed]);
  return got;
}

/**
 * Keeps `value` in localStorage with its secret-looking values sealed (vault.ts), and opens what it finds sealed. `map`
 * applies a change to every variables text in it. Without a key, what was read is written back as it is.
 */
function useSealed<T>(value: T, set: (v: T) => void, map: (v: T, f: (vars: string) => Promise<string>) => Promise<T>, write: (v: T) => void, needed: boolean) {
  const { key } = useValuesKey(needed);
  useEffect(() => {
    if (!key) return write(value);
    let current = true;
    void (async () => {
      const opened = await map(value, (t) => openVars(t, key));
      if (!current) return;
      if (JSON.stringify(opened) !== JSON.stringify(value)) return set(opened);
      const sealed = await map(value, (t) => sealVars(t, key));
      if (current) write(sealed);
    })();
    return () => {
      current = false;
    };
  }, [value, key]);
}

const mapEnvs = async (s: EnvState, f: (vars: string) => Promise<string>): Promise<EnvState> => ({
  ...s,
  envs: await Promise.all(s.envs.map(async (e) => ({ ...e, vars: await f(e.vars) }))),
});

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
  useSealed(state, setState, mapEnvs, (s) => localStorage.setItem(KEY, JSON.stringify(s)), state.envs.some((e) => hasSecrets(e.vars)));
  return [state, setState] as const;
}

/** The globals: variables every request sees, below its environment and its collection's. Kept with the app, like environments. */
export function useGlobals() {
  const [globals, setGlobals] = useState(() => localStorage.getItem("globals") ?? "");
  useSealed(globals, setGlobals, (v, f) => f(v), (v) => localStorage.setItem("globals", v), hasSecrets(globals));
  return [globals, setGlobals] as const;
}

/**
 * The variables of the collection, or of a folder above the open request: every request below sees them, below its
 * environment. They are saved with the collection (in that folder's folder.json), so they travel with it in Git.
 */
function FolderVariables({ root, name, version, onSaved }: { root: string; name: string; version: number; onSaved: () => void }) {
  const levels = foldersAbove(name).reverse(); // the collection first
  const [level, setLevel] = useState("");
  const shown = levels.includes(level) ? level : "";
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const where = shown ? `the folder "${shown}"` : `the collection (${folderName(root)})`;

  useEffect(() => {
    setText(null);
    let current = true;
    host.loadFolder(root, shown).then(
      (t) => {
        if (!current) return;
        try {
          setText(parseFolder(t, shown).variables ?? "");
        } catch (err) {
          setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
        }
      },
      (err) => current && setMsg({ text: String(err), bad: true }),
    );
    return () => {
      current = false;
    };
  }, [root, shown, version]);

  async function save() {
    if (text === null) return;
    try {
      const now = await host.loadFolder(root, shown); // read again, so its auth (or anything else in it) is kept as it is now
      await host.saveFolder({ root, folder: shown, content: updateFolder(now, shown, { variables: text }) });
      setMsg({ text: `Saved for ${where}.` });
      onSaved();
    } catch (err) {
      setMsg({ text: err instanceof Error ? err.message : String(err), bad: true });
    }
  }

  return (
    <div className="scope-vars">
      <div className="bar">
        <select aria-label="Variables of" value={shown} onChange={(e) => (setLevel(e.target.value), setMsg(null))}>
          {levels.map((l) => (
            <option key={l} value={l}>
              {l === "" ? `The collection (${folderName(root)})` : `Folder ${l}`}
            </option>
          ))}
        </select>
        <button type="button" onClick={save} disabled={text === null}>
          Save for {shown ? "this folder" : "the collection"}
        </button>
      </div>
      {text !== null && (
        <VarsEditor
          label="Collection variables"
          placeholder={"baseUrl: https://api.example.com\n// every request below sees these, under the environment's"}
          value={text}
          onChange={(v) => (setText(v), setMsg(null))}
        />
      )}
      <p className="hint">
        Saved in {shown ? "this folder's" : "the collection's"} folder.json, so they go with the collection into Git: keep secrets in an
        environment instead. A request sees its own folder's first, then the folders above it, then the collection's.
      </p>
      {msg && (
        <p className={msg.bad ? "error" : "hint"} role="status">
          {msg.text}
        </p>
      )}
    </div>
  );
}

export function EnvironmentBar({
  state, setState, globals, setGlobals, scope, folderVersion, onFolderSaved,
}: {
  state: EnvState;
  setState: (f: (s: EnvState) => EnvState) => void;
  globals: string;
  setGlobals: (text: string) => void;
  /** The collection of the open request, and the request's name (whose folders can have variables); null without a collection. */
  scope: { root: string; name: string } | null;
  folderVersion: number;
  onFolderSaved: () => void;
}) {
  const [open, setOpen] = useState<"env" | "globals" | "collection" | null>(null);
  const editing = open === "env";
  const setEditing = (on: boolean) => setOpen(on ? "env" : null);
  const toggle = (which: "globals" | "collection") => setOpen((o) => (o === which ? null : which));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const env = state.envs[state.active];
  const { error: keyError } = useValuesKey(hasSecrets(globals) || state.envs.some((e) => hasSecrets(e.vars)));
  const locked = isLocked(globals) || state.envs.some((e) => isLocked(e.vars));
  const [exported, setExported] = useState("");

  async function exportEnv(e: Env) {
    try {
      const where = await host.saveFile(`${fileSafe(e.name)}.postman_environment.json`, toPostmanEnv(e.name, e.vars));
      setExported(where === null ? "" : `Exported "${e.name}" to ${where}. The file holds every value, secrets included.`);
    } catch (err) {
      setExported(String(err));
    }
  }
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
        {env && (
          <button type="button" title="Save this environment as a Postman environment file" onClick={() => exportEnv(env)}>
            Export
          </button>
        )}
        <button type="button" aria-pressed={open === "collection"} disabled={scope === null} title={scope ? undefined : "Open or add a collection first"} onClick={() => toggle("collection")}>
          Collection variables
        </button>
        <button type="button" aria-pressed={open === "globals"} onClick={() => toggle("globals")}>
          {globals.trim() ? "Globals ●" : "Globals"}
        </button>
      </div>
      {keyError && (
        <p className="hint" role="status">
          Secret values are kept unencrypted in this app's storage. {keyError}
        </p>
      )}
      {locked && !host.platform.engine && (
        <p className="error" role="status">
          Some secret values are encrypted with the key in this computer's keychain. Connect the local agent to read them.
        </p>
      )}
      {exported && (
        <p className="hint" role="status">
          {exported}
        </p>
      )}
      {open === "globals" && (
        <>
          <VarsEditor
            label="Globals"
            placeholder={"userAgent: play-request\n// every request sees these, under its environment's and its collection's"}
            value={globals}
            onChange={setGlobals}
          />
          <p className="hint">Every request in every collection sees these, below its environment and its collection. Kept in this app, not in a file.</p>
        </>
      )}
      {open === "collection" && scope && <FolderVariables root={scope.root} name={scope.name} version={folderVersion} onSaved={onFolderSaved} />}
      <details className="dynamic">
        <summary>Dynamic variables</summary>
        <p className="hint">
          Fresh values on every send, in the URL, headers, body and auth, and in the values of your own variables. No setup needed.
          Anything else in {"{{double braces}}"} stays as typed.
        </p>
        <p className="hint">
          Type <code>{"{{"}</code> in the URL, headers or body to pick a variable (arrow keys, then Enter or Tab; Esc closes the list).
          Variables there are underlined: <mark className="var env">orange</mark> defined (in the environment, the collection's or
          a folder's variables, or the globals),{" "}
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
          <VarsEditor
            label="Variables"
            placeholder={"baseUrl: https://api.example.com\n// lines starting with // are skipped\nUse as {{baseUrl}} in the URL, headers or body."}
            value={env.vars}
            onChange={(vars) => update({ vars })}
          />
        </>
      )}
    </section>
  );
}
