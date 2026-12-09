import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCurl } from "./curl.ts";

const NONE = { type: "none" };

test("bash: quotes, headers, JSON body", () => {
  const { request, notes } = parseCurl(
    `curl -X POST 'https://api.example.com/users?x=1' -H 'Content-Type: application/json' -H "Accept: */*" -d '{"name":"it'\\''s"}'`,
  );
  assert.deepEqual(request, {
    method: "POST",
    url: "https://api.example.com/users?x=1",
    headers: "Content-Type: application/json\nAccept: */*",
    bodyType: "json",
    body: `{"name":"it's"}`,
    auth: NONE,
  });
  assert.deepEqual(notes, []);
});

test("bash: line continuations, implicit POST, repeated -d, default form content type", () => {
  const { request } = parseCurl("curl https://x.io/a \\\n  -d a=1 \\\r\n  -d b=2");
  assert.deepEqual([request.method, request.url, request.body, request.bodyType], ["POST", "https://x.io/a", "a=1&b=2", "text"]);
  assert.equal(request.headers, "Content-Type: application/x-www-form-urlencoded");
});

test("bash: combined short flags, attached values, silent flags make no notes", () => {
  const { request, notes } = parseCurl("curl -sSL -XPUT -H'X-A:  1' --compressed https://x.io");
  assert.deepEqual([request.method, request.url, request.headers], ["PUT", "https://x.io", "X-A: 1"]);
  assert.deepEqual(notes, []);
});

test("auth, cookies, user agent, referer, empty headers", () => {
  const a = parseCurl("curl -u 'me:p:w' -A 'agent/1' -e https://r.io -b 'a=1; b=2' -H 'Gone:' https://x.io").request;
  assert.deepEqual(a.auth, { type: "basic", username: "me", password: "p:w" });
  assert.equal(a.headers, "User-Agent: agent/1\nReferer: https://r.io\nCookie: a=1; b=2");
  assert.deepEqual(parseCurl("curl --oauth2-bearer tok https://x.io").request.auth, { type: "bearer", token: "tok" });
  assert.deepEqual(parseCurl("curl -u nopass https://x.io").request.auth, { type: "basic", username: "nopass", password: "" });
});

test("-G moves data into the query; --data-urlencode encodes; -I is HEAD", () => {
  const g = parseCurl("curl -G https://x.io/s --data-urlencode 'q=a b&c' --data-urlencode '=x y' -d lang=en").request;
  assert.deepEqual([g.method, g.url, g.body, g.bodyType], ["GET", "https://x.io/s?q=a%20b%26c&x%20y&lang=en", "", "none"]);
  assert.equal(parseCurl("curl -G 'https://x.io/s?a=1' -d b=2").request.url, "https://x.io/s?a=1&b=2");
  assert.equal(parseCurl("curl -I https://x.io").request.method, "HEAD");
});

test("--json sets body, content type, accept and POST", () => {
  const { request } = parseCurl(`curl --json '{"a":1}' https://x.io`);
  assert.deepEqual([request.method, request.bodyType, request.body], ["POST", "json", '{"a":1}']);
  assert.equal(request.headers, "Content-Type: application/json\nAccept: application/json");
});

test("bash $'...' quoting as copied from Chrome", () => {
  const { request } = parseCurl(`curl 'https://x.io' --data-raw $'{"a":"line1\\nline2","u":"\\u00e9\\x21","q":"it\\'s"}'`);
  assert.equal(request.body, `{"a":"line1\nline2","u":"é!","q":"it's"}`);
});

test("Windows cmd format as copied from Chrome", () => {
  const { request, notes } = parseCurl(
    [
      'curl ^"https://api.example.com/v1/items?x=1^" ^',
      '  -H ^"accept: application/json^" ^',
      '  -H ^"content-type: application/json^" ^',
      '  --data-raw ^"^{^\\^"name^\\^":^\\^"a b^\\^",^\\^"n^\\^":1^}^" ^',
      "  --compressed",
    ].join("\r\n"),
  );
  assert.equal(request.url, "https://api.example.com/v1/items?x=1");
  assert.equal(request.headers, "accept: application/json\ncontent-type: application/json");
  assert.deepEqual([request.method, request.bodyType], ["POST", "json"]);
  assert.equal(request.body, '{"name":"a b","n":1}');
  assert.deepEqual(notes, []);
});

test("Windows quoting follows the C runtime: backslashes only matter before a quote", () => {
  // After caret removal: -d "C:\\path" -d "say \"hi\"" -> C:\\path and say "hi"
  const { request } = parseCurl('curl ^"https://x.io^" -d ^"C:\\\\path^" -d ^"say \\^"hi\\^"^"');
  assert.equal(request.body, 'C:\\\\path&say "hi"');
});

test("things that can't be imported are reported, not silently dropped", () => {
  const f = parseCurl("curl -F 'file=@a.png' -k --proxy http://p:1 https://x.io");
  assert.equal(f.request.method, "POST");
  assert.equal(f.request.body, "");
  assert.deepEqual(f.notes, ["Multipart form data (-F) isn't supported yet, so the body was left empty.", "Ignored (no equivalent yet): --insecure, --proxy."]);
  const d = parseCurl("curl -d @body.json -d x=1 https://x.io");
  assert.equal(d.request.body, "x=1");
  assert.match(d.notes[0], /reading from a file/);
});

test("URL is found even after unknown options and pipes", () => {
  assert.equal(parseCurl("curl https://x.io/a | jq .").request.url, "https://x.io/a");
  assert.equal(parseCurl("curl --some-unknown value https://x.io/b").request.url, "https://x.io/b");
  assert.equal(parseCurl("curl --url x.io/c").request.url, "x.io/c");
  assert.equal(parseCurl("curl.exe localhost:3000/d").request.url, "localhost:3000/d");
});

test("clear errors", () => {
  assert.throws(() => parseCurl("wget https://x.io"), /doesn't start with curl/);
  assert.throws(() => parseCurl("curl -H 'a: b"), /unclosed/);
  assert.throws(() => parseCurl("curl -X"), /needs a value/);
  assert.throws(() => parseCurl("curl -s -L"), /no URL/);
  assert.throws(() => parseCurl(""), /doesn't start with curl/);
});
