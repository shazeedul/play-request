import { useState } from "react";
import { host } from "./host";
import { EnvironmentBar, useEnvironments } from "./Environments";
import { Collections, folderName, useCollectionRoots } from "./Collections";
import { ImportButton } from "./Import";
import { RunnerPanel } from "./RunnerPanel";
import { MockPanel } from "./MockPanel";
import { cleanExamples } from "./examples";
import { Editor, EMPTY, NEW_NAME, type Start } from "./Editor";
import { TabStrip } from "./TabStrip";
import * as T from "./openTabs";
import "./App.css";

const blankTab = (root: string | null): T.NewTab<Start> => ({ root, saved: null, label: NEW_NAME, dirty: false, start: { draft: EMPTY, name: NEW_NAME } });

function App() {
  const [roots, setRoots] = useCollectionRoots();
  const [listVersion, setListVersion] = useState(0);
  const [envState, setEnvState] = useEnvironments();
  const vars = envState.envs[envState.active]?.vars ?? "";
  const envName = envState.envs[envState.active]?.name ?? null;

  // The open requests. Each has its own editor, kept (hidden) while another is shown.
  const [tabs, setTabs] = useState(() => T.single(blankTab(null)));
  const shown = tabs.tabs.find((t) => t.id === tabs.active) ?? tabs.tabs[0];
  const [openMsg, setOpenMsg] = useState("");
  // A tab with unsaved edits asks before it closes, in-page: window.confirm is a silent "yes" in Tauri's webview.
  const [closeAsk, setCloseAsk] = useState<number | null>(null);
  const asking = tabs.tabs.find((t) => t.id === closeAsk && t.dirty);

  // The collection whose runner or mock server panel is open (one at a time); the editors are hidden while either is.
  const [runnerRoot, setRunnerRoot] = useState<string | null>(null);
  const [mockRoot, setMockRoot] = useState<string | null>(null);

  const saveRoot = shown.root ?? roots[0] ?? null;

  async function openRequest(root: string, n: string) {
    const have = tabs.tabs.find((t) => t.root === root && t.saved === n);
    if (have) return setTabs(T.select(tabs, have.id));
    try {
      const file = JSON.parse(await host.loadRequest(root, n));
      const draft = { ...EMPTY, ...file, examples: cleanExamples(file.examples) }; // a hand-edited file can't break the editor
      setTabs((s) => T.open(s, { root, saved: n, label: n, dirty: false, start: { draft, name: n } }));
      setOpenMsg("");
    } catch (err) {
      setOpenMsg(`Could not open "${n}": ${err}`);
    }
  }

  function closeTab(id: number) {
    const t = tabs.tabs.find((x) => x.id === id);
    if (t?.dirty) {
      setTabs(T.select(tabs, id));
      return setCloseAsk(id);
    }
    setCloseAsk(null);
    setTabs(T.close(tabs, id, () => blankTab(t?.root ?? null)));
  }

  // Variables set by scripts are saved in the active environment; with none selected, one is created for them.
  function commitVars(newVars: string) {
    setEnvState((s) =>
      s.active >= 0
        ? { ...s, envs: s.envs.map((env, i) => (i === s.active ? { ...env, vars: newVars } : env)) }
        : { envs: [...s.envs, { name: "Script variables", vars: newVars }], active: s.envs.length },
    );
  }

  return (
    <div className="app">
      <Collections
        roots={roots}
        setRoots={setRoots}
        version={listVersion}
        current={{ root: shown.root, saved: shown.saved }}
        onOpen={openRequest}
        onNew={(root) => setTabs((s) => T.open(s, blankTab(root)))}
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
            envName={envName}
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
      {/* The editors stay mounted (just hidden) while the runner or the mock panel is open, so nothing in them is lost. */}
      <main hidden={runnerRoot !== null || mockRoot !== null}>
        <EnvironmentBar state={envState} setState={setEnvState} />
        <TabStrip
          tabs={tabs.tabs}
          active={tabs.active}
          onSelect={(id) => (setCloseAsk(null), setTabs((s) => T.select(s, id)))}
          onClose={closeTab}
          onNew={() => setTabs((s) => T.open(s, blankTab(shown.root ?? roots[0] ?? null)))}
        />
        {openMsg && <p className="error">{openMsg}</p>}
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
            roots={roots}
            vars={vars}
            envName={envName}
            commitVars={commitVars}
            onMeta={(p) => setTabs((s) => T.patch(s, t.id, p))}
            onSaved={() => setListVersion((v) => v + 1)}
          />
        ))}
      </main>
    </div>
  );
}

export default App;
