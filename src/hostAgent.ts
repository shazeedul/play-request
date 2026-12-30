import type { Agent } from "./agent";
import { engineCalls } from "./engine.ts";
import type { Host } from "./host";

/** A collection that is a folder on the computer (the agent's), as opposed to one kept in the browser (a plain name). */
export const isFolderPath = (root: string) => /^([A-Za-z]:[\\/]|\/|\\\\)/.test(root);

const NEEDS_AGENT = "This collection is a folder on your computer. Connect the local agent to open it.";

/**
 * The web host, with the real engine behind it whenever the local agent is connected: requests (any server, files, the
 * certificate switch, shown redirects), folders on disk, the mock server, the OAuth redirect listener and the native file
 * and folder dialogs are then the desktop app's own code. Without the agent each call is what the browser can do alone.
 */
export function withAgent(base: Host, agent: Agent): Host {
  const engine = engineCalls((command, args) => agent.call(command, args));
  /** The engine when the agent is connected, else what the browser alone does. */
  const pick = <A extends unknown[], R>(real: (...a: A) => R, fallback: (...a: A) => R) => (...a: A): R => (agent.ready() ? real(...a) : fallback(...a));
  /** A folder on disk goes to the agent; a collection kept in the browser stays there. */
  const byRoot = <A extends [string, ...unknown[]], R>(real: (...a: A) => Promise<R>, fallback: (...a: A) => Promise<R>) => (...a: A): Promise<R> =>
    isFolderPath(a[0]) ? (agent.ready() ? real(...a) : Promise.reject(NEEDS_AGENT)) : fallback(...a);

  return {
    ...base,
    // read when asked: it changes as the agent connects and goes away
    platform: { web: true, get engine() { return agent.ready(); } },
    send: pick(engine.send, base.send),
    listRequests: byRoot(engine.listRequests, base.listRequests),
    loadRequest: byRoot(engine.loadRequest, base.loadRequest),
    saveRequest: (a) => (isFolderPath(a.root) ? (agent.ready() ? engine.saveRequest(a) : Promise.reject(NEEDS_AGENT)) : base.saveRequest(a)),
    deleteRequest: byRoot(engine.deleteRequest, base.deleteRequest),
    loadFolder: byRoot(engine.loadFolder, base.loadFolder),
    saveFolder: (a) => (isFolderPath(a.root) ? (agent.ready() ? engine.saveFolder(a) : Promise.reject(NEEDS_AGENT)) : base.saveFolder(a)),
    pickFolder: pick((title) => agent.call<string | null>("pick_folder", { title }), base.pickFolder),
    pickFile: pick((title) => agent.call<string | null>("pick_file", { title }), base.pickFile),
    openDiskFolder: base.openDiskFolder,
    // never the agent's keychain: the session token belongs to this browser
    sessionToken: base.sessionToken,
    saveSessionToken: base.saveSessionToken,
    oauthRedirect: () => (agent.ready() ? null : (base.oauthRedirect?.() ?? null)),
    oauthListen: pick(engine.oauthListen, base.oauthListen),
    oauthWait: pick(engine.oauthWait, base.oauthWait),
    oauthCancel: pick(engine.oauthCancel, base.oauthCancel),
    secretKey: pick(engine.secretKey, base.secretKey),
    gitStatus: pick(engine.gitStatus, base.gitStatus),
    gitCommit: pick(engine.gitCommit, base.gitCommit),
    mockStart: pick(engine.mockStart, base.mockStart),
    mockStop: pick(engine.mockStop, base.mockStop),
    mockLog: pick(engine.mockLog, base.mockLog),
  };
}
