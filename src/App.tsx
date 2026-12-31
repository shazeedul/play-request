import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { host, agent } from "./host";
import { AccountPanel } from "./AccountPanel";
import { LinkPanel } from "./LinkPanel";
import { AgentPanel } from "./AgentPanel";
import { DesktopAgentPanel } from "./DesktopAgentPanel";
import { isFolderPath } from "./hostAgent";
import { EnvironmentBar, useEnvironments, useGlobals } from "./Environments";
import { updateFolder } from "./inherit";
import type { ScopeChanges } from "./scopes";
import { Collections, folderName, useCollectionRoots } from "./Collections";
import { ImportButton } from "./Import";
import { RunnerPanel } from "./RunnerPanel";
import { RunBar } from "./RunBar";
import { MockPanel } from "./MockPanel";
import { GitPanel } from "./GitPanel";
import { Rail, type Page, type Side } from "./Rail";
import { SettingsPanel } from "./SettingsPanel";
import { RealtimePanel } from "./RealtimePanel";
import { NetworkPanel } from "./NetworkPanel";
import { TeamsPanel } from "./TeamsPanel";
import { CommandBar } from "./CommandBar";
import type { Command } from "./commands";
import { cleanExamples } from "./examples";
import { cleanSettings } from "./settings";
import { Editor, EMPTY, NEW_NAME, type Draft, type Start } from "./Editor";
import { HistoryPanel, useHistory } from "./HistoryPanel";
import { addEntry, type HistoryEntry } from "./history";
import { addLines, type ConsoleLine } from "./consoleLog";
import { ConsolePanel } from "./ConsolePanel";
import { TabStrip } from "./TabStrip";
import { DEFAULT_RUN, useRun } from "./useRun";
import * as T from "./openTabs";
import { renameFolder } from "./renameFolder";
import { SHORTCUTS, shortcutFor } from "./keys";
import { shownView } from "./view";
import "./App.css";

const blankTab = (root: string | null, folder?: string): T.NewTab<Start> => {
  const name = folder ? `${folder}/${NEW_NAME}` : NEW_NAME;
  return { root, saved: null, label: name, dirty: false, start: { draft: EMPTY, name } };
};

/** Which saved requests were open, so they open again next time. Only their names: unsaved edits are not kept. */
const OPEN_TABS = "openTabs";
type OpenTabs = { tabs: { root: string; saved: string }[]; active: number };
const lastTabs = (): OpenTabs => {
  try {
    const v = JSON.parse(localStorage.getItem(OPEN_TABS) ?? "null");
    return Array.isArray(v?.tabs) ? v : { tabs: [], active: 0 };
  } catch {
    return { tabs: [], active: 0 };
  }
};

const noSubscribe = () => () => {};
const noState = () => null;

function App() {
  // The web app's link to the local agent. Drawing again when it connects or goes away is what turns on files, folders,
  // the mock server and the rest, since each screen reads `host.platform.engine` as it draws.
  useSyncExternalStore(agent ? agent.subscribe : noSubscribe, agent ? agent.state : noState);
  useEffect(() => {
    const link = agent;
    if (!link?.hasCode()) return;
    void link.refresh();
    const again = () => void link.refresh(); // back to the window: the agent may have been started or stopped meanwhile
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);

  const [roots, setRoots] = useCollectionRoots();
  const [listVersion, setListVersion] = useState(0);
  // The lists of requests are read again when a request is saved or deleted, and when the local agent connects or goes away
  // (a collection that is a folder on this computer can only be read while it is connected).
  const listKey = listVersion * 2 + (host.platform.engine ? 1 : 0);
  const [envState, setEnvState] = useEnvironments();
  const vars = envState.envs[envState.active]?.vars ?? "";
  const envName = envState.envs[envState.active]?.name ?? null;
  const [globals, setGlobals] = useGlobals();
  const [history, setHistory] = useHistory();
  // The console: every send this session, as it really went out, and what scripts printed (in memory only).
  const [consoleLines, setConsoleLines] = useState<ConsoleLine[]>([]);
  const log = (lines: ConsoleLine[]) => setConsoleLines((l) => addLines(l, lines));
  // Bumped when a folder's settings (its variables or auth) are saved, so editors read them again.
  const [folderVersion, setFolderVersion] = useState(0);

  // The open requests. Each has its own editor, kept (hidden) while another is shown.
  const [tabs, setTabs] = useState(() => T.single(blankTab(null)));
  const shown = tabs.tabs.find((t) => t.id === tabs.active) ?? tabs.tabs[0];
  const [openMsg, setOpenMsg] = useState("");
  const [info, setInfo] = useState(""); // a note to read, not a problem (the list of shortcuts)
  // A tab with unsaved edits asks before it closes, in-page: window.confirm is a silent "yes" in Tauri's webview.
  const [closeAsk, setCloseAsk] = useState<number | null>(null);
  const asking = tabs.tabs.find((t) => t.id === closeAsk && t.dirty);

  // The collection whose runner or mock server panel is open (one at a time); the editors are hidden while either shows.
  const [runnerRoot, setRunnerRoot] = useState<string | null>(null);
  const [mockRoot, setMockRoot] = useState<string | null>(null);
  // The git panel of a collection: shown in place of the editors, like the two above.
  const [gitRoot, setGitRoot] = useState<string | null>(null);
  // Opening a request puts that panel behind the requests rather than closing it (view.ts).
  const [panelBehind, setPanelBehind] = useState(false);
  // Which list the side column shows, and the page open instead of the working area (Live, Teams, Settings), if one is.
  const [side, setSide] = useState<Side>("collections");
  const [page, setPage] = useState<Page | null>(null);
  // In a narrow window the side column is folded away until its rail item is pressed (App.css; a wide one always shows it).
  const [sideOpen, setSideOpen] = useState(false);
  // Once opened, the WebSocket/SSE panel stays mounted, so a connection survives going elsewhere.
  const [liveOpened, setLiveOpened] = useState(false);
  // Teams is kept the same way (a one-time link, half-typed names, the chosen team), until the session ends.
  const [teamsOpened, setTeamsOpened] = useState(false);
  // Counts the times a page found the session over, so that Account shows the sign-in form.
  const [expired, setExpired] = useState(0);
  const closeViews = () => (setRunnerRoot(null), setMockRoot(null), setGitRoot(null), setPanelBehind(false), setPage(null));
  /** Brings the requests to the front: no page over them, and an open panel behind them. */
  const showRequests = () => (setPage(null), setPanelBehind(true));
  const view = shownView(page, runnerRoot !== null || mockRoot !== null || gitRoot !== null, panelBehind);
  const openPage = (p: Page) => {
    if (p === "live") setLiveOpened(true);
    if (p === "teams") setTeamsOpened(true);
    setPage(p);
  };
  // Signed out, or someone else signed in: what Teams showed must not be kept.
  const leaveTeams = () => (setTeamsOpened(false), setPage((p) => (p === "teams" ? null : p)));

  const saveRoot = shown.root ?? roots[0] ?? null;

  // The run bar follows a run while it goes on, wherever you are; otherwise it is for the collection you are working in.
  const { run, start: startRun, stop: stopRun, clear: clearRun } = useRun(commitScopes, log);
  const barRoot = run?.running ? run.root : saveRoot;

  async function runAll(root: string) {
    try {
      startRun(root, await host.listRequests(root), vars, globals, DEFAULT_RUN);
    } catch (err) {
      showRequests(); // the message is shown with the requests
      setOpenMsg(`Could not read "${folderName(root)}": ${err}`);
    }
  }

  const showRunner = (root: string) => (closeViews(), setRunnerRoot(root));
  const showMock = (root: string) => (closeViews(), setMockRoot(root));
  const showGit = (root: string) => (closeViews(), setGitRoot(root));
  /** An empty request in a new tab, in front of whatever was open. */
  const newRequest = (root: string | null, folder?: string) => (showRequests(), setSideOpen(false), setTabs((s) => T.open(s, blankTab(root, folder))));

  // The command bar (Ctrl K): requests of every collection, and what else can be done from the keyboard.
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [listed, setListed] = useState<Record<string, string[]>>({});
  // The app's shortcuts (keys.ts; Save and Send are the editor's). Re-subscribed every render so they see the current tabs.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = shortcutFor(e);
      if (!s || s.do === "save" || s.do === "send") return;
      e.preventDefault();
      if (s.do === "palette") setPaletteOpen((o) => !o);
      else if (s.do === "newTab") newRequest(shown.root ?? roots[0] ?? null);
      else if (s.do === "closeTab") closeTab(shown.id);
      else {
        const at = tabs.tabs.findIndex((t) => t.id === tabs.active);
        const to = s.do === "tab" ? s.n - 1 : (at + s.by + tabs.tabs.length) % tabs.tabs.length;
        const tab = tabs.tabs[to];
        if (tab) (showRequests(), setCloseAsk(null), setTabs((t) => T.select(t, tab.id)));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  useEffect(() => {
    if (!paletteOpen) return;
    roots.forEach((root) =>
      host.listRequests(root).then(
        (names) => setListed((l) => ({ ...l, [root]: names })),
        () => {},
      ),
    );
  }, [paletteOpen]);
  const commands: Command[] = !paletteOpen
    ? []
    : [
        ...roots.flatMap((root) => (listed[root] ?? []).map((n) => ({ id: `open:${root}:${n}`, label: n, hint: folderName(root), run: () => openRequest(root, n) }))),
        { id: "new", label: "New request", hint: `Alt+N${saveRoot ? ` · ${folderName(saveRoot)}` : ""}`, run: () => newRequest(saveRoot) },
        { id: "close", label: "Close this tab", hint: "Alt+W", run: () => closeTab(shown.id) },
        { id: "keys", label: "Keyboard shortcuts", run: () => (showRequests(), setInfo(`Keyboard shortcuts: ${SHORTCUTS.map(([k, what]) => `${k} ${what.toLowerCase()}`).join("; ")}.`)) },
        ...roots.flatMap((root) => [
          { id: `run:${root}`, label: `Run ${folderName(root)}`, hint: "all requests", run: () => runAll(root) },
          { id: `runner:${root}`, label: `Runner options for ${folderName(root)}`, run: () => showRunner(root) },
          ...(host.platform.engine && isFolderPath(root) ? [{ id: `mock:${root}`, label: `Mock server for ${folderName(root)}`, run: () => showMock(root) }] : []),
          ...(host.platform.engine && isFolderPath(root) ? [{ id: `git:${root}`, label: `Git for ${folderName(root)}`, run: () => showGit(root) }] : []),
        ]),
        ...envState.envs.map((env, i) => ({
          id: `env:${i}`,
          label: `Use environment ${env.name}`,
          hint: i === envState.active ? "in use" : undefined,
          run: () => setEnvState((s) => ({ ...s, active: i })),
        })),
        ...(envState.active >= 0 ? [{ id: "env:none", label: "Use no environment", run: () => setEnvState((s) => ({ ...s, active: -1 })) }] : []),
        // Past sends, last so the rest is seen first: type part of a URL or a status to find one, and open it again in a new tab.
        ...history.map((e) => ({
          id: `hist:${e.id}`,
          label: `${e.request.method} ${e.request.url}`,
          hint: `History · ${e.error ? "failed" : e.status} · ${new Date(e.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}${e.name ? ` · ${e.name}` : ""}`,
          run: () => openFromHistory(e),
        })),
      ];

  /** A saved request as a tab to open. */
  async function savedTab(root: string, n: string): Promise<T.NewTab<Start>> {
    const file = JSON.parse(await host.loadRequest(root, n));
    const draft = { ...EMPTY, ...file, settings: cleanSettings(file.settings), examples: cleanExamples(file.examples) }; // a hand-edited file can't break the editor
    return { root, saved: n, label: n, dirty: false, start: { draft, name: n } };
  }

  // Open what was open last time. Nothing is written until that is done, so a reload part-way loses nothing.
  const restored = useRef(false);
  const restoring = useRef(false);
  useEffect(() => {
    if (restoring.current) return;
    restoring.current = true;
    const last = lastTabs();
    void (async () => {
      const found: T.NewTab<Start>[] = [];
      for (const t of last.tabs.filter((t) => roots.includes(t.root))) await savedTab(t.root, t.saved).then((tab) => found.push(tab), () => {}); // one that is gone is skipped
      setTabs((s) => {
        let next = found.reduce((set, tab) => T.open(set, tab), s);
        const want = last.tabs[last.active];
        const at = want && next.tabs.find((t) => t.root === want.root && t.saved === want.saved);
        if (at) next = T.select(next, at.id);
        return next;
      });
      restored.current = true;
    })();
  }, []);
  useEffect(() => {
    if (!restored.current) return;
    const open = tabs.tabs.filter((t) => t.root !== null && t.saved !== null);
    const state: OpenTabs = { tabs: open.map((t) => ({ root: t.root!, saved: t.saved! })), active: open.findIndex((t) => t.id === tabs.active) };
    localStorage.setItem(OPEN_TABS, JSON.stringify(state));
  }, [tabs]);

  /** Renames a folder and reopens its tabs under the new names. */
  async function renameInTree(root: string, names: string[], from: string, to: string): Promise<string | null> {
    const inside = tabs.tabs.filter((t) => t.root === root && t.saved?.startsWith(from + "/"));
    if (inside.some((t) => t.dirty)) return "Save or close the unsaved requests in this folder first.";
    try {
      const moved = await renameFolder(host, root, names, from, to);
      const again = await Promise.all(inside.map((t) => savedTab(root, moved.get(t.saved!)!)));
      setTabs((s) => again.reduce((set, tab) => T.open(set, tab), inside.reduce((set, t) => T.close(set, t.id, () => blankTab(root)), s)));
      return null;
    } catch (err) {
      return String(err);
    } finally {
      setListVersion((v) => v + 1);
    }
  }

  async function openRequest(root: string, n: string) {
    showRequests();
    setSideOpen(false); // a narrow window: the side column would be over what was opened
    const have = tabs.tabs.find((t) => t.root === root && t.saved === n);
    if (have) return setTabs(T.select(tabs, have.id));
    try {
      const tab = await savedTab(root, n);
      setTabs((s) => T.open(s, tab));
      setOpenMsg("");
    } catch (err) {
      setOpenMsg(`Could not open "${n}": ${err}`);
    }
  }

  /** A request from the history, in a new tab: not tied to a file, so saving it makes a new request (or asks for a new name). */
  function openFromHistory(e: HistoryEntry) {
    showRequests();
    setSideOpen(false);
    const r = e.request;
    const draft = { ...EMPTY, method: r.method, url: r.url, headers: r.headers, bodyType: r.bodyType, body: r.body, auth: r.auth as Draft["auth"], settings: cleanSettings(r.settings), ...(r.pathVars ? { pathVars: r.pathVars } : {}) };
    const root = e.root !== null && roots.includes(e.root) ? e.root : (roots[0] ?? null);
    setTabs((s) => T.open(s, { root, saved: null, label: e.name ?? NEW_NAME, dirty: false, start: { draft, name: e.name ?? NEW_NAME } }));
    setOpenMsg(e.bodyLeftOut ? "This request's body was too long to keep in the history, so it opens without one." : "");
  }

  function closeTab(id: number) {
    const t = tabs.tabs.find((x) => x.id === id);
    if (t?.dirty) {
      showRequests(); // the question is asked with the requests
      setTabs(T.select(tabs, id));
      return setCloseAsk(id);
    }
    setCloseAsk(null);
    setTabs(T.close(tabs, id, () => blankTab(t?.root ?? null)));
  }

  /**
   * Variables changed by scripts, saved where they belong: the active environment (with none selected, one is created for
   * them), the globals, and a folder's or the collection's (in its folder.json).
   */
  function commitScopes(root: string | null, changes: ScopeChanges) {
    const env = changes.env;
    if (env !== undefined) {
      setEnvState((s) =>
        s.active >= 0
          ? { ...s, envs: s.envs.map((e, i) => (i === s.active ? { ...e, vars: env } : e)) }
          : env.trim()
            ? { envs: [...s.envs, { name: "Script variables", vars: env }], active: s.envs.length }
            : s,
      );
    }
    if (changes.globals !== undefined) setGlobals(changes.globals);
    if (root !== null && changes.folders.length) {
      void (async () => {
        try {
          for (const f of changes.folders) {
            const now = await host.loadFolder(root, f.folder);
            await host.saveFolder({ root, folder: f.folder, content: updateFolder(now, f.folder, { variables: f.text }) });
          }
        } catch (err) {
          setOpenMsg(`Could not save the collection variables a script set: ${err}`);
        }
        setFolderVersion((v) => v + 1);
      })();
    }
  }

  return (
    <div className="app">
      <Rail
        side={side}
        page={page}
        onSide={(s) => {
          setSideOpen((open) => (page === null && side === s ? !open : true));
          setSide(s);
          setPage(null);
        }}
        onPage={openPage}
      />
      {/* Both lists stay mounted, so what is folded or searched in one is still so after looking at the other. */}
      <aside className={sideOpen && page === null ? "open" : undefined}>
        <div hidden={side !== "collections"}>
          <Collections
            roots={roots}
            setRoots={setRoots}
            version={listKey}
            current={{ root: shown.root, saved: shown.saved }}
            onOpen={openRequest}
            onNew={newRequest}
            onRename={renameInTree}
            onRun={showRunner}
            onMock={showMock}
            onGit={showGit}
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
        </div>
        <div hidden={side !== "history"}>
          <HistoryPanel entries={history} onOpen={openFromHistory} onClear={() => setHistory([])} />
        </div>
      </aside>
      {paletteOpen && <CommandBar commands={commands} onClose={() => setPaletteOpen(false)} />}
      <div className="work">
        {/* Outside every page, so the link's form shows whatever is open. */}
        {host.platform.web && (
          <div className="link-panel">
            <LinkPanel />
          </div>
        )}
        <header className="topbar">
          <button type="button" className="search" title="Ctrl+K" onClick={() => setPaletteOpen(true)}>
            Search or run a command <kbd>Ctrl+K</kbd>
          </button>
          <EnvironmentBar
            state={envState}
            setState={setEnvState}
            globals={globals}
            setGlobals={setGlobals}
            scope={saveRoot === null ? null : { root: saveRoot, name: shown.saved ?? "" }}
            folderVersion={folderVersion}
            onFolderSaved={() => setFolderVersion((v) => v + 1)}
          />
          <AccountPanel expired={expired} onManage={() => openPage("teams")} onLeave={leaveTeams} />
        </header>
        {/* The runner, mock server and git panels belong to a collection: a page or an opened request only hides them. */}
        {runnerRoot !== null && (
          <main hidden={view !== "panel"}>
            <RunnerPanel
              key={runnerRoot}
              visible={view === "panel"}
              root={runnerRoot}
              label={folderName(runnerRoot)}
              envName={envName}
              run={run}
              onStart={(names, options) => startRun(runnerRoot, names, vars, globals, options)}
              onStop={stopRun}
              onNew={clearRun}
              onClose={() => setRunnerRoot(null)}
            />
          </main>
        )}
        {mockRoot !== null && (
          <main hidden={view !== "panel"}>
            <MockPanel key={mockRoot} visible={view === "panel"} root={mockRoot} label={folderName(mockRoot)} onClose={() => setMockRoot(null)} />
          </main>
        )}
        {gitRoot !== null && (
          <main hidden={view !== "panel"}>
            <GitPanel key={gitRoot} visible={view === "panel"} root={gitRoot} label={folderName(gitRoot)} onClose={() => setGitRoot(null)} />
          </main>
        )}
        {teamsOpened && (
          <main hidden={page !== "teams"}>
            <TeamsPanel visible={page === "teams"} onClose={() => setPage(null)} onSignedOut={() => (leaveTeams(), setExpired((n) => n + 1))} />
          </main>
        )}
        {liveOpened && (
          <main hidden={page !== "live"}>
            <RealtimePanel vars={vars} onClose={() => setPage(null)} />
          </main>
        )}
        {/* Always mounted: the desktop's local agent comes back on from here when the app starts. */}
        <main hidden={page !== "settings"}>
          <SettingsPanel onClose={() => setPage(null)}>
            <NetworkPanel />
            {agent && <AgentPanel agent={agent} />}
            {!host.platform.web && <DesktopAgentPanel />}
          </SettingsPanel>
        </main>
        {/* The editors stay mounted (just hidden) while another panel is open, so nothing in them is lost. */}
        <main hidden={view !== "requests"}>
          <TabStrip
            tabs={tabs.tabs}
            active={tabs.active}
            onSelect={(id) => (setCloseAsk(null), setTabs((s) => T.select(s, id)))}
            onClose={closeTab}
            onNew={() => newRequest(shown.root ?? roots[0] ?? null)}
          />
          {openMsg && <p className="error">{openMsg}</p>}
          {info && (
            <p className="hint" role="status">
              {info}{" "}
              <button type="button" onClick={() => setInfo("")}>
                OK
              </button>
            </p>
          )}
          {asking && (
            <p className="warn" role="alert">
              Unsaved changes to "{asking.label}".{" "}
              <button
                type="button"
                onClick={() => {
                  setCloseAsk(null);
                  setTabs((s) => T.close(s, asking.id, () => blankTab(asking.root)));
                }}
              >
                Discard
              </button>{" "}
              <button type="button" onClick={() => setCloseAsk(null)}>
                Keep editing
              </button>
            </p>
          )}
          {tabs.tabs.map((t) => (
            <Editor
              key={t.id}
              tab={t}
              active={t.id === tabs.active}
              visible={view === "requests"}
              roots={roots}
              vars={vars}
              globals={globals}
              folderVersion={folderVersion}
              envName={envName}
              commitScopes={commitScopes}
              onSent={(entry) => setHistory((h) => addEntry(h, entry))}
              onLog={log}
              onMeta={(p) => setTabs((s) => T.patch(s, t.id, p))}
              onSaved={() => setListVersion((v) => v + 1)}
            />
          ))}
        </main>
      </div>
      <footer className="foot">
        <ConsolePanel lines={consoleLines} onClear={() => setConsoleLines([])} />
        {barRoot !== null && roots.includes(barRoot) && (
          <RunBar
            root={barRoot}
            label={folderName(barRoot)}
            version={listKey}
            run={run}
            onRun={() => runAll(barRoot)}
            onStop={stopRun}
            onPanel={() => showRunner(barRoot)}
          />
        )}
      </footer>
    </div>
  );
}

export default App;
