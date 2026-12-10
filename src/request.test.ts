import { test } from "node:test";
import assert from "node:assert/strict";
import { mimeFor } from "./mime.ts";
import { filesIn, prepareRequest, scriptPayload, type Payload } from "./request.ts";

// Mirrors the tests in src-tauri/src/http.rs, so the Rust and TypeScript builders are held to the same cases.
const req = (o: Partial<Payload> = {}): Payload => ({ method: "GET", url: "x.io", headers: "", bodyType: "none", body: "", vars: "", ...o });
const header = (p: ReturnType<typeof prepareRequest>, name: string) => p.headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

test("variables fill the URL, headers and body; the first definition wins; unknown names stay; no scheme means http", () => {
  const p = prepareRequest(req({ method: "POST", url: "{{host}}/p?a=1&q={{missing}}", headers: "x-custom: {{a}}", bodyType: "json", body: '{"a":"{{v}}"}', vars: "host: api.example.com\nv: 7\nv: 8\na: 1" }));
  assert.equal(p.method, "POST");
  assert.equal(p.url, "http://api.example.com/p?a=1&q={{missing}}"); // an unknown name stays as typed (a query string keeps braces)
  assert.equal(p.body, '{"a":"7"}');
  assert.equal(header(p, "Content-Type"), "application/json");
  assert.equal(header(p, "x-custom"), "1");
  assert.equal(prepareRequest(req({ url: "HTTPS://Secure.io/a" })).url, "https://secure.io/a"); // an existing scheme is kept
});

test("no body means no body and no content type, and the URL gets a path", () => {
  const p = prepareRequest(req());
  assert.deepEqual([p.url, p.body, p.headers.length], ["http://x.io/", null, 0]);
  assert.equal(prepareRequest(req({ method: "POST", bodyType: "text", body: "hi" })).headers[0][1], "text/plain");
  assert.equal(prepareRequest(req({ method: "POST", bodyType: "json", body: "" })).body, ""); // an empty body is still a body
});

test("a typed Content-Type wins over the default", () => {
  const p = prepareRequest(req({ method: "POST", headers: "content-type: application/xml", bodyType: "text", body: "<a/>" }));
  assert.deepEqual(p.headers.filter(([k]) => k.toLowerCase() === "content-type"), [["content-type", "application/xml"]]);
});

test("bearer, basic and API key auth", () => {
  const authed = (auth: unknown, extra: Partial<Payload> = {}) => prepareRequest(req({ auth, ...extra }));
  assert.equal(header(authed({ type: "bearer", token: "{{t}}" }, { vars: "t: abc" }), "authorization"), "Bearer abc");
  assert.equal(header(authed({ type: "basic", username: "user", password: "pass" }), "authorization"), "Basic dXNlcjpwYXNz");
  assert.equal(header(authed({ type: "basic", username: "ü", password: "p" }), "authorization"), "Basic " + Buffer.from("ü:p").toString("base64")); // UTF-8, not Latin-1
  assert.equal(header(authed({ type: "apiKey", key: "X-Api-Key", value: "k1", in: "header" }), "x-api-key"), "k1");
  const q = authed({ type: "apiKey", key: "key", value: "v 1", in: "query" }, { url: "x.io/p?a=1" });
  assert.equal(q.url, "http://x.io/p?a=1&key=v+1"); // appended after the existing query
  assert.equal(header(q, "authorization"), undefined);
});

test("a typed header wins, blank credentials are skipped, and none/oauth2/old files add nothing", () => {
  const typed = prepareRequest(req({ headers: "Authorization: manual", auth: { type: "bearer", token: "abc" } }));
  assert.deepEqual(typed.headers, [["Authorization", "manual"]]);
  const key = prepareRequest(req({ headers: "x-api-key: mine", auth: { type: "apiKey", key: "X-API-KEY", value: "k", in: "header" } }));
  assert.deepEqual(key.headers, [["x-api-key", "mine"]]);
  for (const blank of [
    { type: "bearer", token: "" },
    { type: "basic", username: "", password: "" },
    { type: "apiKey", key: "", value: "v", in: "header" },
    { type: "apiKey", key: "", value: "v", in: "query" },
    { type: "none" },
    { type: "oauth2", grant: "client_credentials", tokenUrl: "https://x/t", clientId: "c", clientSecret: "s" },
    {},
    undefined,
    null,
  ]) {
    const p = prepareRequest(req({ url: "x.io/x", auth: blank }));
    assert.deepEqual([p.url, p.headers.length], ["http://x.io/x", 0], JSON.stringify(blank));
  }
});

test("problems are reported plainly", () => {
  assert.throws(() => prepareRequest(req({ url: "http://" })), /^Error: Invalid URL "http:\/\/"/);
  assert.throws(() => prepareRequest(req({ url: "http://exa mple.com" })), /Invalid URL/);
  assert.throws(() => prepareRequest(req({ method: "GE T" })), /Invalid method "GE T"/);
  assert.throws(() => prepareRequest(req({ auth: { type: "mystery" } })), /Unsupported auth type "mystery"/);
});

test("digest and inherit add nothing themselves: the challenge isn't known yet, and the folder's auth has been put in already", () => {
  for (const auth of [{ type: "digest", username: "ann", password: "pw" }, { type: "inherit" }]) {
    assert.deepEqual(prepareRequest(req({ auth })).headers, [], auth.type);
  }
});

// The three tests below repeat the inputs and expected strings of the Rust tests in src-tauri/src/http.rs, which build the
// same bodies for the desktop app. If one side changes, the other must.
test("raw bodies get their content type unless one is typed (same cases as http.rs)", () => {
  for (const [kind, expected] of [["json", "application/json"], ["text", "text/plain"], ["xml", "application/xml"], ["html", "text/html"], ["javascript", "application/javascript"], ["anything else", "text/plain"]]) {
    const p = prepareRequest(req({ method: "POST", bodyType: kind, body: "<a/>" }));
    assert.equal(header(p, "content-type"), expected, kind);
    assert.equal(p.body, "<a/>");
  }
  const typed = prepareRequest(req({ method: "POST", headers: "content-type: application/soap+xml", bodyType: "xml", body: "<a/>" }));
  assert.deepEqual(typed.headers, [["content-type", "application/soap+xml"]]);
});

test("urlencoded body: fields are filled, then encoded (same vector as http.rs)", () => {
  const body = "a: 1 2\n// off: x\nb&c: x=y\nuni: é ~*\nvar: {{v}}\n{{k}}: z\na: again\nempty:";
  const p = prepareRequest(req({ method: "POST", bodyType: "urlencoded", body, vars: "v: a&b+c\nk: key" }));
  assert.equal(p.body, "a=1+2&b%26c=x%3Dy&uni=%C3%A9+%7E*&var=a%26b%2Bc&key=z&a=again&empty=");
  assert.equal(header(p, "content-type"), "application/x-www-form-urlencoded");
  assert.equal(prepareRequest(req({ method: "POST", bodyType: "urlencoded", body: "// nothing\n" })).body, ""); // no fields: an empty form
  assert.equal(header(prepareRequest(req({ method: "POST", headers: "Content-Type: text/plain", bodyType: "urlencoded", body: "a: 1" })), "content-type"), "text/plain");
});

test("multipart body: a part per field, its own content type, a fresh boundary (same vector as http.rs)", () => {
  const body = 'name: Ann\nnote: line {{v}}\n// off: x\n"q": say "hi"\n';
  const p = prepareRequest(req({ method: "POST", headers: "Content-Type: text/plain\nX-A: 1", bodyType: "formdata", body, vars: "v: 1" }));
  const contentType = header(p, "content-type")!;
  const b = contentType.replace("multipart/form-data; boundary=", "");
  assert.ok(contentType.startsWith("multipart/form-data; boundary=----PlayRequestBoundary") && b.length === 39, b);
  const part = (name: string, value: string) => `--${b}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
  assert.equal(p.body, part("name", "Ann") + part("note", "line 1") + part("%22q%22", 'say "hi"') + `--${b}--\r\n`);
  assert.equal(p.headers.filter(([k]) => k.toLowerCase() === "content-type").length, 1); // the typed one is replaced
  assert.equal(header(p, "x-a"), "1");
  const again = prepareRequest(req({ method: "POST", bodyType: "formdata", body: "" }));
  const b2 = header(again, "content-type")!.replace("multipart/form-data; boundary=", "");
  assert.notEqual(b2, b);
  assert.equal(again.body, `--${b2}--\r\n`); // no fields is still a valid, empty multipart body
});

// The same inputs and expected bytes as the file tests in http.rs: the two builders must agree.
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x2d, 0x2d, 0x65, 0x6e, 0x64]); // \x89PNG\r\n\x1a\n\x00\xff--end
const disk: Record<string, Uint8Array> = { "/d/pic.PNG": PNG, "/d/blob.bin": Uint8Array.from([0, 1, 2, 0xfe, 0xff]) };
const readFile = (path: string) => {
  if (!(path in disk)) throw new Error(`Can't read the file "${path}": no such file`);
  return disk[path];
};
const bytesOf = (...chunks: (string | Uint8Array)[]) => Uint8Array.from(chunks.flatMap((c) => (typeof c === "string" ? [...new TextEncoder().encode(c)] : [...c])));

test("multipart files: a file part with its name and media type, text parts as before, \\@ for a literal @ (same bytes as http.rs)", () => {
  const form = req({ method: "POST", bodyType: "formdata", vars: "dir: /d", body: 'note: hello\nphoto: @{{dir}}/pic.PNG\nat: \\@bob\n"q": @{{dir}}/pic.PNG' });
  const p = prepareRequest(form, readFile);
  const b = header(p, "content-type")!.replace("multipart/form-data; boundary=", "");
  assert.deepEqual(
    p.bytes,
    bytesOf(
      `--${b}\r\nContent-Disposition: form-data; name="note"\r\n\r\nhello\r\n`,
      `--${b}\r\nContent-Disposition: form-data; name="photo"; filename="pic.PNG"\r\nContent-Type: image/png\r\n\r\n`, PNG,
      `\r\n--${b}\r\nContent-Disposition: form-data; name="at"\r\n\r\n@bob\r\n`,
      `--${b}\r\nContent-Disposition: form-data; name="%22q%22"; filename="pic.PNG"\r\nContent-Type: image/png\r\n\r\n`, PNG,
      `\r\n--${b}--\r\n`,
    ),
  );
  // Without a way to read files, nothing is read: `body` stands in for each file, with the same boundary.
  const snippet = prepareRequest(form);
  assert.equal(snippet.bytes, undefined);
  assert.match(snippet.body!, /name="photo"; filename="pic\.PNG"\r\nContent-Type: image\/png\r\n\r\n<file: \/d\/pic\.PNG>\r\n/);
  assert.ok(p.body!.includes("<file: /d/pic.PNG>") && !p.body!.includes("PNG\r\n\x1a"), "the stand-in is text, whatever the file holds");
  assert.ok(p.body!.includes(`--${b}--`), "and it has the same boundary as the bytes");
  // A form with no file has no bytes of its own, even when files could be read.
  assert.equal(prepareRequest(req({ bodyType: "formdata", body: "a: 1" }), readFile).bytes, undefined);
  // urlencoded forms never treat @ as a file.
  assert.equal(prepareRequest(req({ bodyType: "urlencoded", body: "a: @b" }), readFile).body, "a=%40b");
});

test("a binary body is the file as it is, with octet-stream unless a Content-Type is typed (same as http.rs)", () => {
  const p = prepareRequest(req({ method: "POST", bodyType: "binary", body: " {{f}} ", vars: "f: /d/blob.bin" }), readFile);
  assert.deepEqual(p.bytes, disk["/d/blob.bin"]);
  assert.equal(header(p, "content-type"), "application/octet-stream");
  assert.equal(p.body, "<file: /d/blob.bin>");
  assert.equal(header(prepareRequest(req({ bodyType: "binary", body: "/d/blob.bin", headers: "Content-Type: image/png" }), readFile), "content-type"), "image/png");
  assert.equal(prepareRequest(req({ bodyType: "binary", body: "/d/blob.bin" })).bytes, undefined);
});

test("file problems are plain messages; filesIn lists the paths a request would send", () => {
  assert.throws(() => prepareRequest(req({ bodyType: "formdata", body: "f: @/d/gone.png" }), readFile), /^Error: Can't read the file "\/d\/gone\.png"/);
  assert.throws(() => prepareRequest(req({ bodyType: "formdata", body: "f: @  " })), /The file field "f" has no file/);
  assert.throws(() => prepareRequest(req({ bodyType: "binary", body: "   " })), /Choose a file for the Binary body\./);
  assert.deepEqual(filesIn(req({ bodyType: "formdata", body: "a: 1\nf: @{{d}}/x.png\ng: \\@no\nh: @", vars: "d: /d" })), ["/d/x.png"]);
  assert.deepEqual(filesIn(req({ bodyType: "binary", body: " /d/blob.bin " })), ["/d/blob.bin"]);
  assert.deepEqual(filesIn(req({ bodyType: "json", body: "@x" })), []);
  assert.deepEqual(filesIn(req({ bodyType: "binary", body: "" })), []);
});

test("media types come from the extension (same table as http.rs)", () => {
  for (const [file, mime] of [["a.png", "image/png"], ["A.JPG", "image/jpeg"], ["x.jpeg", "image/jpeg"], ["doc.pdf", "application/pdf"], ["data.csv", "text/csv"], ["page.htm", "text/html"], ["pack.tar.gz", "application/octet-stream"], ["README", "application/octet-stream"], [".png", "image/png"]]) {
    assert.equal(mimeFor(file), mime, file);
  }
});

test("scriptPayload: pm.sendRequest goes out as a text body with its headers on one line each, and no auth", () => {
  const p = scriptPayload({ method: "POST", url: "{{base}}/x", headers: [["A", "1\n2"], ["B", "3"]], body: "hi" }, "base: http://h");
  assert.deepEqual([p.method, p.url, p.headers, p.bodyType, p.body, p.auth], ["POST", "{{base}}/x", "A: 1 2\nB: 3", "text", "hi", { type: "none" }]);
  assert.equal(p.vars, "base: http://h");
  assert.equal(scriptPayload({ method: "GET", url: "x", headers: [], body: null }, "").bodyType, "none");
  assert.equal(prepareRequest(p).url, "http://h/x"); // and it prepares like any other request
});
