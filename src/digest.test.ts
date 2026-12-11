import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { digestAuthorization, parseChallenge, sendDigest } from "./digest.ts";

const md5 = (s: string) => createHash("md5").update(s).digest("hex");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const field = (header: string, name: string) => new RegExp(`${name}="?([^",]*)"?`).exec(header)?.[1];

test("the example in RFC 2617 gives the response it gives there", () => {
  const header = digestAuthorization({
    challenge: { realm: "testrealm@host.com", nonce: "dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque: "5ccc069c403ebaf9f0171e9517f40e41", qop: "auth,auth-int" },
    method: "GET",
    uri: "/dir/index.html",
    username: "Mufasa",
    password: "Circle Of Life",
    cnonce: "0a4f113b",
  });
  assert.equal(
    header,
    'Digest username="Mufasa", realm="testrealm@host.com", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", uri="/dir/index.html", algorithm=MD5, response="6629fae49393a05397450978507c4ef1", opaque="5ccc069c403ebaf9f0171e9517f40e41", qop=auth, nc=00000001, cnonce="0a4f113b"',
  );
});

test("every algorithm works out the same response as an independent implementation", () => {
  const base = { method: "POST", uri: "/api/items?page=2", username: "ann", password: "p@ss:word", cnonce: "abc123" };
  const nonce = "n/once+1=";
  const realm = "my realm";
  const cases: [string, (s: string) => string, boolean][] = [
    ["MD5", md5, false],
    ["MD5-sess", md5, true],
    ["SHA-256", sha256, false],
    ["SHA-256-sess", sha256, true],
    ["md5", md5, false], // the name is not case-sensitive
  ];
  for (const [algorithm, H, sess] of cases) {
    for (const qop of ["auth", ""]) {
      const header = digestAuthorization({ ...base, challenge: { realm, nonce, algorithm, ...(qop ? { qop } : {}) } });
      let ha1 = H(`${base.username}:${realm}:${base.password}`);
      if (sess) ha1 = H(`${ha1}:${nonce}:${base.cnonce}`);
      const ha2 = H(`${base.method}:${base.uri}`);
      const want = qop ? H(`${ha1}:${nonce}:00000001:${base.cnonce}:auth:${ha2}`) : H(`${ha1}:${nonce}:${ha2}`);
      assert.equal(field(header, "response"), want, `${algorithm} ${qop || "no qop"}`);
      assert.equal(/qop=auth, nc=00000001, cnonce="abc123"/.test(header), qop === "auth", `${algorithm} ${qop || "no qop"}: ${header}`);
    }
  }
  // Without a cnonce given, one is made, and it differs from one answer to the next.
  const once = () => field(digestAuthorization({ challenge: { realm, nonce, qop: "auth" }, method: "GET", uri: "/", username: "a", password: "b" }), "cnonce");
  assert.match(once()!, /^[0-9a-f]{16}$/);
  assert.notEqual(once(), once());
});

test("what the server asks for that can't be done says so", () => {
  const ask = (challenge: Record<string, string>) => () => digestAuthorization({ challenge: { nonce: "n", ...challenge }, method: "GET", uri: "/", username: "a", password: "b" });
  assert.throws(ask({ algorithm: "SHA-512-256" }), /SHA-512-256 algorithm, which isn't supported \(MD5 and SHA-256 are\)/);
  assert.throws(ask({ qop: "auth-int" }), /only qop=auth is supported \(not auth-int\)/);
  assert.doesNotThrow(ask({ qop: "auth-int, auth" }));
  // Quotes and backslashes in what is sent are escaped.
  const header = digestAuthorization({ challenge: { nonce: "n", realm: 'a"b' }, method: "GET", uri: "/", username: 'x"y\\z', password: "p" });
  assert.match(header, /username="x\\"y\\\\z", realm="a\\"b"/);
});

test("the challenge is read from WWW-Authenticate, whatever else the server offers", () => {
  const h = (...values: string[]): [string, string][] => values.map((v) => ["WWW-Authenticate", v]);
  assert.deepEqual(parseChallenge(h('Digest realm="a, b", nonce="xyz", qop="auth,auth-int", algorithm=SHA-256, opaque="o", stale=false')), {
    realm: "a, b", nonce: "xyz", qop: "auth,auth-int", algorithm: "SHA-256", opaque: "o", stale: "false",
  });
  assert.equal(parseChallenge([["www-authenticate", 'digest REALM="r", Nonce="n"']])?.nonce, "n"); // any case
  assert.equal(parseChallenge(h('Basic realm="x", Digest realm="r", nonce="n1"'))?.nonce, "n1"); // Digest after another scheme
  assert.deepEqual(parseChallenge(h('Digest realm="r", nonce="n1", Basic realm="other"')), { realm: "r", nonce: "n1" }); // and before one
  assert.equal(parseChallenge(h('Basic realm="x"', 'Digest realm="r", nonce="n2"'))?.nonce, "n2"); // in a header of its own
  assert.equal(parseChallenge(h('Digest realm="q\\"uote", nonce="n"'))?.realm, 'q"uote');
  assert.equal(parseChallenge(h('Basic realm="x"')), null);
  assert.equal(parseChallenge(h('Digest realm="no nonce"')), null);
  assert.equal(parseChallenge([["Content-Type", "x"]]), null);
});

// ---- sending ----

type P = { method: string; url: string; headers: string; bodyType: string; body: string; vars: string; auth?: unknown };
type R = { status: number; headers: [string, string][]; ms: number; body: string };
const payload = (over: Partial<P> = {}): P => ({ method: "GET", url: "https://api.test/users/1?x=1", headers: "Accept: json", bodyType: "none", body: "", vars: "", auth: { type: "digest", username: "ann", password: "pw" }, ...over });
const challenge = 'Digest realm="api", nonce="N1", qop="auth", opaque="OP"';
const reply = (status: number, headers: [string, string][] = [], ms = 10): R => ({ status, headers, ms, body: String(status) });

test("a 401 with a challenge is answered once, with the credentials, and the answer is what comes back", async () => {
  const sent: P[] = [];
  const answers = [reply(401, [["WWW-Authenticate", challenge]], 7), reply(200, [], 5)];
  const res = await sendDigest(async (p: P) => (sent.push(p), answers[sent.length - 1]), payload());
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0].auth, { type: "none" }); // the first try carries no credentials
  assert.equal(sent[0].headers, "Accept: json");
  assert.deepEqual(sent[1].auth, { type: "none" }); // the second carries them as a header the engine sends as it is
  const [accept, authorization] = sent[1].headers.split("\n");
  assert.equal(accept, "Accept: json");
  const header = authorization.replace("Authorization: ", "");
  const cnonce = field(header, "cnonce")!;
  const ha1 = md5("ann:api:pw");
  const ha2 = md5("GET:/users/1?x=1"); // the request target: path and query, without the host
  assert.equal(field(header, "response"), md5(`${ha1}:N1:00000001:${cnonce}:auth:${ha2}`));
  assert.equal(field(header, "opaque"), "OP");
  assert.equal(field(header, "uri"), "/users/1?x=1");
  assert.deepEqual([res.status, res.ms], [200, 12]); // both calls count in the time
});

test("variables in the credentials are filled, and a headers box that doesn't end in a newline is handled", async () => {
  const sent: P[] = [];
  const answers = [reply(401, [["www-authenticate", challenge]]), reply(200)];
  await sendDigest(async (p: P) => (sent.push(p), answers[sent.length - 1]), payload({ vars: "who: bob\nsecret: s3", headers: "", auth: { type: "digest", username: "{{who}}", password: "{{secret}}" } }));
  const header = sent[1].headers.replace(/^Authorization: /, ""); // no other header, so it is the only line
  assert.equal(field(header, "username"), "bob");
  assert.equal(field(header, "response"), md5(`${md5(`bob:api:s3`)}:N1:00000001:${field(header, "cnonce")}:auth:${md5("GET:/users/1?x=1")}`));
});

test("only a Digest request that is refused with a Digest challenge is sent twice", async () => {
  const count = async (p: P, answers: R[]) => {
    let n = 0;
    const res = await sendDigest(async () => answers[n++], p);
    return { n, status: res.status };
  };
  const wanted = reply(401, [["WWW-Authenticate", challenge]]);
  assert.deepEqual(await count(payload(), [reply(200)]), { n: 1, status: 200 }); // not asked: nothing more to do
  assert.deepEqual(await count(payload(), [reply(404)]), { n: 1, status: 404 });
  assert.deepEqual(await count(payload(), [reply(401, [["WWW-Authenticate", 'Basic realm="x"']])]), { n: 1, status: 401 }); // a Basic server
  assert.deepEqual(await count(payload(), [reply(401)]), { n: 1, status: 401 }); // a 401 that doesn't say how
  assert.deepEqual(await count(payload(), [wanted, reply(401, [["WWW-Authenticate", challenge + ", stale=true"]])]), { n: 2, status: 401 }); // wrong password: shown, not retried
  assert.deepEqual(await count(payload({ auth: { type: "bearer", token: "t" } }), [wanted]), { n: 1, status: 401 }); // other auth types are not touched
  assert.deepEqual(await count(payload({ auth: undefined }), [wanted]), { n: 1, status: 401 });
});

test("an Authorization header typed under Headers wins: the request goes out once, as it is", async () => {
  const sent: P[] = [];
  const p = payload({ headers: "Accept: json\nauthorization: Bearer typed" });
  await sendDigest(async (x: P) => (sent.push(x), reply(401, [["WWW-Authenticate", challenge]])), p);
  assert.deepEqual(sent, [p]);
});

test("a browser that can't show the challenge says why, but one that can still works", async () => {
  await assert.rejects(sendDigest(async () => reply(401), payload(), true), /doesn't let a web page read its Digest challenge .* local agent/);
  // a server that does expose the header: fine even in a browser
  const answers = [reply(401, [["www-authenticate", challenge]]), reply(200)];
  let n = 0;
  assert.equal((await sendDigest(async () => answers[n++], payload(), true)).status, 200);
  // a visible Basic challenge is a plain 401 in a browser too
  assert.equal((await sendDigest(async () => reply(401, [["www-authenticate", "Basic"]]), payload(), true)).status, 401);
});

test("an engine that rejects the request is passed on, whichever of the two calls it was", async () => {
  await assert.rejects(sendDigest(async () => { throw "connection refused"; }, payload()), /connection refused/);
  let n = 0;
  await assert.rejects(sendDigest(async () => { if (n++) throw "Request cancelled."; return reply(401, [["WWW-Authenticate", challenge]]); }, payload()), /Request cancelled\./);
});

test("a Digest answer's time holds both calls, part by part", async () => {
  const t = (prepare: number, wait: number, download: number) => ({ prepare, wait, download });
  const answers = [
    { ...reply(401, [["WWW-Authenticate", challenge]], 30), timing: t(1, 20, 9) },
    { ...reply(200, [], 50), timing: t(2, 40, 8) },
  ];
  let n = 0;
  const res = await sendDigest(async () => answers[n++], payload());
  assert.deepEqual([res.ms, res.timing], [80, t(3, 60, 17)]);
});
