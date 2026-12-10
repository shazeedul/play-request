import { useEffect, useMemo, useState } from "react";
import { BODY_TYPES, isFormType } from "./bodyTypes";
import { host } from "./host";
import { AuthEditor, NO_AUTH, type Auth } from "./Auth";
import { Tabs } from "./Tabs";
import { ResponseView, type Res } from "./Response";
import { ExamplesTab, SaveExample } from "./ExamplesPanel";
import { cleanExamples, makeExample, type Example } from "./examples";
import { EnvironmentBar, useEnvironments } from "./Environments";
import { Collections, folderName, useCollectionRoots } from "./Collections";
import { ImportButton } from "./Import";
import { CodePanel } from "./Code";
import { parseCurl } from "./curl";
import { sendWithScripts, type ScriptOutput } from "./pipeline";
import { runInWorker, scriptSend } from "./scripting";
import { ScriptEditor, ScriptResults, hasOutput } from "./Script";
import { withLocals } from "./vars";
import { fillAll } from "./dynamic";
import { VarInput, VarTextarea } from "./VarField";
import { activeLines, allStrings, definedVars, undefinedVars } from "./highlight";
import { authForSend } from "./oauthFlow";
import { RunnerPanel } from "./RunnerPanel";
import { MockPanel } from "./MockPanel";
import { asBearer, fillVars, tokenStore } from "./oauth";
import "./App.css";

/** A request as saved in a `.req.json` file (the file name is its name). */
type Draft = {
  method: string;
  url: string;
  headers: string;
  bodyType: string;
  body: string;
  auth: Auth;
  preScript: string;
  testScript: string;
  examples: Example[];
};

const EMPTY: Draft = { method: "GET", url: "", headers: "", bodyType: "none", body: "", auth: NO_AUTH, preScript: "", testScript: "", examples: [] };
const NEW_NAME = "New request";
const fileText = (d: Draft) => JSON.stringify(d, null, 2) + "\n";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function App() {
  const [draft, setDraft] = useState(EMPTY);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const [name, setName] = useState(NEW_NAME);
  // Which collection the request belongs to, and its name on disk (null until first saved).
  const [current, setCurrent] = useState<{ root: string | null; saved: string | null }>({ root: null, saved: null });
  const [savedText, setSavedText] = useState(fileText(EMPTY));
  const [fileMsg, setFileMsg] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [listVersion, setListVersion] = useState(0);
  const [roots, setRoots] = useCollectionRoots();

  const [reqTab, setReqTab] = useState<"auth" | "headers" | "body" | "pre" | "tests" | "examples">("headers");
  const [res, setRes] = useState<Res | null>(null);
  // The request as it was when the shown response came back, so "Save as example" records what was really sent.
  const [sentRequest, setSentRequest] = useState<{ method: string; url: string; bodyType: string; body: string } | null>(null);
  const [scriptOut, setScriptOut] = useState<ScriptOutput | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [envState, setEnvState] = useEnvironments();
  const vars = envState.envs[envState.active]?.vars ?? "";
  // Bumped when an OAuth 2.0 token is saved or cleared, so what depends on it is worked out again.
  const [tokenVersion, setTokenVersion] = useState(0);
  // What the Code panel uses: the request as Send would build it, with an OAuth 2.0 setting shown as its saved token.
  const sendable = useMemo(() => {
    const token = draft.auth.type === "oauth2" ? tokenStore(localStorage).get(fillVars(draft.auth, vars)) : null;
    // Only the request itself: scripts and examples can be large and are not part of what is sent.
    const { method, url, headers, bodyType, body } = draft;
    return fillAll({ method, url, headers, bodyType, body, auth: asBearer(draft.auth, token), vars }); // {{$guid}} etc. show as sample values
  }, [draft.method, draft.url, draft.headers, draft.bodyType, draft.body, draft.auth, vars, tokenVersion]);
  // Which {{variables}} exist (for the colours), and which used ones don't (for the warning under the URL).
  const defs = useMemo(() => definedVars(vars, [draft.preScript, draft.testScript]), [vars, draft.preScript, draft.testScript]);
  const missing = useMemo(
    () => undefinedVars([draft.url, activeLines(draft.headers), ...(draft.bodyType === "none" ? [] : [draft.body]), ...allStrings(draft.auth)], defs),
    [draft.url, draft.headers, draft.bodyType, draft.body, draft.auth, defs],
  );
  // The collection whose runner or mock server panel is open (one at a time); the editor is hidden while either is.
  const [runnerRoot, setRunnerRoot] = useState<string | null>(null);
  const [mockRoot, setMockRoot] = useState<string | null>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const saveRoot = current.root ?? roots[0] ?? null;
  const dirty = fileText(draft) !== savedText || name !== (current.saved ?? NEW_NAME);

  function show(root: string | null, saved: string | null, d: Draft) {
    setDraft(d);
    setSavedText(fileText(d));
    setName(saved ?? NEW_NAME);
    setCurrent({ root, saved });
    setRes(null);
    setSentRequest(null);
    setScriptOut(null);
    setError("");
    setFileMsg("");
    setConfirmDelete(false);
    setNotice(null);
  }

  // Switching away from unsaved edits asks first, in-page: window.confirm is a silent "yes" in Tauri's webview.
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (action: () => void) => (dirty ? setLeaving(() => action) : action());

  async function openRequest(root: string, n: string) {
    try {
      const file = JSON.parse(await host.loadRequest(root, n));
      show(root, n, { ...EMPTY, ...file, examples: cleanExamples(file.examples) }); // a hand-edited file can't break the editor
    } catch (err) {
      setFileMsg(`Could not open "${n}": ${err}`);
    }
  }

  async function save() {
    if (!saveRoot) return setFileMsg(host.platform.web ? "Add a collection to save requests." : "Open a collection folder to save requests.");
    const target = name.trim();
    try {
      await host.saveRequest({ root: saveRoot, old: current.saved, name: target, content: fileText(draft) });
      setSavedText(fileText(draft));
      setName(target);
      setCurrent({ root: saveRoot, saved: target });
      setListVersion((v) => v + 1);
      setFileMsg("");
    } catch (err) {
      setFileMsg(String(err));
    }
  }

  async function remove() {
    if (current.saved === null || current.root === null) return; // the Delete button only shows for a saved request
    if (!confirmDelete) return setConfirmDelete(true);
    try {
      await host.deleteRequest(current.root, current.saved);
      setListVersion((v) => v + 1);
      show(current.root, null, EMPTY);
    } catch (err) {
      setFileMsg(String(err));
    }
  }

  // Ctrl+S / Cmd+S saves. Re-subscribed every render so it always sees the latest draft.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Variables set by scripts are saved in the active environment; with none selected, one is created for them.
  function commitVars(newVars: string) {
    setEnvState((s) =>
      s.active >= 0
        ? { ...s, envs: s.envs.map((env, i) => (i === s.active ? { ...env, vars: newVars } : env)) }
        : { envs: [...s.envs, { name: "Script variables", vars: newVars }], active: s.envs.length },
    );
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    try {
      // OAuth 2.0: use the saved token, refreshing or (for client credentials) fetching one when needed. It is sent as Bearer.
      let auth: Auth = draft.auth;
      if (auth.type === "oauth2") {
        try {
          auth = (await authForSend(auth, vars)) as Auth;
          setTokenVersion((v) => v + 1);
        } catch (err) {
          setRes(null);
          setScriptOut(null);
          setError(err instanceof Error ? err.message : String(err));
          return;
        }
      }
      const r = await sendWithScripts({
        name,
        request: { method: draft.method, url: draft.url, headers: draft.headers, bodyType: draft.bodyType, body: draft.body, auth },
        preScript: draft.preScript,
        testScript: draft.testScript,
        vars,
        send: (payload) => host.send(payload),
        run: (source, ctx) => runInWorker(source, ctx, (req) => scriptSend(req, withLocals(ctx.vars, ctx.local))),
      });
      // Variables set by scripts are saved in the active environment; with none selected, one is created for them.
      if (r.vars !== vars) {
        if (envState.active < 0) r.out.logs.push({ level: "info", text: 'Created the environment "Script variables" for variables set by scripts.' });
        commitVars(r.vars);
      }
      setRes(r.res);
      setSentRequest({ method: draft.method, url: draft.url, bodyType: draft.bodyType, body: draft.body });
      setError(r.error);
      setScriptOut(hasOutput(r.out) ? r.out : null);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="app">
      <Collections
        roots={roots}
        setRoots={setRoots}
        version={listVersion}
        current={current}
        onOpen={(root, n) => leave(() => openRequest(root, n))}
        onNew={(root) => leave(() => show(root, null, EMPTY))}
        onRun={(root) => (setMockRoot(null), setRunnerRoot(root))}
        onMock={(root) => (setRunnerRoot(null), setMockRoot(root))}
        extra={
          <ImportButton
            root={saveRoot}
            rootLabel={saveRoot ? folderName(saveRoot) : ""}
            // Switch to an imported environment only if none was selected, so a working setup isn't changed under you.
            addEnvs={(added) =>
              setEnvState((s) => ({ envs: [...s.envs, ...added], active: s.active === -1 ? s.envs.length : s.active }))
            }
            onImported={() => setListVersion((v) => v + 1)}
          />
        }
      />
      {runnerRoot !== null && (
        <main>
          <RunnerPanel
            key={runnerRoot}
            root={runnerRoot}
            label={folderName(runnerRoot)}
            vars={vars}
            envName={envState.envs[envState.active]?.name ?? null}
            commitVars={commitVars}
            onClose={() => setRunnerRoot(null)}
          />
        </main>
      )}
      {mockRoot !== null && (
        <main>
          <MockPanel key={mockRoot} root={mockRoot} label={folderName(mockRoot)} onClose={() => setMockRoot(null)} />
        </main>
      )}
      {/* The editor stays mounted (just hidden) while the runner or the mock panel is open, so nothing in it is lost. */}
      <main hidden={runnerRoot !== null || mockRoot !== null}>
        <EnvironmentBar state={envState} setState={setEnvState} />

        <section>
          <div className="bar">
            <input
              aria-label="Request name"
              title="Use / for folders, e.g. users/Get user"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {current.saved === null && roots.length > 1 && (
              <select
                aria-label="Save to collection"
                value={saveRoot ?? ""}
                onChange={(e) => setCurrent((c) => ({ ...c, root: e.target.value }))}
              >
                {roots.map((r) => (
                  <option key={r} value={r}>
                    {folderName(r)}
                  </option>
                ))}
              </select>
            )}
            <button type="button" onClick={save} title="Ctrl+S">
              {dirty ? "Save •" : "Save"}
            </button>
            {current.saved !== null && (
              <button type="button" onClick={remove}>
                {confirmDelete ? "Click again to delete" : "Delete"}
              </button>
            )}
          </div>
          {fileMsg && <p className="error">{fileMsg}</p>}
          {leaving && (
            <p className="warn" role="alert">
              Unsaved changes to "{name}".{" "}
              <button
                type="button"
                onClick={() => {
                  setLeaving(null);
                  leaving();
                }}
              >
                Discard
              </button>{" "}
              <button type="button" onClick={() => setLeaving(null)}>
                Keep editing
              </button>
            </p>
          )}
        </section>

        <form className="bar" onSubmit={send}>
          <select aria-label="Method" value={draft.method} onChange={(e) => set({ method: e.target.value })}>
            {/* An imported request may use a method that isn't in the list (PROPFIND, LINK...). */}
            {[...new Set([...METHODS, draft.method])].map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <VarInput
            name="url"
            label="URL"
            defs={defs}
            placeholder="Enter a URL (or {{baseUrl}}/users), or paste a cURL command"
            value={draft.url}
            onChange={(url) => set({ url })}
            // Pasting `curl ...` fills in the whole request, replacing what is in the editor now.
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text");
              if (!/^\s*curl(\.exe)?\s/i.test(pasted)) return;
              e.preventDefault();
              try {
                const { request, notes } = parseCurl(pasted);
                setDraft((d) => ({ ...d, ...request })); // scripts and the rest of the editor are left as they are
                setNotice({ text: ["Filled in from the cURL command.", ...notes].join(" ") });
              } catch (err) {
                setNotice({ text: `Couldn't read that cURL command: ${err instanceof Error ? err.message : err}`, bad: true });
              }
            }}
            autoFocus
          />
          <button type="submit" disabled={sending || !draft.url.trim()}>
            {sending ? "Sending…" : "Send"}
          </button>
          <button type="button" aria-pressed={codeOpen} onClick={() => setCodeOpen(!codeOpen)}>
            Code
          </button>
        </form>
        {missing.length > 0 && (
          <p className="warn" role="note">
            Not defined{envState.active >= 0 ? ` in "${envState.envs[envState.active].name}"` : " (no environment is selected)"}:{" "}
            {missing.map((n) => `{{${n}}}`).join(", ")}. {envState.active >= 0 ? "Add them to the environment" : "Pick or create an environment"}, or set them in a
            pre-request script; otherwise they are sent as typed.
          </p>
        )}
        {notice && (
          <p className={notice.bad ? "error" : "hint"} role="status">
            {notice.text}
          </p>
        )}
        {codeOpen && <CodePanel req={sendable} />}

        <section>
          <Tabs
            tabs={[
              ["auth", draft.auth.type === "none" ? "Auth" : "Auth ●"],
              ["headers", "Headers"],
              ["body", "Body"],
              ["pre", draft.preScript.trim() ? "Pre-request ●" : "Pre-request"],
              ["tests", draft.testScript.trim() ? "Tests ●" : "Tests"],
              ["examples", draft.examples.length ? `Examples (${draft.examples.length})` : "Examples"],
            ]}
            value={reqTab}
            onChange={setReqTab}
          />
          {reqTab === "auth" ? (
            <AuthEditor
              auth={draft.auth}
              onChange={(auth) => set({ auth })}
              vars={vars}
              onToken={() => setTokenVersion((v) => v + 1)}
            />
          ) : reqTab === "pre" ? (
            <ScriptEditor kind="prerequest" value={draft.preScript} onChange={(preScript) => set({ preScript })} />
          ) : reqTab === "tests" ? (
            <ScriptEditor kind="test" value={draft.testScript} onChange={(testScript) => set({ testScript })} />
          ) : reqTab === "examples" ? (
            <ExamplesTab examples={draft.examples} onChange={(examples) => set({ examples })} />
          ) : reqTab === "headers" ? (
            <VarTextarea
              label="Headers"
              defs={defs}
              placeholder={"Accept: application/json\n// lines starting with // are skipped"}
              value={draft.headers}
              onChange={(headers) => set({ headers })}
            />
          ) : (
            <>
              <select aria-label="Body type" value={draft.bodyType} onChange={(e) => set({ bodyType: e.target.value })}>
                {BODY_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
              {isFormType(draft.bodyType) && (
                <p className="hint">
                  One <code>name: value</code> per line; <code>//</code> skips a line; values can use {"{{variables}}"}. Names and values are
                  encoded for you.{" "}
                  {draft.bodyType === "formdata"
                    ? "Sent as multipart/form-data, with its Content-Type set for you. File fields aren't supported yet."
                    : "Sent as application/x-www-form-urlencoded."}
                </p>
              )}
              {draft.bodyType !== "none" && (
                <VarTextarea
                  label="Body"
                  defs={defs}
                  value={draft.body}
                  onChange={(body) => set({ body })}
                  placeholder={isFormType(draft.bodyType) ? "name: value\n// lines starting with // are skipped" : undefined}
                />
              )}
            </>
          )}
        </section>

        <section className="response" aria-live="polite">
          {error && <p className="error">{error}</p>}
          {/* With no response (a failed pre-request script, or a send error) the script output is shown on its own. */}
          {!res && scriptOut && <ScriptResults out={scriptOut} />}
          {res && (
            <ResponseView
              res={res}
              scriptOut={scriptOut}
              actions={
                // A new response is a new control: its name box and "added" message belong to the response they were made for.
                <SaveExample
                  key={`${res.status}-${res.ms}-${res.size}-${res.body.length}`}
                  res={res}
                  onSave={(exampleName) => {
                    const req = sentRequest ?? { method: draft.method, url: draft.url, bodyType: draft.bodyType, body: draft.body };
                    setDraft((d) => ({ ...d, examples: [...d.examples, makeExample(exampleName, req, res)] }));
                  }}
                />
              }
            />
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
