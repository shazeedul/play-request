import * as C from "crypto-es";
import { bothSends, handWritten, headerValues, hex } from "./digest.ts";
import type { Payload } from "./request.ts";
import { resolveVars } from "./vars.ts";

// NTLM authentication, version 2 (the MS-NLMP specification). Three messages: the request says it wants NTLM, the server
// answers 401 with a challenge, and the request is sent again with the answer. The server ties the challenge to the
// connection it was given on, so both sends carry the same `connection` name and the engine keeps them on one.

type Reply = { status: number; headers: [string, string][]; ms: number };
export type NtlmChallenge = { flags: number; serverChallenge: Uint8Array; targetInfo: Uint8Array };

/** MD4 (RFC 1320), which the NT password hash is made with and the hash library here doesn't have. */
export function md4(input: Uint8Array): Uint8Array {
  const blocks = (((input.length + 8) >> 6) + 1) * 16;
  const words = new Uint32Array(blocks);
  input.forEach((b, i) => (words[i >> 2] |= b << ((i % 4) * 8)));
  words[input.length >> 2] |= 0x80 << ((input.length % 4) * 8);
  words[blocks - 2] = input.length * 8;
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const rotl = (x: number, n: number) => (x << n) | (x >>> (32 - n));
  // The three rounds: the mixing function, the constant added, the order the words are taken in and the shifts.
  const rounds: [(x: number, y: number, z: number) => number, number, number[], number[]][] = [
    [(x, y, z) => (x & y) | (~x & z), 0, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], [3, 7, 11, 19]],
    [(x, y, z) => (x & y) | (x & z) | (y & z), 0x5a827999, [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15], [3, 5, 9, 13]],
    [(x, y, z) => x ^ y ^ z, 0x6ed9eba1, [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15], [3, 9, 11, 15]],
  ];
  for (let at = 0; at < blocks; at += 16) {
    const v = [...state];
    for (const [f, k, order, shifts] of rounds) {
      order.forEach((w, i) => {
        const a = (4 - (i % 4)) % 4; // the word of the state this step changes: a, d, c, b, ...
        v[a] = rotl((v[a] + f(v[(a + 1) % 4], v[(a + 2) % 4], v[(a + 3) % 4]) + words[at + w] + k) | 0, shifts[i % 4]);
      });
    }
    v.forEach((x, i) => (state[i] = (state[i] + x) | 0));
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((x, i) => out.setInt32(i * 4, x, true));
  return new Uint8Array(out.buffer);
}

const join = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (s: string) => Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
const utf16 = (s: string) => {
  const out = new DataView(new ArrayBuffer(s.length * 2));
  for (let i = 0; i < s.length; i++) out.setUint16(i * 2, s.charCodeAt(i), true);
  return new Uint8Array(out.buffer);
};
const hmac = (key: Uint8Array, data: Uint8Array) => fromHex(C.HmacMD5(C.Hex.parse(toHex(data)), C.Hex.parse(toHex(key))).toString());
const base64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const le = (bytes: 2 | 4 | 8, value: number | bigint) => Array.from({ length: bytes }, (_, i) => Number((BigInt(value) >> BigInt(i * 8)) & 0xffn));
const SIGNATURE = [..."NTLMSSP\0"].map((c) => c.charCodeAt(0));
/** Unicode, the target's name and details, NTLM with extended session security, 56 and 128 bit keys. */
const FLAGS = 0xa0888205;

export const ntlmNegotiate = () => base64(join(SIGNATURE, le(4, 1), le(4, FLAGS), new Uint8Array(16)));

/** The server's challenge from its WWW-Authenticate headers, or null when it sent none that can be read. */
export function parseNtlmChallenge(headers: [string, string][]): NtlmChallenge | null {
  for (const value of headerValues(headers, "www-authenticate")) {
    const found = /(?:^|,)\s*NTLM\s+([A-Za-z0-9+/]+=*)/i.exec(value);
    if (!found) continue;
    let m: Uint8Array;
    try {
      m = Uint8Array.from(atob(found[1]), (c) => c.charCodeAt(0));
    } catch {
      continue;
    }
    if (m.length < 32 || SIGNATURE.some((b, i) => m[i] !== b) || m[8] !== 2) continue;
    const view = new DataView(m.buffer);
    let targetInfo = new Uint8Array(0);
    if (m.length >= 48) {
      const length = view.getUint16(40, true);
      const offset = view.getUint32(44, true);
      if (offset + length <= m.length) targetInfo = m.slice(offset, offset + length);
    }
    return { flags: view.getUint32(20, true), serverChallenge: m.slice(24, 32), targetInfo };
  }
  return null;
}

/** The time the server put in its target details (id 7), which the answer then has to carry. */
function serverTime(info: Uint8Array): Uint8Array | null {
  for (let at = 0; at + 4 <= info.length; ) {
    const id = info[at] | (info[at + 1] << 8);
    const length = info[at + 2] | (info[at + 3] << 8);
    if (id === 7 && length === 8) return info.slice(at + 4, at + 12);
    if (id === 0) break;
    at += 4 + length;
  }
  return null;
}

/** The third message, base64. `time` is Windows time (100 ns since 1601), used when the server sent none. */
export function ntlmAuthenticate(a: { challenge: NtlmChallenge; username: string; password: string; domain: string; workstation: string; clientChallenge?: Uint8Array; time?: bigint }): string {
  const { serverChallenge, targetInfo, flags } = a.challenge;
  const client = a.clientChallenge ?? crypto.getRandomValues(new Uint8Array(8));
  const key = hmac(md4(utf16(a.password)), utf16(a.username.toUpperCase() + a.domain));
  const stamp = serverTime(targetInfo);
  const time = stamp ?? le(8, a.time ?? (BigInt(Date.now()) + 11644473600000n) * 10000n);
  const blob = join([1, 1, 0, 0, 0, 0, 0, 0], time, client, [0, 0, 0, 0], targetInfo, [0, 0, 0, 0]);
  const nt = join(hmac(key, join(serverChallenge, blob)), blob);
  // With the server's time in the answer, the specification says to send zeros as the LM answer.
  const lm = stamp ? new Uint8Array(24) : join(hmac(key, join(serverChallenge, client)), client);

  const parts = [lm, nt, utf16(a.domain), utf16(a.username), utf16(a.workstation), new Uint8Array(0)];
  let offset = 64;
  const fields = parts.map((p) => {
    const field = join(le(2, p.length), le(2, p.length), le(4, offset));
    offset += p.length;
    return field;
  });
  return base64(join(SIGNATURE, le(4, 3), ...fields, le(4, (flags & FLAGS) | 1), ...parts));
}

const NONE = { type: "none" };

type NtlmAuth = { type?: string; username?: string; password?: string; domain?: string; workstation?: string };

/**
 * Sends with NTLM auth when the request asks for it, else goes straight to `send`. `hidden` says the platform can't do
 * it (a browser on its own: it hides the challenge, and doesn't say which connection a request goes on).
 */
export async function sendNtlm<P extends Payload & { connection?: string }, R extends Reply>(send: (p: P) => Promise<R>, payload: P, hidden = false): Promise<R> {
  const auth = payload.auth as NtlmAuth | null | undefined;
  if (auth?.type !== "ntlm" || handWritten(payload.headers)) return send(payload);
  if (hidden) throw new Error("NTLM needs both sends on one connection, which a web page can't arrange. Connect the local agent (Local agent, under Settings) or use the desktop app.");

  const connection = hex(8);
  const withAuth = (value: string): P => ({ ...payload, auth: NONE, connection, headers: `${payload.headers}${payload.headers && !payload.headers.endsWith("\n") ? "\n" : ""}Authorization: NTLM ${value}` });
  const first = await send(withAuth(ntlmNegotiate()));
  if (first.status !== 401) return first;
  const challenge = parseNtlmChallenge(first.headers);
  if (!challenge) return first;
  const fill = (s: string | undefined) => resolveVars(s ?? "", payload.vars);
  const answer = ntlmAuthenticate({ challenge, username: fill(auth.username), password: fill(auth.password), domain: fill(auth.domain), workstation: fill(auth.workstation) });
  return bothSends(first, await send(withAuth(answer)));
}
