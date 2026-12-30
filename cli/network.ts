// --proxy and the certificate options. Node's fetch can't take any of them, so these sends go through node:http and
// node:https. Redirects are not followed here: src/redirects.ts does that, one send per hop.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { brotliDecompressSync, gunzipSync, inflateSync } from "node:zlib";
import { NO_NETWORK } from "../src/network.ts";
import { UsageError } from "./errors.ts";

export type Via = { proxy?: URL; noProxy: string; ca?: string[]; cert?: Buffer; key?: Buffer };
type Options = { proxy?: string; "no-proxy"?: string; "ssl-extra-ca-certs"?: string; "ssl-client-cert"?: string; "ssl-client-key"?: string };

/** The command's options as what `exchange` needs, or undefined when none is set. */
export function readVia(o: Options): Via | undefined {
  if (!o.proxy && !o["ssl-extra-ca-certs"] && !o["ssl-client-cert"] && !o["ssl-client-key"]) return undefined;
  const read = (path: string | undefined) => {
    if (!path) return undefined;
    try {
      return readFileSync(path);
    } catch (e) {
      throw new UsageError(`Can't read the certificate file "${path}": ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  let proxy: URL | undefined;
  if (o.proxy) {
    proxy = URL.parse(o.proxy.includes("://") ? o.proxy : `http://${o.proxy}`) ?? undefined;
    if (!proxy || !/^(http|socks5h?):$/.test(proxy.protocol)) throw new UsageError(`--proxy takes http://, socks5:// or socks5h:// addresses, not "${o.proxy}".`);
  }
  const extra = read(o["ssl-extra-ca-certs"]);
  return {
    proxy,
    noProxy: o["no-proxy"] ?? NO_NETWORK.noProxy,
    ca: extra && [...tls.rootCertificates, extra.toString()], // added to the usual ones, as the app does
    cert: read(o["ssl-client-cert"]),
    key: read(o["ssl-client-key"]),
  };
}

const bare = (host: string) => host.replace(/^\[|\]$/g, "").toLowerCase();

/** Whether `host` is one of the comma separated `list` to reach directly. */
export function bypasses(host: string, list: string): boolean {
  const name = bare(host);
  const family = net.isIP(name);
  return list.split(",").map((e) => bare(e.trim())).some((entry) => {
    if (!entry) return false;
    const [address, bits] = entry.split("/");
    if (bits !== undefined) {
      if (!family || net.isIP(address) !== family) return false;
      const range = new net.BlockList();
      range.addSubnet(address, Number(bits), family === 6 ? "ipv6" : "ipv4");
      return range.check(name, family === 6 ? "ipv6" : "ipv4");
    }
    const domain = entry.replace(/^\./, "");
    return entry === "*" || name === domain || (!family && name.endsWith(`.${domain}`));
  });
}

const login = (u: URL) => [decodeURIComponent(u.username), decodeURIComponent(u.password)];
const basic = (u: URL): Record<string, string> => (u.username ? { "proxy-authorization": `Basic ${Buffer.from(login(u).join(":")).toString("base64")}` } : {});

/** A connection to `host:port` made by the proxy (HTTP CONNECT, or SOCKS5). */
function tunnel(proxy: URL, host: string, port: number, signal?: AbortSignal): Promise<net.Socket> {
  const at = { host: bare(proxy.hostname), port: Number(proxy.port) || (proxy.protocol === "http:" ? 80 : 1080) };
  return new Promise((resolve, reject) => {
    if (proxy.protocol === "http:") {
      const to = `${host.includes(":") ? `[${host}]` : host}:${port}`;
      const req = http.request({ ...at, method: "CONNECT", path: to, headers: { host: to, ...basic(proxy) }, signal, agent: false });
      req.on("connect", (res, socket) => {
        if (res.statusCode === 200) return resolve(socket);
        socket.destroy();
        reject(new Error(`The proxy refused the connection: ${res.statusCode} ${res.statusMessage}`));
      });
      req.on("error", reject).end();
      return;
    }
    const socket = net.connect({ ...at, signal });
    const fail = (why: string) => (socket.destroy(), reject(new Error(`The SOCKS5 proxy ${why}.`)));
    let got = Buffer.alloc(0);
    let need: [number, (b: Buffer) => void] = [0, () => {}];
    const expect = (length: number, then: (b: Buffer) => void) => {
      need = [length, then];
      if (got.length < length) return;
      const part = got.subarray(0, length);
      got = got.subarray(length);
      then(part);
    };
    const onData = (d: Buffer) => {
      got = Buffer.concat([got, d]);
      expect(need[0], need[1]);
    };
    const connect = () => {
      const name = Buffer.from(host);
      socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
      expect(5, (head) => {
        if (head[1] !== 0) return fail(`couldn't reach ${host}:${port} (code ${head[1]})`);
        // The rest of the reply: the address the proxy used (its length depends on its kind) and a port.
        const rest = head[3] === 1 ? 5 : head[3] === 4 ? 17 : head[4] + 2;
        expect(rest, () => {
          socket.off("data", onData);
          resolve(socket);
        });
      });
    };
    socket.on("error", reject).on("data", onData).on("close", () => reject(new Error("The SOCKS5 proxy closed the connection.")));
    socket.write(Buffer.from(proxy.username ? [5, 1, 2] : [5, 1, 0]));
    expect(2, (chosen) => {
      if (chosen[0] !== 5 || chosen[1] === 255) return fail("accepted none of the ways to sign in");
      if (chosen[1] !== 2) return connect();
      const [user, password] = login(proxy).map((s) => Buffer.from(s));
      socket.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([password.length]), password]));
      expect(2, (answer) => (answer[1] === 0 ? connect() : fail("rejected the user name or password")));
    });
  });
}

const unpack: Record<string, (b: Buffer) => Buffer> = { gzip: gunzipSync, deflate: inflateSync, br: brotliDecompressSync };

export type Exchange = { method: string; url: string; headers: [string, string][]; body?: string | Uint8Array | null; verifySsl: boolean; signal?: AbortSignal; connection?: string };

/** Named connections, kept open between sends. Only the latest few: a handshake is two sends, one straight after the other. */
const kept = new Map<string, { agent: http.Agent; socket?: net.Socket }>();
const KEEP = 8;

function keep(name: string, secure: boolean) {
  let entry = kept.get(name);
  if (entry) return entry;
  entry = { agent: new (secure ? https : http).Agent({ keepAlive: true, maxSockets: 1 }) };
  kept.set(name, entry);
  for (const [old, o] of kept) {
    if (kept.size <= KEEP) break;
    o.agent.destroy();
    o.socket?.destroy();
    kept.delete(old);
  }
  return entry;
}

export async function exchange(x: Exchange, via: Via): Promise<{ status: number; headers: [string, string][]; bytes: Uint8Array }> {
  const url = new URL(x.url);
  const secure = url.protocol === "https:";
  const host = bare(url.hostname);
  const port = Number(url.port) || (secure ? 443 : 80);
  const headers: Record<string, string | string[]> = { accept: "*/*", "accept-encoding": "gzip, deflate, br", "user-agent": "node", host: url.host };
  const typed = new Set<string>();
  for (const [k, v] of x.headers) {
    const name = k.toLowerCase();
    headers[name] = typed.has(name) ? ([] as string[]).concat(headers[name], v) : v;
    typed.add(name);
  }
  const trust = { ca: via.ca, cert: via.cert, key: via.key, rejectUnauthorized: x.verifySsl };
  const proxy = via.proxy && !bypasses(host, via.noProxy) ? via.proxy : undefined;
  const common = { method: x.method, signal: x.signal };
  const held = x.connection ? keep(x.connection, secure && !proxy) : undefined;
  const agent = held?.agent ?? false;

  let req: http.ClientRequest;
  const open: net.Socket[] = []; // a tunnel is ours to close: nothing else does
  if (proxy?.protocol === "http:" && !secure) {
    // An HTTP proxy is handed the whole address for plain HTTP.
    req = http.request({ ...common, host: bare(proxy.hostname), port: Number(proxy.port) || 80, path: url.href.split("#")[0], headers: { ...headers, ...basic(proxy) }, agent });
  } else if (proxy) {
    let socket = held?.socket;
    if (!socket || socket.destroyed) {
      socket = await tunnel(proxy, host, port, x.signal);
      if (!held) open.push(socket);
      if (secure) {
        socket = tls.connect({ socket, host, ...(net.isIP(host) ? {} : { servername: host }), ...trust });
        if (!held) open.unshift(socket);
      }
      if (held) held.socket = socket;
    }
    socket.ref();
    req = http.request({ ...common, path: url.pathname + url.search, headers, createConnection: () => socket });
  } else {
    req = (secure ? https : http).request(url, { ...common, headers, agent, ...(secure ? trust : {}) });
  }

  return new Promise((resolve, reject) => {
    req.on("error", (e) => {
      for (const s of open) s.destroy();
      reject(e);
    });
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("error", reject);
      res.on("end", () => {
        if (held) held.socket?.unref(); // a kept connection doesn't keep the command running
        else req.socket?.destroy();
        for (const s of open) s.destroy();
        const out: [string, string][] = [];
        for (let i = 0; i < res.rawHeaders.length; i += 2) out.push([res.rawHeaders[i].toLowerCase(), res.rawHeaders[i + 1]]);
        let bytes: Buffer = Buffer.concat(chunks);
        const decode = unpack[String(res.headers["content-encoding"]).toLowerCase()];
        try {
          if (decode && bytes.length) bytes = decode(bytes);
          resolve({ status: res.statusCode ?? 0, headers: out, bytes });
        } catch (e) {
          reject(e);
        }
      });
    });
    req.end(x.body ?? undefined);
  });
}
