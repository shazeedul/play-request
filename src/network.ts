// The proxy and certificates every send goes through. They describe this computer, not a request, so they are kept here
// and never written into a collection's files. Only the Rust engine can use them; a browser uses the system's.

export type Network = {
  /** `http://`, `https://`, `socks5://` or `socks5h://`, with `user:password@` when it asks for them. */
  proxy: string;
  /** Hosts reached directly, separated by commas. */
  noProxy: string;
  /** PEM files, by path: extra certificate authorities, and the certificate and key this computer shows a server. */
  caFile: string;
  certFile: string;
  keyFile: string;
};

export const NO_NETWORK: Network = { proxy: "", noProxy: "localhost,127.0.0.1,::1", caFile: "", certFile: "", keyFile: "" };
const KEY = "network";

export function loadNetwork(): Network {
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "{}") as Record<string, unknown>;
    const out = { ...NO_NETWORK };
    for (const k of Object.keys(out) as (keyof Network)[]) if (typeof saved[k] === "string") out[k] = saved[k];
    return out;
  } catch {
    return NO_NETWORK;
  }
}

export const saveNetwork = (n: Network) => localStorage.setItem(KEY, JSON.stringify(n));

/** `payload` with these settings added for the engine; unchanged when nothing is set. */
export function withNetwork<T extends { settings?: object }>(payload: T, network = loadNetwork()): T {
  const set = network.proxy.trim() || network.caFile.trim() || network.certFile.trim() || network.keyFile.trim();
  return set ? { ...payload, settings: { ...payload.settings, network } } : payload;
}
