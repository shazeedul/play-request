import { deleteRequest, listRequests, loadFolder, loadRequest, saveFolder, saveRequest, type FileStore } from "./collectionStore.ts";
import { indexedDbStore } from "./idbStore.ts";
import { dirStore } from "./dirStore.ts";
import { allowFolder, canOpenFolders, folderHandle, isDirRoot, pickDiskFolder } from "./browserFolders.ts";
import { waitForCallback, type Listen } from "./oauthCallback.ts";
import { createAgent } from "./agent.ts";
import { withAgent } from "./hostAgent.ts";
import { filesIn, prepareRequest } from "./request.ts";
import { cleanSettings, DEFAULT_SETTINGS } from "./settings.ts";
import { statusText } from "./statusText.ts";
import type { Host } from "./host";
import { download } from "./download.ts";
import { decodeBody } from "./body.ts";

const REDIRECT_HIDDEN = "The server answered with a redirect, and a browser doesn't show a web page what a redirect says. Turn on Follow redirects in the request's Settings tab, or use the desktop app or the local agent.";

type Deps = {
  store: FileStore;
  /** Where this browser keeps the session token (localStorage in a browser). */
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  fetch: typeof fetch;
  /** Asks for a line of text; null if cancelled. */
  prompt: (message: string) => string | null;
  openLink: (url: string) => void;
  /** `https:` or `http:`: an https page can't call an http address. */
  pageProtocol: () => string;
  /** A clock in milliseconds (performance.now in a browser). */
  now?: () => number;
  /** Hands a file to the browser's download. */
  download: (name: string, data: string | Uint8Array) => void;
  /** Real folders and the OAuth callback page, where the browser has them. */
  disk?: Pick<Host, "openDiskFolder" | "allowFolder">;
  callback?: { url: () => string; listen: Listen };
};

const needsDesktop = (what: string) => `${what} needs the desktop app or the local agent: a browser tab can't do it.`;

/** What a cancelled send rejects with (the same text the desktop app gives). */
export const CANCELLED = "Request cancelled.";

/** Why a browser fetch failed, in words. A browser reports CORS refusals and unreachable servers the same way, so the text covers both. */
export function describeFailure(e: unknown, url: string, pageProtocol: string, timeoutSecs = DEFAULT_SETTINGS.timeoutSecs): string {
  if (e instanceof Error && e.name === "AbortError") return CANCELLED;
  if (e instanceof Error && e.name === "TimeoutError") return `The request took longer than ${timeoutSecs} s and was stopped. Change the timeout in the request's Settings tab.`;
  if (!(e instanceof TypeError && /failed to fetch|networkerror|load failed|fetch failed/i.test(e.message))) return e instanceof Error ? e.message : String(e);
  let origin = url;
  try {
    origin = new URL(url).origin;
  } catch {
    // keep the text as typed
  }
  const mixed = pageProtocol === "https:" && url.startsWith("http:") ? "This page is https, and a browser won't call an http address from it. " : "";
  return `The browser couldn't complete this request to ${origin}. ${mixed}Either the server isn't reachable, or it doesn't allow requests from this web app (CORS), which a browser can't get around. Connect the local agent (Local agent, under Settings) and this request goes through, or use the desktop app.`;
}

/** The authorization code grant: the provider sends the browser back to a page of this app, which hands the address on. */
function signIn(callback: Deps["callback"]): Pick<Host, "oauthRedirect" | "oauthListen" | "oauthWait" | "oauthCancel"> {
  let stop = new AbortController();
  return {
    oauthRedirect: () => callback?.url() ?? null,
    oauthListen: async () => {
      if (!callback) throw `${needsDesktop("OAuth 2.0 sign-in with the authorization code grant")} Client credentials work here if the provider allows browser calls.`;
      stop = new AbortController();
      return 0;
    },
    oauthWait: async (_path, state, timeoutSecs) => {
      if (!callback) throw needsDesktop("OAuth 2.0 sign-in");
      return waitForCallback(callback.listen, state, timeoutSecs, stop.signal);
    },
    oauthCancel: async () => stop.abort(),
  };
}

/**
 * The web app's host: requests go out with the browser's fetch, so only servers that allow cross-origin calls answer.
 * Collections live in the browser's storage. Errors are plain text, like the desktop app's, so screens show them as is.
 */
export function createWebHost(deps: Deps): Host {
  const d = { ...deps, now: deps.now ?? (() => performance.now()) };
  // Rust commands reject with a string; do the same, so no screen has to care which host it runs on.
  const text = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    try {
      return await fn(...a);
    } catch (e) {
      throw e instanceof Error ? e.message : String(e);
    }
  };

  return {
    platform: { web: true, engine: false },

    send: text(async (req, signal) => {
      const begin = d.now();
      const p = prepareRequest(req);
      if (filesIn(req).length) throw needsDesktop("Sending a file");
      const settings = cleanSettings(req.settings);
      if (signal?.aborted) throw CANCELLED;
      // The request's own timeout and the caller's cancel, whichever comes first. A browser can't skip the certificate check.
      const stops = [...(settings.timeoutSecs > 0 ? [AbortSignal.timeout(settings.timeoutSecs * 1000)] : []), ...(signal ? [signal] : [])];
      const started = d.now();
      try {
        const res = await d.fetch(p.url, {
          method: p.method,
          headers: p.headers,
          body: p.body ?? undefined,
          redirect: settings.followRedirects ? "follow" : "manual",
          signal: stops.length ? AbortSignal.any(stops) : undefined,
        });
        // With "manual" a browser hides the redirect (status, headers and all) from the page.
        if (res.type === "opaqueredirect") throw REDIRECT_HIDDEN;
        const headersAt = d.now(); // fetch resolves when the headers are in, before the body is read
        const bytes = new Uint8Array(await res.arrayBuffer());
        const done = d.now();
        const tenth = (n: number) => Math.round(n * 10) / 10;
        const headers: [string, string][] = [];
        res.headers.forEach((v, k) => headers.push([k, v])); // only the headers the server lets a web page see
        return { status: res.status, statusText: statusText(res.status), headers, ...decodeBody(bytes), size: bytes.length, ms: Math.round(done - started), timing: { prepare: tenth(started - begin), wait: tenth(headersAt - started), download: tenth(done - headersAt) } };
      } catch (e) {
        throw e === REDIRECT_HIDDEN ? REDIRECT_HIDDEN : describeFailure(e, p.url, d.pageProtocol(), settings.timeoutSecs);
      }
    }),
    prepareRequest: text(async (req) => prepareRequest(req)),

    listRequests: text((root) => listRequests(d.store, root)),
    loadRequest: text((root, name) => loadRequest(d.store, root, name)),
    saveRequest: text(({ root, old, name, content }) => saveRequest(d.store, root, old, name, content)),
    deleteRequest: text((root, name) => deleteRequest(d.store, root, name)),
    loadFolder: text((root, folder) => loadFolder(d.store, root, folder)),
    saveFolder: text(({ root, folder, content }) => saveFolder(d.store, root, folder, content)),
    // Collections here have no folder to pick: ask for a name, which creates the collection or reopens one closed earlier.
    pickFolder: async (title) => d.prompt(title)?.replace(/[\\/]+/g, "-").trim() || null,
    pickFile: async () => null, // a browser never tells a page where a file is on the disk
    // A browser decides where a download goes (usually asking, or the Downloads folder); it doesn't tell the page.
    saveFile: async (name, data) => (d.download(name, data), "your browser's downloads"),

    ...d.disk,
    ...signIn(d.callback),
    openUrl: async (url) => d.openLink(url),

    // The web app is the one that connects to an agent; it doesn't run one.
    agentStatus: async () => ({ running: false, port: 0, code: "" }),
    agentStart: text(async () => {
      throw needsDesktop("Letting a web app use this app's engine");
    }),
    agentStop: async () => {},

    sessionToken: text(async () => d.storage.getItem("session")),
    saveSessionToken: text(async (token) => (token === null ? d.storage.removeItem("session") : d.storage.setItem("session", token))),

    secretKey: text(async () => {
      throw needsDesktop("The OS keychain");
    }),
    gitStatus: text(async () => {
      throw needsDesktop("Git");
    }),
    gitCommit: text(async () => {
      throw needsDesktop("Git");
    }),
    mockStart: text(async () => {
      throw needsDesktop("The mock server");
    }),
    mockStop: async () => {},
    mockLog: async () => ({ entries: [], next: 0, running: false, port: 0 }),
  };
}

/** A folder on disk (`dir:/…`) is read and written as files; any other collection stays in the browser's storage. */
function routed(browser: FileStore, disk: FileStore): FileStore {
  const of = (root: string) => (isDirRoot(root) ? disk : browser);
  return {
    names: (root) => of(root).names(root),
    get: (root, name) => of(root).get(root, name),
    put: (root, name, text) => of(root).put(root, name, text),
    remove: (root, name) => of(root).remove(root, name),
  };
}

// Browser objects are only touched when a call is made, so importing this file anywhere (a test) does nothing.
const browserStorage: Deps["storage"] = { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v), removeItem: (k) => localStorage.removeItem(k) };

/** The link to the local agent: the same engine as the desktop app, running on this computer. */
export const agent = createAgent({
  fetch: (input, init) => fetch(input, init),
  storage: browserStorage,
});

/** What the browser can do alone, and the real engine for everything once the agent is connected (src/hostAgent.ts). */
export const host = withAgent(
  createWebHost({
    store: routed(indexedDbStore(), dirStore(folderHandle)),
    storage: browserStorage,
    disk: canOpenFolders() ? { openDiskFolder: pickDiskFolder, allowFolder } : undefined,
    callback: {
      url: () => new URL("oauth-callback.html", location.href.split(/[?#]/)[0]).href,
      listen: (on) => {
        const channel = new BroadcastChannel("play-request-oauth");
        channel.onmessage = (e) => on(String(e.data));
        return () => channel.close();
      },
    },
    fetch: (input, init) => fetch(input, init),
    prompt: (message) => window.prompt(message),
    openLink: (url) => void window.open(url, "_blank", "noopener"),
    pageProtocol: () => location.protocol,
    download,
  }),
  agent,
);
