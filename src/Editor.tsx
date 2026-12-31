import { useEffect, useMemo, useRef, useState } from "react";
import { BODY_TYPES, isFormType } from "./bodyTypes";
import { GraphqlEditor } from "./GraphqlEditor";
import { INTROSPECTION } from "./graphql";
import { sign } from "./sign";
import { runSaved } from "./runSaved";
import { secretsIn } from "./secrets";
import { withCookies } from "./cookieJar";
import { host } from "./host";
import { AuthEditor, NO_AUTH, type Auth } from "./Auth";
import { Tabs } from "./Tabs";
import { ResponseView, type Res } from "./Response";
import { ExamplesTab, SaveExample } from "./ExamplesPanel";
import { makeExample, type Example } from "./examples";
import { folderName } from "./Collections";
import { CodePanel } from "./Code";
import { parseCurl } from "./curl";
import { sendWithScripts, type RunScript, type ScriptOutput } from "./pipeline";
import { runInWorker, scriptSend } from "./scripting";
import { ScriptEditor, ScriptResults, hasOutput } from "./Script";
import { withLocals } from "./vars";
import { fillAll } from "./dynamic";
import { VarInput, VarTextarea } from "./VarField";
import { activeLines, allStrings, definedVars, undefinedVars } from "./highlight";
import { authForSend } from "./oauthFlow";
import { folderScripts, folderVariables, resolveAuth, type FolderScript, type Resolved } from "./inherit";
import { FolderScripts } from "./FolderScripts";
import { scopeChanges, scopedVars, type FolderVars, type ScopeChanges } from "./scopes";
import { InheritPanel } from "./InheritPanel";
import { shortcutFor } from "./keys";
import type { HistoryEntry } from "./history";
import { loggedSend, scriptLines, type ConsoleLine } from "./consoleLog";
import { asBearer, fillVars, tokenStore } from "./oauth";
import type { Tab } from "./openTabs";
import { SettingsTab } from "./SettingsTab";
import { ParamsTab } from "./ParamsTab";
import { fillPath, pathVarNames, queryRows } from "./url";
import { DEFAULT_SETTINGS, type RequestSettings } from "./settings";
import { Divider, useSplit } from "./Divider";

/** A request as saved in a `.req.json` file (the file name is its name). */
export type Draft = {
  method: string;
  url: string;
  /** Values of the URL's `:name` segments. */
  pathVars?: Record<string, string>;
  headers: string;
  bodyType: string;
  body: string;
  auth: Auth;
  settings: RequestSettings;
  preScript: string;
  testScript: string;
  examples: Example[];
};

export const EMPTY: Draft = { method: "GET", url: "", headers: "", bodyType: "none", body: "", auth: NO_AUTH, settings: DEFAULT_SETTINGS, preScript: "", testScript: "", examples: [] };
export const NEW_NAME = "New request";
const fileText = (d: Draft) => JSON.stringify(d, null, 2) + "\n";

/** What a tab's editor starts from. */
export type Start = { draft: Draft; name: string };

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

/**
 * One open request: its fields, its response and its unsaved edits. Every open tab has one; the ones not shown stay
 * mounted (just hidden), so nothing in them is lost. Where the request is saved (`tab.root`, `tab.saved`) is kept by the
 * app, which also shows the name and the unsaved mark on the tab, so this reports those changes through `onMeta`.
 */
export function Editor({
  tab,
  active,
  visible,
  roots,
  vars: envVars,
  globals,
  folderVersion: appFolderVersion,
  envName,
  commitScopes,
  onSent,
  onLog,
  onMeta,
  onSaved,
}: {
  tab: Tab<Start>;
  active: boolean;
  /** The requests are on screen (no page or panel over them). */
  visible: boolean;
  roots: string[];
  /** The active environment's variables, and its name (null when none is selected). */
  vars: string;
  /** The globals (below the environment and the collection's variables). */
  globals: string;
  /** Bumped when any folder's settings were saved, so the variables and auth that come from folders are read again. */
  folderVersion: number;
  envName: string | null;
  /** Variables changed by scripts, saved where they belong (environment, globals, a folder's or the collection's). */
  commitScopes: (root: string | null, changes: ScopeChanges) => void;
  /** Lines for the console: what went out and came back, and what scripts printed. */
  onLog?: (lines: ConsoleLine[]) => void;
  /** A request was sent (for the history). */
  onSent?: (entry: Omit<HistoryEntry, "bodyLeftOut">) => void;
  onMeta: (patch: Partial<Pick<Tab<Start>, "root" | "saved" | "label" | "dirty">>) => void;
  /** A request file was saved or deleted, so the sidebar lists must be read again. */
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState(tab.start.draft);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const [name, setName] = useState(tab.start.name);
  const [savedText, setSavedText] = useState(() => fileText(tab.start.draft));
  const [fileMsg, setFileMsg] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [reqTab, setReqTab] = useState<"params" | "auth" | "headers" | "body" | "pre" | "tests" | "examples" | "settings">("headers");
  const [res, setRes] = useState<Res | null>(null);
  // The request as it was when the shown response came back, so "Save as example" records what was really sent.
  const [sentRequest, setSentRequest] = useState<{ method: string; url: string; bodyType: string; body: string } | null>(null);
  const [scriptOut, setScriptOut] = useState<ScriptOutput | null>(null);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  // Cancels the send in progress (Send turns into Cancel while one is).
  const sendControl = useRef<AbortController | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // Bumped when an OAuth 2.0 token is saved or cleared, so what depends on it is worked out again.
  const [tokenVersion, setTokenVersion] = useState(0);
  const saveRoot = tab.root ?? roots[0] ?? null;
  // A request that inherits its auth uses its folder's or the collection's; worked out again when any of them changes.
  const [inherited, setInherited] = useState<Resolved | null>(null);
  const [inheritError, setInheritError] = useState("");
  const [ownFolderVersion, setFolderVersion] = useState(0);
  const folderVersion = ownFolderVersion + appFolderVersion;
  const readFolder = (root: string | null) => (folder: string) => (root === null ? Promise.resolve("") : host.loadFolder(root, folder));
  // The variables of the folders this request is in, and of its collection: a send sees them under the environment's.
  const [chain, setChain] = useState<FolderVars[]>([]);
  useEffect(() => {
    let current = true;
    folderVariables(name.trim(), readFolder(saveRoot)).then(
      (c) => current && setChain(c),
      () => current && setChain([]), // a broken folder file is reported when sending
    );
    return () => {
      current = false;
    };
  }, [saveRoot, name, folderVersion]);
  // Every variable this request sees, as one text: environment, folders, collection, globals (see scopes.ts).
  const vars = useMemo(() => scopedVars({ env: envVars, folders: chain, globals }), [envVars, chain, globals]);
  useEffect(() => {
    setInherited(null);
    setInheritError("");
    if (draft.auth.type !== "inherit") return;
    let current = true;
    resolveAuth(draft.auth, name.trim(), readFolder(saveRoot)).then(
      (r) => current && setInherited(r),
      (err) => current && setInheritError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      current = false;
    };
  }, [draft.auth.type, saveRoot, name, folderVersion]);
  const effectiveAuth = (draft.auth.type === "inherit" ? (inherited?.auth ?? NO_AUTH) : draft.auth) as Auth;

  // What the Code panel uses: the request as Send would build it, with an OAuth 2.0 setting shown as its saved token.
  const sendable = useMemo(() => {
    const token = effectiveAuth.type === "oauth2" ? tokenStore(localStorage).get(fillVars(effectiveAuth, vars)) : null;
    // Only the request itself: scripts and examples can be large and are not part of what is sent.
    const { method, headers, bodyType, body } = draft;
    const url = fillPath(draft.url, draft.pathVars);
    return fillAll({ method, url, headers, bodyType, body, auth: asBearer(effectiveAuth, token), vars }); // {{$guid}} etc. show as sample values
  }, [draft.method, draft.url, draft.pathVars, draft.headers, draft.bodyType, draft.body, effectiveAuth, vars, tokenVersion]);
  // Which {{variables}} exist (for the colours), and which used ones don't (for the warning under the URL).
  const defs = useMemo(() => definedVars(vars, [draft.preScript, draft.testScript]), [vars, draft.preScript, draft.testScript]);
  const missing = useMemo(
    () => undefinedVars([draft.url, ...Object.values(draft.pathVars ?? {}), activeLines(draft.headers), ...(draft.bodyType === "none" ? [] : [draft.body]), ...allStrings(effectiveAuth)], defs),
    [draft.url, draft.pathVars, draft.headers, draft.bodyType, draft.body, effectiveAuth, defs],
  );
  const [codeOpen, setCodeOpen] = useState(false);
  const [split, setSplit] = useSplit();
  const [notice, setNotice] = useState<{ text: string; bad?: boolean } | null>(null);

  const dirty = fileText(draft) !== savedText || name !== (tab.saved ?? NEW_NAME);

  // The tab shows the name and an unsaved mark.
  useEffect(() => {
    onMeta({ label: name.trim() || NEW_NAME, dirty });
  }, [name, dirty]);

  async function save() {
    if (!saveRoot) return setFileMsg(host.platform.engine ? "Open a collection folder to save requests." : "Add a collection to save requests.");
    const target = name.trim();
    try {
      await host.saveRequest({ root: saveRoot, old: tab.saved, name: target, content: fileText(draft) });
      setSavedText(fileText(draft));
      setName(target);
      onMeta({ root: saveRoot, saved: target });
      onSaved();
      const secrets = secretsIn(fileText(draft));
      setFileMsg(secrets.length ? `Saved. This file now holds what looks like a secret (${secrets.join(", ")}). Keep it in an environment variable and write {{name}} here if the file is shared.` : "");
    } catch (err) {
      setFileMsg(String(err));
    }
  }

  const engine = host.platform.engine; // read while drawing: in a browser it changes when the local agent connects
  // The dialog gives a full path, which is what a file field or a binary body holds.
  async function addFileField() {
    const path = await host.pickFile("Choose a file to send");
    if (path) setDraft((d) => ({ ...d, body: `${d.body}${d.body === "" || d.body.endsWith("\n") ? "" : "\n"}file: @${path}` }));
  }
  async function chooseBodyFile() {
    const path = await host.pickFile("Choose the file to send as the body");
    if (path) set({ body: path });
  }

  async function remove() {
    if (tab.saved === null || tab.root === null) return; // the Delete button only shows for a saved request
    if (!confirmDelete) return setConfirmDelete(true);
    try {
      await host.deleteRequest(tab.root, tab.saved);
      onSaved();
      // The tab stays, as a new request in the same collection.
      setDraft(EMPTY);
      setSavedText(fileText(EMPTY));
      setName(NEW_NAME);
      onMeta({ saved: null });
      setRes(null);
      setSentRequest(null);
      setScriptOut(null);
      setError("");
      setFileMsg("");
      setConfirmDelete(false);
      setNotice(null);
    } catch (err) {
      setFileMsg(String(err));
    }
  }

  // Ctrl+S saves the shown request, Ctrl+Enter sends it (Cmd on a Mac). Re-subscribed every render so it always sees the latest draft.
  // Neither acts while the request is out of sight (nothing is sent unseen), but Ctrl+S still never opens the browser's dialog.
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const s = shortcutFor(e);
      if (s?.do !== "save" && s?.do !== "send") return;
      e.preventDefault();
      if (!visible) return;
      if (s.do === "save") save();
      else if (draft.url.trim() && !sendControl.current) formRef.current?.requestSubmit();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Asks the request's address for its GraphQL schema, with its headers, auth and variables but none of its scripts. */
  async function introspect(): Promise<string> {
    const folders = await folderVariables(name.trim(), readFolder(saveRoot));
    const vars = scopedVars({ env: envVars, folders, globals });
    let auth = (await resolveAuth(draft.auth, name.trim(), readFolder(saveRoot))).auth as Auth;
    if (auth.type === "oauth2") auth = (await authForSend(auth, vars)) as Auth;
    const payload = fillAll({ method: "POST", url: fillPath(draft.url, draft.pathVars), headers: draft.headers, bodyType: "json", body: INTROSPECTION, auth, settings: draft.settings, vars });
    return (await host.send(sign(withCookies(payload)))).body;
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (sendControl.current) return; // Enter in the URL field while a send is going on
    const control = new AbortController();
    sendControl.current = control;
    setSending(true);
    try {
      let auth: Auth = draft.auth;
      let before: string; // every variable the send starts with
      let around: FolderScript[];
      try {
        around = await folderScripts(name.trim(), readFolder(saveRoot));
        // The folders' variables and "Inherit from parent" are read fresh now, so what was just saved there is what is sent.
        const folders = await folderVariables(name.trim(), readFolder(saveRoot));
        before = scopedVars({ env: envVars, folders, globals });
        auth = (await resolveAuth(auth, name.trim(), readFolder(saveRoot))).auth as Auth;
        // OAuth 2.0: use the saved token, refreshing or (for client credentials) fetching one when needed. It is sent as Bearer.
        if (auth.type === "oauth2") {
          auth = (await authForSend(auth, before)) as Auth;
          setTokenVersion((v) => v + 1);
        }
      } catch (err) {
        setRes(null);
        setScriptOut(null);
        setError(err instanceof Error ? err.message : String(err));
        return;
      }
      const runScripts: RunScript = (source, ctx, saved) =>
        runInWorker(source, ctx, (req) => (req.saved && saved ? saved(req) : scriptSend(req, withLocals(ctx.vars, ctx.local))));
      const r = await sendWithScripts({
        name,
        request: { method: draft.method, url: draft.url, pathVars: draft.pathVars, headers: draft.headers, bodyType: draft.bodyType, body: draft.body, auth, settings: draft.settings },
        preScript: draft.preScript,
        testScript: draft.testScript,
        around,
        vars: before,
        send: loggedSend((payload) => host.send(payload, control.signal), name.trim() || NEW_NAME, (line) => onLog?.([line])),
        run: runScripts,
        runSaved:
          saveRoot === null
            ? undefined
            : runSaved({
                names: () => host.listRequests(saveRoot),
                load: async (n) => JSON.parse(await host.loadRequest(saveRoot, n)),
                loadFolder: readFolder(saveRoot),
                authFor: async (a, v) => ((a as Auth).type === "oauth2" ? authForSend(a as Auth, v) : a),
                send: (payload) => host.send(payload, control.signal),
                run: runScripts,
                digestHidden: host.platform.web && !host.platform.engine,
              }),
        digestHidden: host.platform.web && !host.platform.engine,
      });
      if (r.out.logs.length) onLog?.(scriptLines(r.out.logs, name.trim() || NEW_NAME));
      // Variables set by scripts are saved where they belong; with no environment selected, one is created for theirs.
      if (r.vars !== before) {
        const changes = scopeChanges(before, r.vars);
        if (envName === null && changes.env?.trim()) r.out.logs.push({ level: "info", text: 'Created the environment "Script variables" for variables set by scripts.' });
        if (saveRoot === null && changes.folders.length) r.out.logs.push({ level: "warn", text: "Collection variables set by the script were not kept: this request isn't in a collection." });
        commitScopes(saveRoot, changes);
      }
      // The history keeps what was sent as it is in the editor ({{variables}} as typed); a pre-request script that failed sent nothing.
      if (r.res || r.error) {
        onSent?.({
          id: crypto.randomUUID(),
          at: new Date().toISOString(),
          request: { method: draft.method, url: draft.url, headers: draft.headers, bodyType: draft.bodyType, body: draft.body, auth: draft.auth, settings: draft.settings, ...(draft.pathVars ? { pathVars: draft.pathVars } : {}) },
          root: saveRoot,
          name: tab.saved,
          status: r.res?.status ?? 0,
          ms: r.res?.ms ?? 0,
          ...(r.error ? { error: r.error } : {}),
        });
      }
      setRes(r.res);
      setSentRequest({ method: draft.method, url: fillPath(draft.url, draft.pathVars), bodyType: draft.bodyType, body: draft.body });
      setError(r.error);
      setScriptOut(hasOutput(r.out) ? r.out : null);
    } finally {
      sendControl.current = null;
      setSending(false);
    }
  }

  return (
    // The request above, its response below; each scrolls by itself (the smallest pane is in App.css too).
    <div className="editor" hidden={!active} style={{ gridTemplateRows: `minmax(160px, ${split}fr) auto minmax(160px, ${100 - split}fr)` }}>
      <div className="request">
        <section>
          <div className="bar">
            <input
              aria-label="Request name"
              title="Use / for folders, e.g. users/Get user"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            {tab.saved === null && roots.length > 1 && (
              <select aria-label="Save to collection" value={saveRoot ?? ""} onChange={(e) => onMeta({ root: e.target.value })}>
                {roots.map((r) => (
                  <option key={r} value={r}>
                    {folderName(r)}
                  </option>
                ))}
              </select>
            )}
            <button type="button" onClick={save} title="Save (Ctrl+S)">
              {dirty ? "Save •" : "Save"}
            </button>
            {tab.saved !== null && (
              <button type="button" onClick={remove}>
                {confirmDelete ? "Click again to delete" : "Delete"}
              </button>
            )}
          </div>
          {fileMsg && <p className="error">{fileMsg}</p>}
        </section>

        <form className="bar" onSubmit={send} ref={formRef}>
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
                // scripts and the rest of the editor are left as they are, and so are the settings the command doesn't mention
                setDraft((d) => ({ ...d, ...request, settings: { ...d.settings, ...request.settings } }));
                setNotice({ text: ["Filled in from the cURL command.", ...notes].join(" ") });
              } catch (err) {
                setNotice({ text: `Couldn't read that cURL command: ${err instanceof Error ? err.message : err}`, bad: true });
              }
            }}
            autoFocus
          />
          {sending ? (
            <button type="button" onClick={() => sendControl.current?.abort()} title="Stop waiting for the answer">
              Cancel
            </button>
          ) : (
            <button type="submit" disabled={!draft.url.trim()} title="Send (Ctrl+Enter)">
              Send
            </button>
          )}
          <button type="button" aria-pressed={codeOpen} onClick={() => setCodeOpen(!codeOpen)}>
            Code
          </button>
        </form>
        {missing.length > 0 && (
          <p className="warn" role="note">
            Not defined{envName !== null ? ` in "${envName}"` : " (no environment is selected)"}: {missing.map((n) => `{{${n}}}`).join(", ")}.{" "}
            {envName !== null ? "Add them to the environment" : "Pick or create an environment"}, or set them in a pre-request script; otherwise they are
            sent as typed.
          </p>
        )}
        {notice && (
          <p className={notice.bad ? "error" : "hint"} role="status">
            {notice.text}
          </p>
        )}
        {codeOpen && effectiveAuth.type === "digest" && (
          <p className="hint">
            Digest auth is worked out from the server's reply, so these snippets show the first request, without it. Libraries such as
            curl (<code>--digest -u name:password</code>) and Python's <code>requests</code> (<code>HTTPDigestAuth</code>) do the second step for you.
          </p>
        )}
        {codeOpen && effectiveAuth.type === "ntlm" && (
          <p className="hint">
            NTLM is worked out from the server's reply, so these snippets show the request without it. curl does it with <code>--ntlm -u name:password</code>.
          </p>
        )}
        {codeOpen && <CodePanel req={sendable} />}

        <section>
          <Tabs
            tabs={[
              ["params", queryRows(draft.url).length || pathVarNames(draft.url).length ? "Params ●" : "Params"],
              ["auth", effectiveAuth.type === "none" ? "Auth" : "Auth ●"],
              ["headers", "Headers"],
              ["body", "Body"],
              ["pre", draft.preScript.trim() ? "Pre-request ●" : "Pre-request"],
              ["tests", draft.testScript.trim() ? "Tests ●" : "Tests"],
              ["examples", draft.examples.length ? `Examples (${draft.examples.length})` : "Examples"],
              ["settings", JSON.stringify(draft.settings) === JSON.stringify(DEFAULT_SETTINGS) ? "Settings" : "Settings ●"],
            ]}
            value={reqTab}
            onChange={setReqTab}
          />
          {reqTab === "params" ? (
            <ParamsTab url={draft.url} pathVars={draft.pathVars} defs={defs} onChange={set} />
          ) : reqTab === "auth" ? (
            <AuthEditor auth={draft.auth} onChange={(auth) => set({ auth })} vars={vars} onToken={() => setTokenVersion((v) => v + 1)}>
              {draft.auth.type === "inherit" && (
                <InheritPanel
                  root={saveRoot}
                  name={name.trim()}
                  resolved={inherited}
                  error={inheritError}
                  vars={vars}
                  onChanged={() => setFolderVersion((v) => v + 1)}
                  onToken={() => setTokenVersion((v) => v + 1)}
                />
              )}
            </AuthEditor>
          ) : reqTab === "pre" ? (
            <>
              <ScriptEditor kind="prerequest" value={draft.preScript} onChange={(preScript) => set({ preScript })} />
              <FolderScripts root={saveRoot} name={name.trim()} kind="prerequest" onSaved={() => setFolderVersion((v) => v + 1)} />
            </>
          ) : reqTab === "tests" ? (
            <>
              <ScriptEditor kind="test" value={draft.testScript} onChange={(testScript) => set({ testScript })} />
              <FolderScripts root={saveRoot} name={name.trim()} kind="test" onSaved={() => setFolderVersion((v) => v + 1)} />
            </>
          ) : reqTab === "examples" ? (
            <ExamplesTab examples={draft.examples} onChange={(examples) => set({ examples })} />
          ) : reqTab === "settings" ? (
            <SettingsTab value={draft.settings} onChange={(settings) => set({ settings })} />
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
                  {draft.bodyType === "formdata" ? (
                    <>
                      Sent as multipart/form-data, with its Content-Type set for you. A value that starts with <code>@</code> is a file to
                      send (<code>photo: @C:\pics\me.png</code>); write <code>\@</code> for text that starts with an @.
                      {!engine && " Sending a file needs the desktop app or the local agent: a browser tab can't read files from your disk."}
                    </>
                  ) : (
                    "Sent as application/x-www-form-urlencoded."
                  )}
                </p>
              )}
              {draft.bodyType === "formdata" && engine && (
                <button type="button" onClick={addFileField}>
                  Add a file field…
                </button>
              )}
              {draft.bodyType === "binary" && (
                <>
                  <p className="hint">
                    The file at this path is sent as the body, as it is, with Content-Type application/octet-stream unless you add that header
                    yourself. The path can use {"{{variables}}"}.
                    {!engine && " Sending a file needs the desktop app or the local agent: a browser tab can't read files from your disk."}
                  </p>
                  <div className="bar">
                    <VarInput
                      name="body-file"
                      label="File path"
                      defs={defs}
                      placeholder="Path of the file to send, for example C:\data\photo.png"
                      value={draft.body}
                      onChange={(body) => set({ body })}
                    />
                    {engine && (
                      <button type="button" onClick={chooseBodyFile}>
                        Choose file…
                      </button>
                    )}
                  </div>
                </>
              )}
              {draft.bodyType === "graphql" && <GraphqlEditor body={draft.body} onChange={(body) => set({ body })} introspect={introspect} />}
              {draft.bodyType !== "none" && draft.bodyType !== "binary" && draft.bodyType !== "graphql" && (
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
      </div>

      <Divider value={split} onChange={setSplit} />

      <section className="response" aria-live="polite">
        {!res && !error && !scriptOut && <p className="hint">Send a request to see the response here.</p>}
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
                  const req = sentRequest ?? { method: draft.method, url: fillPath(draft.url, draft.pathVars), bodyType: draft.bodyType, body: draft.body };
                  setDraft((d) => ({ ...d, examples: [...d.examples, makeExample(exampleName, req, res)] }));
                }}
              />
            }
          />
        )}
      </section>
    </div>
  );
}
