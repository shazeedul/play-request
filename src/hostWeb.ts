import { deleteRequest, listRequests, loadRequest, saveRequest, type FileStore } from "./collectionStore.ts";
import { indexedDbStore } from "./idbStore.ts";
import { prepareRequest } from "./request.ts";
import { statusText } from "./statusText.ts";
import type { Host } from "./host";

const TIMEOUT_MS = 30_000;

type Deps = {
  store: FileStore;
  fetch: typeof fetch;
  /** Asks for a line of text; null if cancelled. */
  prompt: (message: string) => string | null;
  openLink: (url: string) => void;
  /** `https:` or `http:`: an https page can't call an http address. */
  pageProtocol: () => string;
};

const needsDesktop = (what: string) => `${what} needs the desktop app: a browser tab can't do it.`;

/** Why a browser fetch failed, in words. A browser reports CORS refusals and unreachable servers the same way, so the text covers both. */
export function describeFailure(e: unknown, url: string, pageProtocol: string): string {
  if (e instanceof Error && e.name === "TimeoutError") return `The request took longer than ${TIMEOUT_MS / 1000} seconds.`;
  if (!(e instanceof TypeError && /failed to fetch|networkerror|load failed|fetch failed/i.test(e.message))) return e instanceof Error ? e.message : String(e);
  let origin = url;
  try {
    origin = new URL(url).origin;
  } catch {
    // keep the text as typed
  }
  const mixed = pageProtocol === "https:" && url.startsWith("http:") ? "This page is https, and a browser won't call an http address from it. " : "";
  return `The browser couldn't complete this request to ${origin}. ${mixed}Either the server isn't reachable, or it doesn't allow requests from this web app (CORS), which a browser can't get around. The desktop app has no such limit.`;
}

/**
 * The web app's host: requests go out with the browser's fetch, so only servers that allow cross-origin calls answer.
 * Collections live in the browser's storage. Errors are plain text, like the desktop app's, so screens show them as is.
 */
export function createWebHost(d: Deps): Host {
  // Rust commands reject with a string; do the same, so no screen has to care which host it runs on.
  const text = <A extends unknown[], R>(fn: (...a: A) => Promise<R>) => async (...a: A): Promise<R> => {
    try {
      return await fn(...a);
    } catch (e) {
      throw e instanceof Error ? e.message : String(e);
    }
  };

  return {
    platform: { web: true },

    send: text(async (req) => {
      const p = prepareRequest(req);
      const started = Date.now();
      try {
        const res = await d.fetch(p.url, { method: p.method, headers: p.headers, body: p.body ?? undefined, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
        const bytes = new Uint8Array(await res.arrayBuffer());
        const headers: [string, string][] = [];
        res.headers.forEach((v, k) => headers.push([k, v])); // only the headers the server lets a web page see
        return { status: res.status, statusText: statusText(res.status), headers, body: new TextDecoder().decode(bytes), size: bytes.length, ms: Date.now() - started };
      } catch (e) {
        throw describeFailure(e, p.url, d.pageProtocol());
      }
    }),
    prepareRequest: text(async (req) => prepareRequest(req)),

    listRequests: text((root) => listRequests(d.store, root)),
    loadRequest: text((root, name) => loadRequest(d.store, root, name)),
    saveRequest: text(({ root, old, name, content }) => saveRequest(d.store, root, old, name, content)),
    deleteRequest: text((root, name) => deleteRequest(d.store, root, name)),
    // Collections here have no folder to pick: ask for a name, which creates the collection or reopens one closed earlier.
    pickFolder: async (title) => d.prompt(title)?.replace(/[\\/]+/g, "-").trim() || null,

    oauthListen: text(async () => {
      throw `${needsDesktop("OAuth 2.0 sign-in with the authorization code grant")} Client credentials work here if the provider allows browser calls.`;
    }),
    oauthWait: text(async () => {
      throw needsDesktop("OAuth 2.0 sign-in");
    }),
    oauthCancel: async () => {},
    openUrl: async (url) => d.openLink(url),

    mockStart: text(async () => {
      throw needsDesktop("The mock server");
    }),
    mockStop: async () => {},
    mockLog: async () => ({ entries: [], next: 0, running: false, port: 0 }),
  };
}

// Browser objects are only touched when a call is made, so importing this file anywhere (a test) does nothing.
export const host = createWebHost({
  store: indexedDbStore(),
  fetch: (input, init) => fetch(input, init),
  prompt: (message) => window.prompt(message),
  openLink: (url) => void window.open(url, "_blank", "noopener"),
  pageProtocol: () => location.protocol,
});
