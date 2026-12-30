import type { Host } from "./host";
import { withNetwork } from "./network.ts";
import type { Res } from "./Response";

/** Calls one command of the Rust engine by name, with the arguments the Rust function takes. Rejects with text. */
export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

/** What a cancelled send rejects with (the same text Rust gives). */
export const CANCELLED = "Request cancelled.";

/** The parts of the host that are Rust commands. */
export type EngineCalls = Pick<
  Host,
  | "send" | "prepareRequest" | "listRequests" | "loadRequest" | "saveRequest" | "deleteRequest" | "loadFolder" | "saveFolder"
  | "oauthListen" | "oauthWait" | "oauthCancel" | "gitStatus" | "gitCommit" | "secretKey" | "sessionToken" | "saveSessionToken" | "mockStart" | "mockStop" | "mockLog"
>;

/**
 * The Rust engine as host calls. The desktop app reaches it through Tauri's `invoke`, the web app through the local agent;
 * the commands, their argument names and their answers are the same, so this is written once. Argument names are the Rust
 * parameter names in camelCase (src/host.test.ts holds them to src-tauri/src).
 */
export function engineCalls(invoke: Invoke): EngineCalls {
  return {
    send: (payload, signal) => {
      const req = withNetwork(payload);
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
    loadFolder: (root, folder) => invoke("load_folder", { root, folder }),
    saveFolder: ({ root, folder, content }) => invoke("save_folder", { root, folder, content }),
    oauthListen: (port) => invoke("oauth_listen", { port }),
    oauthWait: (path, state, timeoutSecs) => invoke("oauth_wait", { path, state, timeoutSecs }),
    oauthCancel: () => invoke("oauth_cancel"),
    secretKey: () => invoke("secret_key"),
    sessionToken: () => invoke("session_token"),
    saveSessionToken: (token) => invoke("save_session_token", { token }),
    gitStatus: (root) => invoke("git_status", { root }),
    gitCommit: (root, message) => invoke("git_commit", { root, message }),
    mockStart: ({ routes, port, cors, delayMs }) => invoke("mock_start", { routes, port, cors, delayMs }),
    mockStop: () => invoke("mock_stop"),
    mockLog: (since) => invoke("mock_log", { since }),
  };
}
