import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { Host } from "./host";
import type { Res } from "./Response";

/** What a cancelled send rejects with (the same text Rust gives). */
const CANCELLED = "Request cancelled.";

type Deps = {
  invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
  pickFolder: (title: string) => Promise<string | null>;
  pickFile: (title: string) => Promise<string | null>;
  openUrl: (url: string) => Promise<void>;
};

/**
 * The desktop app's host: each call is one Rust command in src-tauri/src (argument names are the Rust parameter names
 * in camelCase). The Tauri pieces are passed in so a test can check every call against the Rust signatures.
 */
export function createTauriHost({ invoke, pickFolder, pickFile, openUrl }: Deps): Host {
  return {
    platform: { web: false },
    send: (req, signal) => {
      if (!signal) return invoke("send", { req });
      if (signal.aborted) return Promise.reject(CANCELLED);
      // Rust names the send by this id so it can be stopped; aborting the signal tells it to.
      const id = crypto.randomUUID();
      const cancel = () => void invoke("cancel_send", { id }).catch(() => {});
      signal.addEventListener("abort", cancel, { once: true });
      return invoke<Res>("send", { req: { ...req, id } }).finally(() => signal.removeEventListener("abort", cancel));
    },
    prepareRequest: (req) => invoke("prepare_request", { req }),
    listRequests: (root) => invoke("list_requests", { root }),
    loadRequest: (root, name) => invoke("load_request", { root, name }),
    saveRequest: ({ root, old, name, content }) => invoke("save_request", { root, old, name, content }),
    deleteRequest: (root, name) => invoke("delete_request", { root, name }),
    pickFolder,
    pickFile,
    oauthListen: (port) => invoke("oauth_listen", { port }),
    oauthWait: (path, state, timeoutSecs) => invoke("oauth_wait", { path, state, timeoutSecs }),
    oauthCancel: () => invoke("oauth_cancel"),
    openUrl,
    mockStart: ({ routes, port, cors, delayMs }) => invoke("mock_start", { routes, port, cors, delayMs }),
    mockStop: () => invoke("mock_stop"),
    mockLog: (since) => invoke("mock_log", { since }),
  };
}

export const host = createTauriHost({
  invoke: tauriInvoke,
  pickFolder: async (title) => {
    const dir = await open({ directory: true, title });
    return typeof dir === "string" ? dir : null;
  },
  pickFile: async (title) => {
    const file = await open({ directory: false, multiple: false, title });
    return typeof file === "string" ? file : null;
  },
  openUrl,
});
