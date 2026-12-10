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

test("-k and --max-time become request settings; without them there are none", () => {
  const r = parseCurl("curl -k --max-time 2.5 https://self-signed.test/x");
  assert.deepEqual(r.request.settings, { verifySsl: false, timeoutSecs: 3 }); // fractions round up, never shorter
  assert.deepEqual(r.notes, []); // nothing is "ignored" any more
  assert.deepEqual(parseCurl("curl -m0 --insecure https://x.test").request.settings, { verifySsl: false, timeoutSecs: 0 });
  assert.ok(!("settings" in parseCurl("curl https://x.test").request));
  const bad = parseCurl("curl --max-time soon https://x.test");
  assert.ok(!("settings" in bad.request));
  assert.match(bad.notes[0], /--max-time soon: not a number of seconds/);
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

test("-F fields become a multipart form body, a file as `name: @path`; what can't be kept is reported", () => {
  // --form-string never reads a file, so its value that starts with @ is escaped as text.
  const m = parseCurl("curl -F name=Ann -F 'note=hello world' --form-string 'raw=@not-a-file' -F 'j={}' https://x.io/up");
  assert.deepEqual([m.request.method, m.request.bodyType, m.request.body], ["POST", "formdata", "name: Ann\nnote: hello world\nraw: \\@not-a-file\nj: {}"]);
  assert.equal(m.request.headers, ""); // the multipart Content-Type, with its boundary, is set when the request is sent
  assert.deepEqual(m.notes, []);

  const files = parseCurl("curl -F 'doc=@/tmp/a.pdf;type=application/pdf;filename=x.pdf' -F 'photo=@C:\\pics\\me.png' -F 'a=1;type=text/plain' https://x.io");
  assert.deepEqual([files.request.bodyType, files.request.body], ["formdata", "doc: @/tmp/a.pdf\nphoto: @C:\\pics\\me.png\na: 1"]);
  assert.deepEqual(files.notes, ["A content type or file name on a -F field (;type=, ;filename=) isn't supported yet, so it was dropped."]);

  const odd = parseCurl("curl -F 'txt=<b.txt' -F 'x:y=2' -F novalue -F '//c=3' https://x.io");
  assert.deepEqual([odd.request.bodyType, odd.request.body], ["none", ""]);
  assert.deepEqual(odd.notes, [
    "-F txt: reading the value from a file (<path) isn't supported yet, so that field was left out.",
    "-F x:y: a field name can't contain a colon, start with //, or span lines, so it was left out.",
    "-F novalue: expected name=value, so it was left out.",
    "-F //c: a field name can't contain a colon, start with //, or span lines, so it was left out.",
  ]);

  const f = parseCurl("curl -F 'file=@a.png' -k --proxy http://p:1 https://x.io");
  assert.deepEqual([f.request.method, f.request.bodyType, f.request.body], ["POST", "formdata", "file: @a.png"]);
  assert.deepEqual(f.notes, ["Ignored (no equivalent yet): --proxy."]); // -k is a setting now
  assert.deepEqual(f.request.settings, { verifySsl: false });
  assert.match(parseCurl("curl -d a=1 -F b=2 https://x.io").notes[0], /Both -d and -F were given/);
});

test("--data-binary @file sends the file as the body, as curl does with the urlencoded content type unless a header says otherwise", () => {
  const b = parseCurl("curl --data-binary @/data/blob.bin https://x.io/up");
  assert.deepEqual([b.request.method, b.request.bodyType, b.request.body, b.request.headers], ["POST", "binary", "/data/blob.bin", "Content-Type: application/x-www-form-urlencoded"]);
  assert.deepEqual(b.notes, []);
  assert.equal(parseCurl("curl -H 'Content-Type: image/png' -X PUT --data-binary @a.png https://x.io").request.headers, "Content-Type: image/png");
  // Not alone: curl would join them, this can't, so the file is left out and it says so.
  const both = parseCurl("curl -d a=1 --data-binary @a.bin https://x.io");
  assert.deepEqual([both.request.bodyType, both.request.body], ["text", "a=1"]);
  assert.deepEqual(both.notes, ["--data-binary @file was left out because other body options were given."]);
  // Text given with --data-binary is just data.
  assert.equal(parseCurl("curl --data-binary 'x=1' https://x.io").request.body, "x=1");
});

test("things that can't be imported are reported, not silently dropped", () => {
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

test("--digest turns --user into Digest auth, and does nothing without one", () => {
  assert.deepEqual(parseCurl("curl --digest -u ann:p:w https://x.io/a").request.auth, { type: "digest", username: "ann", password: "p:w" });
  assert.deepEqual(parseCurl("curl -u ann:pw --digest https://x.io/a").request.auth, { type: "digest", username: "ann", password: "pw" }); // either order
  assert.deepEqual(parseCurl("curl --digest -u ann https://x.io/a").request.auth, { type: "digest", username: "ann", password: "" });
  const lone = parseCurl("curl --digest https://x.io/a");
  assert.deepEqual(lone.request.auth, { type: "none" });
  assert.deepEqual(lone.notes, ["--digest only does something with --user name:password, so it was left out."]);
  assert.deepEqual(parseCurl("curl -u ann:pw https://x.io/a").request.auth, { type: "basic", username: "ann", password: "pw" }); // Basic as before
  assert.deepEqual(parseCurl("curl --digest -u ann:pw https://x.io/a").notes, []); // and it is no longer an ignored option
});
