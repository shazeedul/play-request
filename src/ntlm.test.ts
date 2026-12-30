import { test } from "node:test";
import assert from "node:assert/strict";
import { md4, ntlmAuthenticate, ntlmNegotiate, parseNtlmChallenge, sendNtlm } from "./ntlm.ts";

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const u16 = (s: string) => Buffer.from(s, "utf16le");

test("MD4 gives the RFC 1320 values, and the NT hash of MS-NLMP", () => {
  assert.equal(hex(md4(Buffer.from(""))), "31d6cfe0d16ae931b73c59d7e0c089c0");
  assert.equal(hex(md4(Buffer.from("abc"))), "a448017aaf21d8525fc10ae87aa6729d");
  assert.equal(hex(md4(Buffer.from("12345678901234567890123456789012345678901234567890123456789012345678901234567890"))), "e33b4ddc9c38f2199c3e7b164fcc0536");
  assert.equal(hex(md4(u16("Password"))), "a4f49c406510bdcab6824ee7c30fd852");
});

// MS-NLMP 4.2.4: the specification's own NTLMv2 example.
const info = (id: number, s: string) => Buffer.concat([Buffer.from([id, 0, u16(s).length, 0]), u16(s)]);
const targetInfo = Buffer.concat([info(2, "Domain"), info(1, "Server"), Buffer.alloc(4)]);
function challengeMessage(serverChallenge = "0123456789abcdef", target = targetInfo): string {
  const head = Buffer.alloc(48);
  head.write("NTLMSSP\0", 0, "latin1");
  head.writeUInt32LE(2, 8);
  head.writeUInt32LE(0xe28a8233, 20);
  Buffer.from(serverChallenge, "hex").copy(head, 24);
  head.writeUInt16LE(target.length, 40);
  head.writeUInt16LE(target.length, 42);
  head.writeUInt32LE(48, 44);
  return Buffer.concat([head, target]).toString("base64");
}
/** A field of a message: length at `at`, offset at `at + 4`. */
const field = (m: Buffer, at: number) => m.subarray(m.readUInt32LE(at + 4), m.readUInt32LE(at + 4) + m.readUInt16LE(at));

test("the challenge is read from among the server's other schemes", () => {
  const c = parseNtlmChallenge([["www-authenticate", "Negotiate"], ["WWW-Authenticate", `NTLM ${challengeMessage()}`]])!;
  assert.equal(hex(c.serverChallenge), "0123456789abcdef");
  assert.equal(c.targetInfo.length, targetInfo.length);
  assert.equal(parseNtlmChallenge([["www-authenticate", "NTLM"]]), null);
  assert.equal(parseNtlmChallenge([["www-authenticate", "NTLM bm90IG50bG0="]]), null);
});

test("the answer matches the specification's NTLMv2 example", () => {
  assert.equal(Buffer.from(ntlmNegotiate(), "base64").subarray(0, 12).toString("hex"), "4e544c4d5353500001000000");
  const challenge = parseNtlmChallenge([["www-authenticate", `NTLM ${challengeMessage()}`]])!;
  const m = Buffer.from(ntlmAuthenticate({ challenge, username: "User", password: "Password", domain: "Domain", workstation: "COMPUTER", clientChallenge: new Uint8Array(8).fill(0xaa), time: 0n }), "base64");
  assert.equal(m.readUInt32LE(8), 3);
  assert.equal(hex(field(m, 12)), "86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa"); // LMv2
  assert.equal(hex(field(m, 20).subarray(0, 16)), "68cd0ab851e51c96aabc927bebef6a1c"); // NT proof
  assert.equal(field(m, 28).toString("utf16le"), "Domain");
  assert.equal(field(m, 36).toString("utf16le"), "User");
  assert.equal(field(m, 44).toString("utf16le"), "COMPUTER");
});

const payload = { method: "GET", url: "http://x.test/", headers: "Accept: */*", bodyType: "none", body: "", vars: "u: User\np: Password", auth: { type: "ntlm", username: "{{u}}", password: "{{p}}", domain: "Domain", workstation: "" } };
const reply = (status: number, headers: [string, string][] = []) => ({ status, headers, ms: 5 });

test("sendNtlm negotiates, then answers the challenge on the same connection", async () => {
  const sent: any[] = [];
  const res = await sendNtlm(async (p) => (sent.push(p), sent.length === 1 ? reply(401, [["www-authenticate", `NTLM ${challengeMessage()}`]]) : reply(200)), payload);
  assert.deepEqual([res.status, res.ms, sent.length], [200, 10, 2]);
  assert.ok(sent[0].connection && sent[0].connection === sent[1].connection);
  assert.match(sent[0].headers, /^Accept: \*\/\*\nAuthorization: NTLM TlRMTVNTUAAB/);
  assert.match(sent[1].headers, /Authorization: NTLM TlRMTVNTUAAD/);
  assert.equal(sent[1].auth.type, "none");
});

test("sendNtlm leaves other requests alone, and says when the platform can't do it", async () => {
  let n = 0;
  const once = async (p: any) => (n++, assert.equal(p.connection, undefined), reply(200));
  await sendNtlm(once, { ...payload, auth: { type: "none" } });
  await sendNtlm(once, { ...payload, headers: "Authorization: Bearer x" });
  assert.equal(n, 2);
  assert.equal((await sendNtlm(async () => reply(401), payload)).status, 401); // no challenge: show the 401
  await assert.rejects(sendNtlm(once, payload, true), /NTLM.*local agent|desktop app/);
});

test("NTLM comes through Postman, Insomnia and cURL, and goes back out to Postman", async () => {
  const { convertAuth } = await import("./postman.ts");
  const { toPostman } = await import("./postmanExport.ts");
  const { parseOtherImport } = await import("./otherImports.ts");
  const { parseCurl } = await import("./curl.ts");
  const auth = { type: "ntlm", username: "ann", password: "pw", domain: "CORP", workstation: "" } as const;
  const file = JSON.stringify({ method: "GET", url: "http://x.test", headers: "", bodyType: "none", body: "", auth });
  const out = JSON.parse(toPostman("c", [{ path: "r", text: file }], []).text);
  assert.deepEqual(convertAuth(out.item[0].request.auth, new Map(), new Set()), auth);
  const insomnia = parseOtherImport(JSON.stringify({ _type: "export", resources: [{ _id: "r", _type: "request", name: "r", url: "http://x.test", authentication: { type: "ntlm", username: "ann", password: "pw" } }] }))!;
  assert.deepEqual((insomnia.requests[0].file as any).auth, { ...auth, domain: "" });
  assert.deepEqual((parseCurl("curl --ntlm -u 'CORP\\ann:pw' http://x.test").request as any).auth, auth);
});
