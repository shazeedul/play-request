import * as C from "crypto-es";
import { prepareRequest, type Payload } from "./request.ts";
import { resolveVars } from "./vars.ts";

// HTTP Digest authentication (RFC 7616, and RFC 2617 for servers that predate it). The server answers a request with
// 401 and a challenge; the request is sent again with an Authorization header worked out from the challenge, the
// credentials and the request itself. It is done here, above `send`, so the desktop app, the web app and the command
// line all do it the same way.

type Challenge = Record<string, string>;
type Reply = { status: number; headers: [string, string][]; ms: number };

const lower = (s: string) => s.toLowerCase();
export const headerValues = (headers: [string, string][], name: string) => headers.filter(([k]) => lower(k) === name).map(([, v]) => v);

/** Where the next challenge in a header value begins (the value may offer several schemes: `Digest ..., Basic realm=...`). */
const NEXT_SCHEME = /,\s*(?:Basic|Bearer|Negotiate|NTLM|Digest|Mutual|HOBA|SCRAM-[\w-]+)(?=\s|$)/i;

/** The parameters of the first Digest challenge in the response's WWW-Authenticate headers, or null when it has none. */
export function parseChallenge(headers: [string, string][]): Challenge | null {
  for (const value of headerValues(headers, "www-authenticate")) {
    const start = /(?:^|,\s*)Digest\s+/i.exec(value);
    if (!start) continue;
    let rest = value.slice(start.index + start[0].length);
    const next = NEXT_SCHEME.exec(rest);
    if (next) rest = rest.slice(0, next.index);
    const out: Challenge = {};
    for (const m of rest.matchAll(/([A-Za-z][\w-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]*))/g)) {
      out[lower(m[1])] = m[2] !== undefined ? m[2].replace(/\\(.)/g, "$1") : m[3];
    }
    if (out.nonce !== undefined) return out;
  }
  return null;
}

export const hex = (bytes: number) => [...crypto.getRandomValues(new Uint8Array(bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const quote = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;

/** The hash functions Digest names. SHA-512/256 isn't in the library used here, so it is refused with its name. */
function hasher(algorithm: string): ((s: string) => string) | null {
  const base = lower(algorithm).replace(/-sess$/, "");
  if (base === "md5") return (s) => C.MD5(s).toString();
  if (base === "sha-256") return (s) => C.SHA256(s).toString();
  return null;
}

/**
 * The Authorization header value that answers `challenge`. `uri` is the request target (path and query). Throws an Error
 * saying what is not supported when the server asks for something this can't do.
 */
export function digestAuthorization(a: { challenge: Challenge; method: string; uri: string; username: string; password: string; cnonce?: string }): string {
  const { challenge, method, uri, username, password } = a;
  const algorithm = challenge.algorithm || "MD5";
  const H = hasher(algorithm);
  if (!H) throw new Error(`The server asks for Digest with the ${algorithm} algorithm, which isn't supported (MD5 and SHA-256 are).`);
  const qops = (challenge.qop ?? "").split(",").map((q) => lower(q.trim())).filter(Boolean);
  if (qops.length && !qops.includes("auth")) {
    throw new Error(`The server asks for Digest with qop "${challenge.qop}"; only qop=auth is supported (not auth-int).`);
  }
  const qop = qops.length ? "auth" : "";
  const nc = "00000001";
  const cnonce = a.cnonce ?? hex(8);
  const realm = challenge.realm ?? "";
  let ha1 = H(`${username}:${realm}:${password}`);
  if (lower(algorithm).endsWith("-sess")) ha1 = H(`${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = H(`${method}:${uri}`);
  const response = qop ? H(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : H(`${ha1}:${challenge.nonce}:${ha2}`);
  const fields = [
    `username=${quote(username)}`,
    `realm=${quote(realm)}`,
    `nonce=${quote(challenge.nonce)}`,
    `uri=${quote(uri)}`,
    `algorithm=${algorithm}`,
    `response=${quote(response)}`,
    ...(challenge.opaque !== undefined ? [`opaque=${quote(challenge.opaque)}`] : []),
    ...(qop ? [`qop=${qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`] : []),
  ];
  return `Digest ${fields.join(", ")}`;
}

const NONE = { type: "none" };
const HAND_WRITTEN = /^[ \t]*authorization[ \t]*:/im;
/** Whether an Authorization header is typed under Headers. */
export const handWritten = (headers: string) => HAND_WRITTEN.test(headers);

/** The answer to a second send, counting what both took: that is what it took to get in. */
export function bothSends<R extends Reply>(first: R, second: R): R {
  type T = { prepare: number; wait: number; download: number };
  const [a, b] = [(first as { timing?: T }).timing, (second as { timing?: T }).timing];
  const timing = a && b ? { timing: { prepare: a.prepare + b.prepare, wait: a.wait + b.wait, download: a.download + b.download } } : {};
  return { ...second, ms: first.ms + second.ms, ...timing };
}

/**
 * Sends with Digest auth when the request asks for it: first without credentials, and when the server answers 401 with a
 * Digest challenge, once more with the answer to it. Anything else goes straight to `send`. `hidden` says the platform
 * can't show the challenge (a browser hides WWW-Authenticate unless the server exposes it), so a 401 is explained.
 * An Authorization header typed under Headers takes priority over the Auth tab, as it does for every auth type.
 */
export async function sendDigest<P extends Payload, R extends Reply>(send: (p: P) => Promise<R>, payload: P, hidden = false): Promise<R> {
  const auth = payload.auth as { type?: string; username?: string; password?: string } | null | undefined;
  if (auth?.type !== "digest" || HAND_WRITTEN.test(payload.headers)) return send(payload);

  const first = await send({ ...payload, auth: NONE });
  if (first.status !== 401) return first;
  const challenge = parseChallenge(first.headers);
  if (!challenge) {
    if (hidden && !headerValues(first.headers, "www-authenticate").length) {
      throw new Error(
        "The server answered 401, but a browser doesn't let a web page read its Digest challenge (the WWW-Authenticate header) unless the server exposes it. Connect the local agent (Local agent, in the sidebar) or use the desktop app.",
      );
    }
    return first; // not Digest (or no usable challenge): the 401 itself is the answer to show
  }

  const sent = prepareRequest({ ...payload, auth: NONE });
  const target = new URL(sent.url);
  const authorization = digestAuthorization({
    challenge,
    method: sent.method.toUpperCase(),
    uri: `${target.pathname || "/"}${target.search}`,
    username: resolveVars(auth.username ?? "", payload.vars),
    password: resolveVars(auth.password ?? "", payload.vars),
  });
  const second = await send({ ...payload, auth: NONE, headers: `${payload.headers}${payload.headers && !payload.headers.endsWith("\n") ? "\n" : ""}Authorization: ${authorization}` });
  return bothSends(first, second);
}
