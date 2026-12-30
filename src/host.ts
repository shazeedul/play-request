import type { MockRoute } from "./mock";
import type { Payload, Prepared } from "./request";
import type { Res } from "./Response";

// Everything the UI needs from the platform it runs on: sending requests, the collection files, OAuth's browser
// round trip, the mock server. The desktop app implements it with Tauri commands (hostTauri.ts, which Rust backs); a
// web build can implement the same calls with fetch and the browser's storage. UI code imports `host` from here and
// never talks to Tauri directly.

/** Whether this app is serving a web app, and what the web app pairs with. */
export type AgentLink = { running: boolean; port: number; code: string };

export type MockLogEntry = { id: number; time: number; method: string; path: string; status: number; matched: string | null; ms: number };
export type MockLogPage = { entries: MockLogEntry[]; next: number; running: boolean; port: number };

export type Host = {
  /**
   * What differs between platforms for the screens. `web`: running in a browser. `engine`: the real Rust engine is behind
   * the calls, so there are no CORS limits and files, the certificate switch, shown redirects, folders on disk, the mock
   * server and OAuth sign-in all work. Always true on the desktop; on the web only while the local agent is connected,
   * so read it when drawing (it changes), not once.
   */
  platform: { web: boolean; engine: boolean };

  /**
   * Sends a request: variables, auth and defaults applied, and `req.settings` (timeout, redirects, certificate check) obeyed.
   * The desktop app reaches any server; the web app only those that allow CORS. Aborting `signal` cancels the send; it
   * then rejects with "Request cancelled.".
   */
  send(req: Payload, signal?: AbortSignal): Promise<Res>;
  /** What `send` would transmit, as plain data (for code snippets). */
  prepareRequest(req: Payload): Promise<Prepared>;

  /** Request names in a collection folder: a folder's own files first, then its sub-folders. */
  listRequests(root: string): Promise<string[]>;
  /** A request file's text. */
  loadRequest(root: string, name: string): Promise<string>;
  /** Saves `content` as `name`; with `old` set to a different name this is a rename. Never overwrites another request. */
  saveRequest(a: { root: string; old: string | null; name: string; content: string }): Promise<void>;
  deleteRequest(root: string, name: string): Promise<void>;
  /** What a folder (`""` is the collection itself) shares with its requests, as the text of its `folder.json`: `""` when it has none. */
  loadFolder(root: string, folder: string): Promise<string>;
  /** Saves a folder's settings; blank `content` removes them. */
  saveFolder(a: { root: string; folder: string; content: string }): Promise<void>;
  /** Web only, without the agent: opens a real folder where the browser can (Chromium). Null if cancelled. */
  openDiskFolder?: () => Promise<string | null>;
  /** Web only: asks again for access to such a folder. Must be called from a click. */
  allowFolder?(root: string): Promise<boolean>;
  /** Web only, without the agent: where an OAuth provider must send the browser back to. Null where the app listens. */
  oauthRedirect?(): string | null;
  /** Asks the user for a folder; null if they cancel. */
  pickFolder(title: string): Promise<string | null>;
  /** Asks the user for a file, and returns its full path; null if they cancel (or, in a browser, always: it has no paths to give). */
  pickFile(title: string): Promise<string | null>;
  /**
   * Saves `text` as a file: the desktop app asks where (suggesting `name`), a browser downloads it. Resolves to where it
   * went, or null if the user cancelled.
   */
  saveFile(name: string, data: string | Uint8Array): Promise<string | null>;

  /** OAuth authorization code: listen for the redirect, then wait for its code. Listening starts first so it can't arrive early. */
  oauthListen(port: number): Promise<number>;
  oauthWait(path: string, state: string, timeoutSecs: number): Promise<string>;
  oauthCancel(): Promise<void>;
  /** Opens a link in the user's browser. */
  openUrl(url: string): Promise<void>;

  /**
   * Desktop only: let a web app in a browser on this computer use this app's engine (the local agent, run by the app itself).
   * `code` is the pairing code the web app is given. On the web these say it isn't possible (it is the web app).
   */
  agentStatus(): Promise<AgentLink>;
  agentStart(port: number): Promise<AgentLink>;
  agentStop(): Promise<void>;

  /** The key (base64) that seals secret environment values, from the OS keychain. Needs the engine. */
  secretKey(): Promise<string>;

  /**
   * The company server's session token, or null when signed out: in the OS keychain on the desktop, in this browser's
   * storage on the web (with or without the agent).
   */
  sessionToken(): Promise<string | null>;
  /** Keeps the token; null removes it. */
  saveSessionToken(token: string | null): Promise<void>;

  /** `git status --porcelain --branch` of a collection folder, and a commit of its changes. Needs the engine. */
  gitStatus(root: string): Promise<string>;
  gitCommit(root: string, message: string): Promise<string>;

  /** The local mock server. `mockStart` resolves to the port it listens on. */
  mockStart(a: { routes: MockRoute[]; port: number; cors: boolean; delayMs: number }): Promise<number>;
  mockStop(): Promise<void>;
  /** Requests answered since entry `since`. */
  mockLog(since: number): Promise<MockLogPage>;
};

// The one place that picks the platform. The web build (vite --mode web) swaps this import for ./hostWeb.
// `agent` is the web app's link to the local agent; the desktop app has none (it is the engine).
export { host, agent } from "./hostTauri";
