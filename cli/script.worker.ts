import { parentPort } from "node:worker_threads";

// The browser worker (src/script.worker.ts) talks through `self`. Give it that shape here, so the message protocol has
// one implementation. Listening starts after it has loaded: messages sent earlier wait in the port until then.
const port = parentPort!;
const self_ = { postMessage: (m: unknown) => port.postMessage(m), onmessage: null as ((e: { data: unknown }) => void) | null };
(globalThis as { self?: unknown }).self = self_;
await import("../src/script.worker.ts");
port.on("message", (data) => self_.onmessage?.({ data }));
