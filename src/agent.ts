// The web app's link to the local agent (src-tauri/src/agent.rs): the same Rust engine as the desktop app, running on this
// computer. This keeps what the page knows about it (where it is, the pairing code, whether it answers) and makes the calls.

export const DEFAULT_PORT = 47831;

export type AgentStatus = "off" | "needs-code" | "ready";
export type AgentState = { status: AgentStatus; port: number; /** What to tell the user about it. */ message: string };

export type Agent = {
  /** The same object until something changes, so a component can subscribe to it. */
  state(): AgentState;
  subscribe(listener: () => void): () => void;
  ready(): boolean;
  /** Whether a pairing code was saved on an earlier visit. */
  hasCode(): boolean;
  /** Looks for the agent on this computer and checks the saved pairing code. */
  refresh(): Promise<void>;
  /** Saves the pairing code (and the port, if it isn't the usual one) and checks them. Resolves to what went wrong, or null. */
  connect(code: string, port?: number): Promise<string | null>;
  /** Forgets the pairing code. */
  disconnect(): Promise<void>;
  /** Calls a command of the agent. Rejects with text, as a Rust command does. */
  call<T>(command: string, args?: Record<string, unknown>): Promise<T>;
};

type Deps = { fetch: typeof fetch; storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> };

const KEY = "agent";

export function createAgent(d: Deps): Agent {
  const saved = (): { port: number; code: string } => {
    try {
      const v = JSON.parse(d.storage.getItem(KEY) ?? "");
      return { port: Number.isInteger(v.port) && v.port > 0 && v.port < 65536 ? v.port : DEFAULT_PORT, code: typeof v.code === "string" ? v.code : "" };
    } catch {
      return { port: DEFAULT_PORT, code: "" };
    }
  };
  // Read the saved code on first use, not when this is created, so importing the module touches no browser storage.
  let config!: { port: number; code: string };
  let state!: AgentState;
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    config = saved();
    state = { status: "off", port: config.port, message: "" };
  };
  const listeners = new Set<() => void>();
  const set = (status: AgentStatus, message: string) => {
    if (state.status === status && state.message === message && state.port === config.port) return;
    state = { status, port: config.port, message };
    listeners.forEach((l) => l());
  };
  const url = (path: string) => `http://127.0.0.1:${config.port}${path}`;

  const OFF = "The agent isn't running on this computer. Start it (pnpm agent), then check again.";
  const REFUSED = "The agent didn't accept that pairing code. Copy it again from the agent's window.";

  async function rpc<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    start();
    let res: Response;
    try {
      res = await d.fetch(url(`/rpc/${command}`), {
        method: "POST",
        headers: { authorization: `Bearer ${config.code}`, "content-type": "application/json" },
        body: JSON.stringify(args),
      });
    } catch {
      set("off", OFF);
      throw "The local agent isn't reachable. Is it still running?";
    }
    const body = (await res.json().catch(() => ({}))) as { ok?: T; err?: string };
    if (res.status === 401) {
      set("needs-code", REFUSED);
      throw REFUSED;
    }
    if (typeof body.err === "string") throw body.err;
    return body.ok as T;
  }

  async function refresh() {
    start();
    try {
      const res = await d.fetch(url("/hello"), { signal: AbortSignal.timeout(2500) });
      const hello = (await res.json()) as { agent?: string };
      if (hello.agent !== "play-request") throw new Error("not the agent");
    } catch {
      return set("off", OFF);
    }
    if (!config.code) return set("needs-code", "Found the agent. Paste the pairing code it printed.");
    try {
      await rpc("ping");
      set("ready", "Connected: requests, files, folders, the mock server and sign-in run on this computer.");
    } catch {
      // `rpc` has already said why
    }
  }

  return {
    state: () => (start(), state),
    subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)),
    ready: () => (start(), state.status === "ready"),
    hasCode: () => (start(), config.code !== ""),
    refresh,
    async connect(code, port) {
      start();
      config = { port: port ?? config.port, code: code.trim() };
      d.storage.setItem(KEY, JSON.stringify(config));
      state = { ...state, port: config.port };
      await refresh();
      return state.status === "ready" ? null : state.message;
    },
    async disconnect() {
      start();
      config = { ...config, code: "" };
      d.storage.setItem(KEY, JSON.stringify(config));
      await refresh(); // the agent may still be running: it then waits for a code again
    },
    call: rpc,
  };
}
