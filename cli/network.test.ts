import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { bypasses, readVia } from "./network.ts";
import { send } from "./send.ts";

const get = (url: string) => ({ method: "GET", url, headers: "", bodyType: "none", body: "", vars: "", auth: { type: "none" as const } });
const listen = (s: net.Server) => new Promise<number>((done) => s.listen(0, "127.0.0.1", () => done((s.address() as net.AddressInfo).port)));
const close = (s: net.Server) => new Promise((done) => ((s as http.Server).closeAllConnections?.(), s.close(done)));

test("no-proxy takes hosts, domains, addresses, ranges and *", () => {
  const list = "localhost, .shop.test,10.0.0.0/8,::1";
  for (const host of ["localhost", "api.shop.test", "shop.test", "10.1.2.3", "[::1]"]) assert.ok(bypasses(host, list), host);
  for (const host of ["notshop.test", "11.0.0.1", "example.com"]) assert.ok(!bypasses(host, list), host);
  assert.ok(bypasses("anything", "*"));
});

test("a wrong proxy address or a missing file is a usage error", () => {
  assert.throws(() => readVia({ proxy: "ftp://x:1" }), /--proxy takes http:\/\/, socks5:\/\/ or socks5h:\/\//);
  assert.throws(() => readVia({ "ssl-extra-ca-certs": "no-such.pem" }), /Can't read .*no-such\.pem/);
  assert.equal(readVia({}), undefined);
});

test("an HTTP request goes through an HTTP proxy, with its password, and compressed answers are unpacked", async () => {
  const seen: string[] = [];
  const proxy = http.createServer((q, r) => {
    seen.push(`${q.method} ${q.url} ${q.headers.host} ${q.headers["proxy-authorization"]}`);
    r.writeHead(200, { "content-encoding": "gzip", "set-cookie": ["a=1", "b=2"] }).end(gzipSync("via proxy"));
  });
  const port = await listen(proxy);
  const res = await send(get("http://api.shop.test/x?q=1"), readVia({ proxy: `http://me:p%40ss@127.0.0.1:${port}` }));
  assert.equal(res.body, "via proxy");
  assert.deepEqual(res.headers.filter(([k]) => k === "set-cookie").map(([, v]) => v), ["a=1", "b=2"]);
  assert.deepEqual(seen, [`GET http://api.shop.test/x?q=1 api.shop.test Basic ${Buffer.from("me:p@ss").toString("base64")}`]);
  await close(proxy);
});

test("a SOCKS5 proxy connects by name, and a refusing proxy is explained", async () => {
  const target = http.createServer((q, r) => r.end(`${q.method} ${q.url} ${q.headers.host}`));
  const port = await listen(target);
  let asked = "";
  const socks = net.createServer((client) => {
    client.once("data", () => {
      client.write(Buffer.from([5, 0]));
      client.once("data", (m) => {
        asked = m.subarray(5, 5 + m[4]).toString();
        const up = net.connect(port, "127.0.0.1", () => {
          client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          client.pipe(up).pipe(client);
        });
        client.on("close", () => up.destroy());
      });
    });
  });
  const socksPort = await listen(socks);
  const res = await send(get("http://api.shop.test/y"), readVia({ proxy: `socks5h://127.0.0.1:${socksPort}` }));
  assert.equal(res.body, "GET /y api.shop.test");
  assert.equal(asked, "api.shop.test");

  const refusing = http.createServer().on("connect", (_q, socket) => socket.end("HTTP/1.1 407 Proxy Authentication Required\r\n\r\n"));
  const refusingPort = await listen(refusing);
  await assert.rejects(send(get("https://api.shop.test/"), readVia({ proxy: `http://127.0.0.1:${refusingPort}` })), /The proxy refused the connection: 407/);
  await Promise.all([close(socks), close(target), close(refusing)]);
});

const dir = mkdtempSync(join(tmpdir(), "pr-certs-"));
const at = (name: string) => join(dir, name);
let openssl = true;
try {
  const run = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  const key = ["-newkey", "rsa:2048", "-nodes"];
  run("req", "-x509", ...key, "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=Test CA", "-addext", "basicConstraints=critical,CA:TRUE");
  for (const [name, ext] of [["server", "subjectAltName=IP:127.0.0.1,DNS:localhost"], ["client", "extendedKeyUsage=clientAuth"]]) {
    run("req", ...key, "-keyout", `${name}.key`, "-out", `${name}.csr`, "-subj", `/CN=${name}`, "-addext", ext);
    run("x509", "-req", "-in", `${name}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-days", "1", "-copy_extensions", "copy", "-out", `${name}.pem`);
  }
} catch {
  openssl = false;
}
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));

test("an extra CA and a client certificate reach a server that demands them, directly and through a proxy", { skip: !openssl && "openssl is needed to make test certificates" }, async () => {
  const server = https.createServer(
    { key: readFileSync(at("server.key")), cert: readFileSync(at("server.pem")), ca: readFileSync(at("ca.pem")), requestCert: true, rejectUnauthorized: true },
    (q, r) => r.end((q.socket as import("node:tls").TLSSocket).getPeerCertificate().subject.CN),
  );
  const port = await listen(server);
  const url = `https://127.0.0.1:${port}/`;
  const certs = { "ssl-extra-ca-certs": at("ca.pem"), "ssl-client-cert": at("client.pem"), "ssl-client-key": at("client.key") };
  assert.equal((await send(get(url), readVia(certs))).body, "client");
  await assert.rejects(send(get(url), readVia({ "ssl-client-cert": at("client.pem"), "ssl-client-key": at("client.key") })), /certificate/i);

  const tunnels: string[] = [];
  let closed: Promise<unknown> | undefined;
  const proxy = http.createServer().on("connect", (q, client) => {
    tunnels.push(q.url!);
    closed = new Promise((done) => client.on("close", done));
    // Forwarded by hand, not piped: a pipe stops reading once the server side ends, and the hang-up would go unseen.
    const up = net.connect(port, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      client.on("data", (d) => up.writable && up.write(d)).on("end", () => (up.end(), client.end()));
      up.on("data", (d) => client.writable && client.write(d));
    });
    up.on("error", () => {});
    client.on("error", () => up.destroy()).on("close", () => up.destroy());
  });
  const proxyPort = await listen(proxy);
  assert.equal((await send(get(url), readVia({ ...certs, proxy: `http://127.0.0.1:${proxyPort}`, "no-proxy": "" }))).body, "client");
  assert.deepEqual(tunnels, [`127.0.0.1:${port}`]);
  await closed; // the command closes the tunnel it opened
  await Promise.all([close(server), close(proxy)]);
});
