import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { engineCalls, type Invoke } from "./engine.ts";
import { toBase64 } from "./body.ts";
import type { Host } from "./host";
import type { Agent } from "./agent";

type Deps = {
  invoke: Invoke;
  pickFolder: (title: string) => Promise<string | null>;
  pickFile: (title: string) => Promise<string | null>;
  /** The save dialog: where to write a file suggested as `name`; null if cancelled. */
  pickSavePath: (name: string) => Promise<string | null>;
  openUrl: (url: string) => Promise<void>;
};

/**
 * The desktop app's host: each call is one Rust command in src-tauri/src (src/engine.ts). The Tauri pieces are passed in
 * so a test can check every call against the Rust signatures.
 */
export function createTauriHost({ invoke, pickFolder, pickFile, pickSavePath, openUrl }: Deps): Host {
  return {
    platform: { web: false, engine: true },
    ...engineCalls(invoke),
    agentStatus: () => invoke("agent_status"),
    agentStart: (port) => invoke("agent_start", { port }),
    agentStop: () => invoke("agent_stop"),
    pickFolder,
    pickFile,
    saveFile: async (name, data) => {
      const path = await pickSavePath(name);
      if (!path) return null;
      if (typeof data === "string") await invoke("write_text_file", { path, content: data });
      else await invoke("write_bytes_file", { path, base64: toBase64(data) });
      return path;
    },
    openUrl,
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
  pickSavePath: async (name) => (await save({ defaultPath: name, title: "Export", filters: [{ name: name.endsWith(".html") ? "HTML" : "JSON", extensions: [name.endsWith(".html") ? "html" : "json"] }] })) ?? null,
  openUrl,
});

/** The desktop app is the engine itself; only the web app has a local agent to connect. */
export const agent: Agent | null = null;
