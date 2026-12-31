import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttp, type Server } from "node:http";
import { createHash } from "node:crypto";
import { createServer as createTcp } from "node:net";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs the real command (a subprocess, so exit codes and files are what a user gets) against a local server.
const root = join(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "play-request-cli-"));
const hits: { method: string; url: string; auth: string | null; body: string; type: string | null }[] = [];
let server: Server;
let base = "";

before(async () => {
  server = createHttp((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      hits.push({ method: req.method ?? "", url: req.url ?? "", auth: req.headers.authorization ?? null, body, type: req.headers["content-type"] ?? null });
      const json = (status: number, o: unknown) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(o)));
      const url = req.url ?? "";
      if (url === "/login") return json(200, { token: "T-123" });
      if (url === "/me") return req.headers.authorization === "Bearer T-123" ? json(200, { user: "ann" }) : json(401, { error: "no token" });
      if (url.startsWith("/user/")) return json(200, { name: decodeURIComponent(url.slice(6)) });
      if (url === "/fail") return json(500, { error: "boom" });
      if (url === "/ping") return json(200, { pong: true });
      if (url === "/redirect") return (res.writeHead(302, { location: "/ping" }), res.end());
      if (url === "/hang") return; // never answers
      if (url === "/token") {
        const ok = req.headers.authorization === "Basic " + Buffer.from("cid:sec").toString("base64") && /grant_type=client_credentials/.test(body) && /scope=read/.test(body);
        return ok ? json(200, { access_token: "OA-1", expires_in: 3600 }) : json(400, { error: "invalid_client", error_description: "bad client" });
      }
      if (url === "/secure") return req.headers.authorization === "Bearer OA-1" ? json(200, { ok: true }) : json(401, { error: "no" });
      // Digest (RFC 7616, MD5, qop=auth) for ann / pw: a 401 with a challenge, then a check of the answer, worked out here independently.
      if (url.startsWith("/digest")) {
        const header = req.headers.authorization ?? "";
        if (!header.startsWith("Digest ")) return (res.writeHead(401, { "www-authenticate": 'Digest realm="api", nonce="NONCE-1", qop="auth", opaque="OP"' }), res.end());
        const field = (name: string) => new RegExp(`${name}="?([^",]*)"?`).exec(header)?.[1] ?? "";
        const md5 = (s: string) => createHash("md5").update(s).digest("hex");
        const want = md5(`${md5("ann:api:pw")}:NONCE-1:${field("nc")}:${field("cnonce")}:auth:${md5(`${req.method}:${field("uri")}`)}`);
        const right = field("username") === "ann" && field("uri") === url && field("response") === want;
        return right ? json(200, { digest: "ok" }) : json(401, { error: "bad digest" });
      }
      json(200, { path: url });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(work, { recursive: true, force: true });
});

function cli(args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["cli/main.ts", ...args], { cwd: root, signal: AbortSignal.timeout(90_000) });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

let counter = 0;
/** A collection folder with these requests (names with / become sub-folders). */
function collection(requests: Record<string, Record<string, unknown>>): string {
  const dir = join(work, `c${++counter}`);
  for (const [name, o] of Object.entries(requests)) {
    const path = join(dir, ...name.split("/")) + ".req.json";
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, JSON.stringify({ method: "GET", url: "", headers: "", bodyType: "none", body: "", ...o }));
  }
  return dir;
}
const file = (name: string, text: string) => (writeFileSync(join(work, name), text), join(work, name));

const flow = {
  "01 Login": { method: "POST", url: "{{base}}/login", testScript: `pm.test("got token", () => pm.expect(pm.response.json().token).to.be.a("string"));\npm.environment.set("token", pm.response.json().token);\npostman.setNextRequest("03 Me");` },
  "02 Skipped": { url: "{{base}}/skipme" },
  "03 Me": { url: "{{base}}/me", headers: "Authorization: Bearer {{token}}", testScript: `pm.test("signed in", () => pm.response.to.have.status(200));` },
  "04 User": { url: "{{base}}/user/{{name}}", testScript: `pm.test("echoes the data row", () => pm.expect(pm.response.json().name).to.equal(pm.iterationData.get("name")));` },
  "05 Failing": { url: "{{base}}/fail", testScript: `pm.test("is fine", () => pm.response.to.have.status(200));` },
};
const urls = () => hits.map((h) => h.url);

test("a data-driven run: order, flow control, variables carried along, reports, exit code 1 for a failure", async () => {
  hits.length = 0;
  const dir = collection(flow);
  const env = file("env1.txt", `base: ${base}`);
  const data = file("people.csv", "name\r\nAnn\r\nBo\r\n");
  const [json, xml, exported] = ["r1.json", "r1.xml", "env1-out.txt"].map((n) => join(work, n));
  const r = await cli(["run", dir, "-e", env, "-d", data, "-r", "cli,json,junit", "--reporter-json-export", json, "--reporter-junit-export", xml, "--export-environment", exported, "--no-color"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.deepEqual(urls(), ["/login", "/me", "/user/Ann", "/fail", "/login", "/me", "/user/Bo", "/fail"]); // 02 skipped by setNextRequest, one row per iteration
  assert.equal(hits[1].auth, "Bearer T-123"); // the token set by 01's script reached 03
  assert.match(r.out, /✓ #1 01 Login {2}200 OK, \d+ B, \d+ ms\n {2}✓ got token/);
  assert.match(r.out, /✗ #1 05 Failing {2}500 Internal Server Error/);
  assert.match(r.out, /expected response to have status code 200 but got 500/);
  assert.match(r.out, /requests\s+8 total, 2 failed/);
  assert.match(r.out, /tests\s+8 total, 2 failed/);
  assert.match(r.out, /Failures\n {2}1\. #1 05 Failing: is fine: expected/);

  const report = JSON.parse(readFileSync(json, "utf8"));
  assert.deepEqual([report.summary.requests, report.summary.failedTests, report.run.endedBy, report.run.collection], [8, 2, "done", "c" + counter]);
  assert.equal(report.steps[3].ok, false);
  assert.ok(!JSON.stringify(report).includes("T-123"), "the report has no response bodies or tokens");

  const junit = readFileSync(xml, "utf8");
  assert.match(junit, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<testsuites name="c\d+" tests="8" failures="2" errors="0"/);
  assert.match(junit, /<testsuite name="05 Failing \(iteration 2\)" tests="1" failures="1" errors="0"/);
  assert.match(junit, /<failure message="expected response to have status code 200 but got 500">/);

  const after = readFileSync(exported, "utf8");
  assert.ok(after.includes("token: T-123") && after.includes(`base: ${base}`), after);
});

const status200 = `pm.test("ok", () => pm.response.to.have.status(200));`;

test("Digest auth: sent once without credentials, then again with the answer to the server's challenge", async () => {
  hits.length = 0;
  const digest = (password: string) => ({ type: "digest", username: "ann", password });
  const dir = collection({
    "01 Right": { url: "{{base}}/digest?page=2", auth: digest("pw"), testScript: status200 },
    "02 Variable": { url: "{{base}}/digest", auth: digest("{{secret}}"), testScript: status200 },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--env-var", "secret=pw", "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/digest?page=2", "/digest?page=2", "/digest", "/digest"]);
  assert.deepEqual(hits.map((h) => h.auth?.slice(0, 7) ?? null), [null, "Digest ", null, "Digest "]); // the first try carries none
  assert.match(r.out, /✓ 01 Right {2}200 OK/);
  assert.match(r.out, /tests\s+2 total, 0 failed/);

  // A wrong password is a 401 for the test to see: tried once more, not in a loop.
  hits.length = 0;
  const wrong = collection({ "01 Wrong": { url: "{{base}}/digest", auth: digest("nope"), testScript: status200 } });
  const w = await cli(["run", wrong, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(w.code, 1);
  assert.equal(hits.length, 2);
  assert.match(w.out, /expected response to have status code 200 but got 401/);
});

test("auth that is inherited comes from the nearest folder, then the collection; a folder can switch it off", async () => {
  hits.length = 0;
  const dir = collection({
    "01 Top": { url: "{{base}}/me", auth: { type: "inherit" }, testScript: status200 },
    "02 Own": { url: "{{base}}/me", auth: { type: "bearer", token: "T-123" }, testScript: status200 },
    "open/03 Public": { url: "{{base}}/ping", auth: { type: "inherit" }, testScript: status200 },
    "deep/er/04 Deep": { url: "{{base}}/me", auth: { type: "inherit" }, testScript: status200 },
  });
  const put = (folder: string, auth: unknown) => writeFileSync(join(dir, ...folder.split("/").filter(Boolean), "folder.json"), JSON.stringify({ auth }));
  put("", { type: "bearer", token: "T-123" }); // the collection
  put("open", { type: "none" }); // this folder says no auth, which beats the collection's
  put("deep", { type: "inherit" }); // passes it up
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  // a folder's own requests first, then its sub-folders by name: the top two, deep/er (through two folders that pass it up), then open
  assert.deepEqual(hits.map((h) => [h.url, h.auth]), [["/me", "Bearer T-123"], ["/me", "Bearer T-123"], ["/me", "Bearer T-123"], ["/ping", null]]);
  assert.match(r.out, /tests\s+4 total, 0 failed/);

  // A folder file that is broken fails the requests below it with a message, rather than sending them without their auth.
  hits.length = 0;
  writeFileSync(join(dir, "open", "folder.json"), "{broken");
  const broken = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(broken.code, 1);
  assert.match(broken.out, /settings of the folder "open" \(folder\.json\) aren't valid JSON/);
  assert.deepEqual(urls(), ["/me", "/me", "/me"]); // the others still ran; /ping (below the broken folder) was not sent
});

test("a Postman collection keeps the collection's auth for the requests that inherit it", async () => {
  hits.length = 0;
  const postman = file("inherit.postman.json", JSON.stringify({
    info: { name: "Inherit", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    auth: { type: "bearer", bearer: [{ key: "token", value: "T-123" }] },
    item: [
      { name: "inherits", request: { method: "GET", url: "{{base}}/me" }, event: [{ listen: "test", script: { exec: [status200] } }] },
      { name: "F", auth: { type: "noauth" }, item: [{ name: "open", request: { method: "GET", url: "{{base}}/ping" } }] },
      { name: "digest", request: { method: "GET", url: "{{base}}/digest", auth: { type: "digest", digest: [{ key: "username", value: "ann" }, { key: "password", value: "pw" }] } } },
    ],
  }));
  const r = await cli(["run", postman, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(hits.map((h) => [h.url, h.auth?.slice(0, 7) ?? null]), [["/me", "Bearer "], ["/ping", null], ["/digest", null], ["/digest", "Digest "]]);
});

test("--bail stops at the first failure; --env-var and --folder select what runs", async () => {
  hits.length = 0;
  const dir = collection(flow);
  const data = file("people2.json", JSON.stringify([{ name: "Ann" }, { name: "Bo" }]));
  let r = await cli(["run", dir, "--env-var", `base=${base}`, "-d", data, "--bail", "--no-color"]);
  assert.equal(r.code, 1);
  assert.deepEqual(urls(), ["/login", "/me", "/user/Ann", "/fail"]); // nothing after the first failure
  assert.match(r.out, /Stopped at the first failure\./);

  hits.length = 0;
  r = await cli(["run", dir, "--env-var", `base=${base}`, "--folder", "01 Login", "--folder", "03 Me", "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/login", "/me"]);
  assert.match(r.out, /requests\s+2 total, 0 failed/);
  assert.ok(!r.out.includes("#1"), "one iteration is not numbered");
});

test("--delay-request waits between requests", async () => {
  hits.length = 0;
  const dir = collection({ "a": { url: "{{base}}/ping" }, "b": { url: "{{base}}/ping" }, "c": { url: "{{base}}/ping" } });
  const started = Date.now();
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--delay-request", "400", "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(hits.length, 3);
  assert.ok(Date.now() - started >= 800, "two waits of 400 ms");
});

test("usage and file mistakes exit with 2 and say what is wrong", async () => {
  const dir = collection({ a: { url: "{{base}}/ping" } });
  const empty = join(work, "empty");
  mkdirSync(empty);
  const badData = file("bad.json", "{nope");
  const cases: [string[], RegExp][] = [
    [[], /Missing command/],
    [["walk", dir], /Unknown command "walk"/],
    [["run"], /Give the collection/],
    [["run", join(work, "nope")], /Can't find/],
    [["run", empty], /no requests/],
    [["run", dir, "--folder", "Nope"], /No request or folder named "Nope"/],
    [["run", dir, "-r", "pdf"], /Unknown reporter "pdf"/],
    [["run", dir, "-n", "0"], /--iteration-count must be a whole number/],
    [["run", dir, "--delay-request=-5"], /--delay-request must be a whole number/],
    [["run", dir, "--delay-request", "-5"], /argument is ambiguous/], // the argument parser's own message
    [["run", dir, "--env-var", "novalue"], /--env-var takes key=value/],
    [["run", dir, "-e", join(work, "missing.txt")], /Can't read the environment file/],
    [["run", dir, "-d", badData], /isn't valid JSON/],
    [["run", dir, "--bogus"], /Unknown option/],
  ];
  for (const [args, message] of cases) {
    const r = await cli(args);
    assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}${r.err}`);
    assert.match(r.err, message, args.join(" "));
  }
  assert.equal((await cli(["--help"])).code, 0);
  assert.match((await cli(["--version"])).out, /^\d+\.\d+\.\d+\n$/);
});

test("a Postman collection file runs directly, with its own variables", async () => {
  hits.length = 0;
  const exec = (line: string) => [{ listen: "test", script: { type: "text/javascript", exec: [line] } }];
  const path = file("pm.json", JSON.stringify({
    info: { name: "PM Demo", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "base", value: base }],
    item: [
      { name: "Ping", request: { method: "GET", url: "{{base}}/ping" }, event: exec(`pm.test("pong", () => pm.expect(pm.response.json().pong).to.equal(true));`) },
      { name: "Folder", item: [{ name: "Me", request: { method: "GET", header: [{ key: "Authorization", value: "Bearer T-123" }], url: "{{base}}/me" } }] },
    ],
  }));
  const r = await cli(["run", path, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^PM Demo: 2 request\(s\)\n/);
  assert.match(r.out, /✓ Ping {2}200 OK/);
  assert.match(r.out, /✓ Folder\/Me {2}200 OK/);
  // A Postman environment file works with -e, and the command-line value still wins over it.
  hits.length = 0;
  const env = file("pm-env.json", JSON.stringify({ name: "E", values: [{ key: "base", value: "http://127.0.0.1:1", enabled: true }] }));
  const xml = join(work, "pm.xml");
  assert.equal((await cli(["run", path, "-e", env, "--env-var", `base=${base}`, "-r", "cli junit", "--reporter-junit-export", xml, "--no-color"])).code, 0); // reporters: spaces work like commas
  assert.equal(hits.length, 2);
  assert.match(readFileSync(xml, "utf8"), /<testsuites name="PM Demo" tests="1" failures="0" errors="0"/);
});

test("OAuth 2.0 client credentials: the token is fetched once and reused; authorization code says why it can't", async () => {
  hits.length = 0;
  const oauth = { type: "oauth2", grant: "client_credentials", tokenUrl: "{{base}}/token", authUrl: "", clientId: "cid", clientSecret: "sec", scope: "read", clientAuth: "basic", pkce: false, redirectUri: "http://127.0.0.1:8765/callback" };
  const dir = collection({ "1 first": { url: "{{base}}/secure", auth: oauth }, "2 second": { url: "{{base}}/secure", auth: oauth } });
  let r = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/token", "/secure", "/secure"]);
  assert.ok(hits.slice(1).every((h) => h.auth === "Bearer OA-1"));

  hits.length = 0;
  const code = collection({ x: { url: "{{base}}/secure", auth: { ...oauth, grant: "authorization_code", authUrl: "{{base}}/auth" } } });
  r = await cli(["run", code, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /needs a browser sign-in/);
  assert.equal(hits.length, 0, "nothing was sent without a token");

  const wrong = collection({ x: { url: "{{base}}/secure", auth: { ...oauth, clientSecret: "wrong" } } });
  r = await cli(["run", wrong, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /invalid_client: bad client/);
});

test("scripts run in a worker: pm.sendRequest works, console output shows, a throwing script fails the run", async () => {
  hits.length = 0;
  const dir = collection({
    "1 chain": { url: "{{base}}/me", headers: "Authorization: Bearer T-123", testScript: `const r = await pm.sendRequest(pm.environment.get("base") + "/ping");\npm.test("sendRequest works", () => pm.expect(r.json().pong).to.equal(true));\nconsole.log("hello from the script");` },
    "2 broken": { url: "{{base}}/ping", testScript: `throw new Error("script blew up");` },
    "3 pre": { url: "{{base}}/ping", preScript: `pm.request.url.query.add({ key: "x", value: "1" });`, testScript: `pm.test("url changed", () => pm.expect(pm.response.json().path).to.equal("/ping?x=1"));` },
    "4 bad pre": { url: "{{base}}/ping", preScript: `nothing.here();` },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 1, r.out + r.err);
  assert.deepEqual(urls(), ["/me", "/ping", "/ping", "/ping?x=1"]); // the script's own request, then the others; a broken pre-request script sends nothing
  assert.match(r.out, /✗ 4 bad pre {2}no response[^\n]*\n {4}Pre-request script: /);
  assert.match(r.out, /✓ 1 chain/);
  assert.match(r.out, /✓ sendRequest works/);
  assert.match(r.out, /console\.log: hello from the script/);
  assert.match(r.out, /✗ 2 broken[^\n]*\n {4}Test script: script blew up/);
  assert.match(r.out, /✓ 3 pre/);
});

test("form and raw bodies are sent as their types say: urlencoded and multipart fields, XML, HTML", async () => {
  hits.length = 0;
  const dir = collection({
    "1 urlencoded": { method: "POST", url: "{{base}}/form", bodyType: "urlencoded", body: "a: 1 2\n// off: x\nb&c: {{v}}" },
    "2 multipart": { method: "POST", url: "{{base}}/form", bodyType: "formdata", body: "name: Ann\nnote: {{v}}", headers: "Content-Type: text/plain" },
    "3 xml": { method: "POST", url: "{{base}}/xml", bodyType: "xml", body: "<a/>" },
    "4 html": { method: "POST", url: "{{base}}/html", bodyType: "html", body: "<b/>" },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--env-var", "v=x y&z", "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(hits.map((h) => h.type?.split(";")[0]), ["application/x-www-form-urlencoded", "multipart/form-data", "application/xml", "text/html"]);
  assert.equal(hits[0].body, "a=1+2&b%26c=x+y%26z"); // variables filled per field, then encoded
  const boundary = hits[1].type!.match(/boundary=(.+)$/)![1];
  const part = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  assert.equal(hits[1].body, part("name", "Ann") + part("note", "x y&z") + `--${boundary}--\r\n`); // the typed text/plain did not replace the boundary
  assert.deepEqual([hits[2].body, hits[3].body], ["<a/>", "<b/>"]);

  // A Postman collection with a form body: imported as fields, the file field as a path, and run.
  hits.length = 0;
  const upload = file("upload.txt", "file line 1\nfile line 2");
  const postman = file("forms.postman.json", JSON.stringify({
    info: { name: "Forms", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "base", value: base }],
    item: [{ name: "Upload", request: { method: "POST", url: "{{base}}/form", body: { mode: "formdata", formdata: [{ key: "who", value: "Bo" }, { key: "doc", type: "file", src: upload }] } } }],
  }));
  const p = await cli(["run", postman, "--no-color"]);
  assert.equal(p.code, 0, p.out + p.err);
  assert.match(hits[0].type ?? "", /^multipart\/form-data; boundary=/);
  assert.match(hits[0].body, /name="who"\r\n\r\nBo\r\n/);
  assert.match(hits[0].body, /name="doc"; filename="upload\.txt"\r\nContent-Type: text\/plain\r\n\r\nfile line 1\nfile line 2\r\n/);
  assert.match(p.err, /1 file\(s\) in request bodies are referenced by the path they had in Postman\./);
});

test("files: a multipart file field and a binary body are read from disk and sent; a missing file fails that request only", async () => {
  hits.length = 0;
  const upload = file("report.csv", "a,b\n1,2\n");
  const dir = collection({
    "1 multipart": { method: "POST", url: "{{base}}/up", bodyType: "formdata", body: "note: hi\nreport: @{{f}}\nat: \\@bob" },
    "2 binary": { method: "PUT", url: "{{base}}/up", bodyType: "binary", body: "{{f}}" },
    "3 typed binary": { method: "PUT", url: "{{base}}/up", bodyType: "binary", body: "{{f}}", headers: "Content-Type: text/csv" },
    "4 missing": { method: "POST", url: "{{base}}/up", bodyType: "formdata", body: `x: @${join(work, "nope.csv")}` },
    "5 after": { url: "{{base}}/ping" },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--env-var", `f=${upload}`, "--no-color"]);
  assert.equal(r.code, 1, r.out + r.err);
  const boundary = hits[0].type!.match(/boundary=(.+)$/)![1];
  assert.equal(
    hits[0].body,
    `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhi\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="report"; filename="report.csv"\r\nContent-Type: text/csv\r\n\r\na,b\n1,2\n\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="at"\r\n\r\n@bob\r\n--${boundary}--\r\n`,
  );
  assert.deepEqual([hits[1].body, hits[1].type], ["a,b\n1,2\n", "application/octet-stream"]);
  assert.deepEqual([hits[2].body, hits[2].type], ["a,b\n1,2\n", "text/csv"]);
  assert.match(r.out, /✓ 1 multipart {2}200 OK/);
  assert.match(r.out, /✗ 4 missing {2}no response/);
  assert.match(r.out, /Can't read the file ".*nope\.csv"/);
  assert.match(r.out, /✓ 5 after {2}200 OK/); // the run carries on
  assert.equal(hits.length, 4, "the missing file's request was never sent");
});

test("a Postman Collection v3 folder runs directly, in its order, with its variables and an environment from a .env or YAML file", async () => {
  hits.length = 0;
  const dir = join(work, "v3");
  const put = (rel: string, text: string) => {
    const p = join(dir, ...rel.split("/"));
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, text);
  };
  put("Shop/.resources/definition.yaml", `$kind: collection\nname: Shop\nvariables:\n  base: "${base}"\n`);
  put("Shop/01 Auth/.resources/definition.yaml", "$kind: collection\nname: 01 Auth\norder: 1000\n");
  put("Shop/01 Auth/Login.request.yaml", [
    "$kind: http-request", "name: Login", "method: POST", 'url: "{{base}}/login"', "order: 1000",
    "scripts:", "  - type: afterResponse", "    code: |-",
    "      pm.test('has a token', () => pm.expect(pm.response.json().token).to.be.a('string'));",
    "      pm.environment.set('token', pm.response.json().token);", "",
  ].join("\n"));
  put("Shop/02 Me.request.yaml", [
    "$kind: http-request", "name: 02 Me", 'url: "{{base}}/me"', "order: 2000", "headers:", "  Authorization: Bearer {{token}}",
    "scripts:", "  - type: afterResponse", "    code: pm.test('signed in', () => pm.response.to.have.status(200));", "",
  ].join("\n"));
  put("Shop/03 Who.request.yaml", `$kind: http-request\nname: 03 Who\nurl: "{{base}}/user/{{who}}"\norder: 3000\nscripts:\n  - type: afterResponse\n    code: pm.test('from the environment', () => pm.expect(pm.response.json().name).to.equal('Ann'));\n`);
  put("Other/.resources/definition.yaml", "$kind: collection\nname: Other\n");
  put("Other/Ping.request.yaml", "$kind: http-request\nname: Ping\nurl: x.io\n");
  const dotenv = file("who.env", "# who\nwho=Ann\n");
  const yamlEnv = file("who.environment.yaml", "name: Who\nvalues:\n  - key: who\n    value: Ann\n    enabled: true\n");

  const r = await cli(["run", join(dir, "Shop"), "-e", dotenv, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/login", "/me", "/user/Ann"]); // in the order the files say, 01 Auth first
  assert.match(r.out, /✓ 01 Auth\/Login {2}200 OK/);
  assert.match(r.out, /requests {2}3 total, 0 failed/);

  hits.length = 0;
  const again = await cli(["run", join(dir, "Shop"), "-e", yamlEnv, "--no-color"]);
  assert.equal(again.code, 0, again.out + again.err);
  assert.deepEqual(urls(), ["/login", "/me", "/user/Ann"]);

  // A folder with two collections asks for one; a folder of this app's own request files is still its own format.
  const both = await cli(["run", dir, "--no-color"]);
  assert.equal(both.code, 2);
  assert.match(both.err, /holds 2 collections \(Other, Shop\)\. Pass the folder of one of them\./);
});

test("request settings: a redirect is followed or shown, and a slow server times out after the request's own timeout", async () => {
  hits.length = 0;
  const dir = collection({
    "01 Followed": { url: "{{base}}/redirect" },
    "02 Shown": { url: "{{base}}/redirect", settings: { followRedirects: false } },
    "03 Slow": { url: "{{base}}/hang", settings: { timeoutSecs: 1 } },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /✓ 01 Followed {2}200 OK/);
  assert.match(r.out, /✓ 02 Shown {2}302 Found/);
  assert.match(r.out, /✗ 03 Slow {2}no response/);
  assert.match(r.out, /took longer than 1 s and was stopped/);
  assert.deepEqual(urls(), ["/redirect", "/ping", "/redirect", "/hang"]); // the first was followed, the second was not
});

test("a connection failure is a failed request with the cause, not a crash", async () => {
  const closed = await new Promise<number>((resolve) => {
    const s = createTcp().listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
  const dir = collection({ a: { url: `http://127.0.0.1:${closed}/` }, b: { url: "{{base}}/ping" }, c: { url: "http://" } });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--no-color"]);
  assert.equal(r.code, 1);
  assert.match(r.out, /✗ a {2}no response/);
  assert.match(r.out, /ECONNREFUSED/);
  assert.match(r.out, /✓ b {2}200 OK/); // the run carries on
  assert.match(r.out, /Invalid URL "http:\/\/"/);
});

test("variables come from the environment, then the folders and the collection, then the globals; scripts change each in its own", async () => {
  hits.length = 0;
  const dir = collection({
    "01 Top": { url: "{{base}}/user/{{who}}", testScript: `pm.globals.set("seen", "top"); pm.collectionVariables.set("count", "1");` },
    "shop/02 Shop": { url: "{{base}}/user/{{who}}-{{seen}}-{{count}}-{{agent}}" },
  });
  writeFileSync(join(dir, "folder.json"), JSON.stringify({ variables: ["who: collection", "agent: col"] }));
  writeFileSync(join(dir, "shop", "folder.json"), JSON.stringify({ variables: ["who: shop"] }));
  const globals = file("globals.txt", "agent: global\nseen: no");
  const exported = join(work, "globals-out.txt");
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "-g", globals, "--export-globals", exported, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  // 01: the collection's "who"; 02: its folder's, the global the script before set, the collection variable it added, and the collection's agent over the global one
  assert.deepEqual(urls(), ["/user/collection", "/user/shop-top-1-col"]);
  assert.equal(readFileSync(exported, "utf8"), "agent: global\nseen: top\n");
  // A run from the command line leaves the collection's files as they were.
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "folder.json"), "utf8")), { variables: ["who: collection", "agent: col"] });

  // The environment comes before the collection's variables.
  hits.length = 0;
  const env = file("env-who.txt", `base: ${base}\nwho: env`);
  await cli(["run", dir, "-e", env, "--folder", "01 Top", "--no-color"]);
  assert.deepEqual(urls(), ["/user/env"]);
});

test("a Postman collection's own variables are there together with an environment", async () => {
  hits.length = 0;
  const postman = file("vars.postman.json", JSON.stringify({
    info: { name: "Vars", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    variable: [{ key: "path", value: "from-collection" }, { key: "who", value: "collection" }],
    item: [{ name: "one", request: { method: "GET", url: "{{base}}/user/{{path}}-{{who}}" } }],
  }));
  const env = file("vars-env.txt", `base: ${base}\nwho: env`);
  const r = await cli(["run", postman, "-e", env, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/user/from-collection-env"]);
});

test("lint names what would fail without sending anything", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-lint-"));
  try {
    writeFileSync(join(dir, "good.req.json"), JSON.stringify({ url: "http://x", bodyType: "json", body: '{"a": {{n}}}', testScript: "await 1;" }));
    assert.deepEqual([(await cli(["lint", dir])).code], [0]);
    writeFileSync(join(dir, "bad.req.json"), JSON.stringify({ url: "", bodyType: "json", body: "{", preScript: "if (" }));
    const { code, out } = await cli(["lint", dir]);
    assert.equal(code, 1);
    for (const what of [/bad: no URL/, /bad: the JSON body/, /bad: the pre-request script/, /2 request\(s\), 3 problem/]) assert.match(out, what);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("request sends one request and fails on an error status", async () => {
  const server = createHttp((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => res.writeHead(req.url === "/no" ? 404 : 200).end(`${req.method} ${req.headers["x-a"]} ${body}`));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const sent = await cli(["request", "{{base}}/yes", "--env-var", `base=${url}`, "-H", "x-a: 1", "--body", "hi"]);
    assert.deepEqual([sent.code, sent.out], [0, "POST 1 hi"]);
    assert.equal((await cli(["request", `${url}/no`])).code, 1);
  } finally {
    server.close();
  }
});

test("a script's runRequest reaches any request of the collection, also with --folder", async () => {
  hits.length = 0;
  const dir = collection({
    "auth/Login": { url: "{{base}}/login", testScript: `pm.environment.set("token", pm.response.json().token);` },
    "api/Me": {
      url: "{{base}}/me",
      headers: "Authorization: Bearer {{token}}",
      preScript: `const res = await pm.execution.runRequest("Login"); pm.test("login answered", () => pm.expect(res.code).to.equal(200));`,
      testScript: `pm.test("signed in", () => pm.response.to.have.status(200));`,
    },
  });
  const r = await cli(["run", dir, "--env-var", `base=${base}`, "--folder", "api", "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.deepEqual(urls(), ["/login", "/me"]);
  assert.match(r.out, /✓ login answered/);
});

test("a v3 collection whose definition has no name, as Postman desktop writes it, is called after its folder", async () => {
  const dir = join(work, "v3-unnamed", "My Shop");
  mkdirSync(join(dir, ".resources"), { recursive: true });
  writeFileSync(join(dir, ".resources", "definition.yaml"), "$kind: collection\n");
  writeFileSync(join(dir, "Ping.request.yaml"), `$kind: http-request\nmethod: GET\nurl: "${base}/ping"\n`);
  const r = await cli(["run", dir, "--no-color"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /^My Shop: 1 request/);
});

test("NTLM answers the challenge on the connection it came on", async () => {
  const challenge = Buffer.alloc(52);
  challenge.write("NTLMSSP\0", 0, "latin1");
  challenge.writeUInt32LE(2, 8);
  challenge.writeUInt16LE(4, 40);
  challenge.writeUInt32LE(48, 44);
  const negotiated = new WeakSet<object>();
  const server = createHttp((req, res) => {
    const m = Buffer.from((req.headers.authorization ?? "").replace(/^NTLM /, ""), "base64");
    if (m.length > 8 && m[8] === 3 && negotiated.has(req.socket)) return res.end("in");
    if (m.length > 8 && m[8] === 1) negotiated.add(req.socket);
    res.writeHead(401, m[8] === 1 ? { "www-authenticate": `NTLM ${challenge.toString("base64")}` } : {}).end("no");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  try {
    const r = await cli(["run", collection({ Who: { url, auth: { type: "ntlm", username: "ann", password: "pw", domain: "", workstation: "" }, testScript: `pm.test("in", () => pm.response.to.have.status(200));` } }), "--no-color"]);
    assert.equal(r.code, 0, r.out + r.err);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("request fills dynamic variables in the URL, headers, body and environment values, as run does", async () => {
  hits.length = 0;
  const r = await cli(["request", `${base}/echo?q={{$guid}}`, "-H", "Authorization: {{id}}", "--env-var", "id={{$guid}}", "--body", '{"n":{{$randomInt}}}']);
  assert.equal(r.code, 0, r.err);
  assert.match(hits[0].url, /^\/echo\?q=[0-9a-f-]{36}$/);
  assert.match(hits[0].auth ?? "", /^[0-9a-f-]{36}$/);
  assert.match(hits[0].body, /^\{"n":\d+\}$/);
  assert.equal(hits[0].type, "application/json");
});
