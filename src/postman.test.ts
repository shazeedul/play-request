import { test } from "node:test";
import assert from "node:assert/strict";
import { fileSafe, parsePostman, type Imported } from "./postman.ts";

const collection = (c: object) => {
  const r = parsePostman(JSON.stringify({ info: { name: "API" }, ...c }));
  assert.equal(r.kind, "collection");
  return r as Extract<Imported, { kind: "collection" }>;
};
/** The notes, without the one about order (the fixtures here are in no particular order; that note has its own test). */
const notesOf = (r: { notes: string[] }) => r.notes.filter((n) => !n.startsWith("Postman runs these requests in its own order"));
const bearer = (token: string) => ({ type: "bearer", bearer: [{ key: "token", value: token, type: "string" }] });

test("fileSafe makes names the collection folder accepts", () => {
  assert.equal(fileSafe("Get /users: all?"), "Get -users- all-");
  assert.equal(fileSafe("  ..hidden.. "), "hidden");
  assert.equal(fileSafe("???"), "---");
  assert.equal(fileSafe(""), "Untitled");
  assert.equal(fileSafe("CON"), "CON_");
  assert.equal(fileSafe("nul.txt"), "nul.txt_");
  assert.equal(fileSafe("console"), "console");
  assert.equal(fileSafe("x".repeat(200)).length, 80);
});

test("folders, names, methods, urls, headers and variables", () => {
  const r = collection({
    variable: [{ key: "baseUrl", value: "https://x.io" }, { key: "off", value: "1", disabled: true }],
    item: [
      { name: "Users", item: [
        { name: "Get user", request: { method: "get", url: { raw: "{{baseUrl}}/users/:id?a=1", variable: [{ key: "id", value: "42" }] },
          header: [{ key: "Accept", value: "application/json" }, { key: "X-Off", value: "1", disabled: true }] } },
        { name: "Get user", request: { method: "GET", url: "{{baseUrl}}/dup" } },
        { name: "Deep", item: [{ name: "a/b", request: { method: "DELETE", url: "{{baseUrl}}/x" } }] },
      ] },
      { name: "CON", request: { url: { protocol: "https", host: ["api", "x", "io"], port: "8443", path: ["v1", { value: "items" }],
        query: [{ key: "q", value: "1" }, { key: "skip", value: "2", disabled: true }] } } },
      { name: "String request", request: "http://old.example/x" },
    ],
  });
  assert.deepEqual(r.requests.map((q) => q.path), ["Users/Get user", "Users/Get user (2)", "Users/Deep/a-b", "CON_", "String request"]);
  const [get, dup, del, built, str] = r.requests.map((q) => q.file);
  assert.deepEqual([get.method, get.url, get.pathVars], ["GET", "{{baseUrl}}/users/:id?a=1", { id: "42" }]);
  assert.equal(get.headers, "Accept: application/json\n// X-Off: 1");
  assert.equal(dup.url, "{{baseUrl}}/dup");
  assert.equal(del.method, "DELETE");
  assert.deepEqual([built.method, built.url], ["GET", "https://api.x.io:8443/v1/items?q=1"]);
  assert.equal(str.url, "http://old.example/x");
  assert.equal(r.env, null); // the collection's own variables are a scope of their own now, not an environment
  assert.deepEqual(r.folders?.[0], { path: "", auth: { type: "none" }, variables: "baseUrl: https://x.io\n// off: 1" });
  assert.deepEqual(notesOf(r), []);
});

test("auth: the collection and a folder keep theirs for the requests that inherit, own wins, v2.0 object form, unsupported reported", () => {
  const r = collection({
    auth: bearer("root"),
    item: [
      { name: "inherits", request: { url: "x" } },
      { name: "F", auth: { type: "basic", basic: { username: "u", password: "p" } }, item: [
        { name: "folder basic", request: { url: "x" } },
        { name: "own key", request: { url: "x", auth: { type: "apikey", apikey: [{ key: "key", value: "k" }, { key: "value", value: "v" }, { key: "in", value: "query" }] } } },
        { name: "explicit none", request: { url: "x", auth: { type: "noauth" } } },
        { name: "oauth", request: { url: "x", auth: { type: "oauth2", oauth2: [{ key: "grant_type", value: "password_credentials" }] } } },
        { name: "says inherit", request: { url: "x", auth: { type: "inherit" } } },
        { name: "G", auth: { type: "inherit" }, item: [{ name: "deep", request: { url: "x" } }] },
      ] },
    ],
  });
  const auth = Object.fromEntries(r.requests.map((q) => [q.path, q.file.auth]));
  // A request that sets nothing (or says inherit) inherits: the auth is where it was set, not copied into each request.
  assert.deepEqual(auth["inherits"], { type: "inherit" });
  assert.deepEqual(auth["F/folder basic"], { type: "inherit" });
  assert.deepEqual(auth["F/says inherit"], { type: "inherit" });
  assert.deepEqual(auth["F/G/deep"], { type: "inherit" });
  assert.deepEqual(auth["F/own key"], { type: "apiKey", key: "k", value: "v", in: "query" });
  assert.deepEqual(auth["F/explicit none"], { type: "none" });
  assert.deepEqual(auth["F/oauth"], { type: "none" });
  // The collection (path "") and each folder that sets auth keep it; a folder that says inherit has nothing to keep.
  assert.deepEqual(r.folders, [{ path: "", auth: { type: "bearer", token: "root" } }, { path: "F", auth: { type: "basic", username: "u", password: "p" } }]);
  assert.deepEqual(notesOf(r), ['1 request(s) use "oauth2 (password_credentials)" auth, which is not supported yet, so they have no auth.']);
});

test("a collection with no auth says so, so requests that inherit don't pick up what the folder they are imported into has", () => {
  const r = collection({ item: [{ name: "plain", request: { url: "x" } }] });
  assert.deepEqual(r.requests[0].file.auth, { type: "inherit" });
  assert.deepEqual(r.folders, [{ path: "", auth: { type: "none" } }]);
  // auth this app can't do at the collection or a folder: the requests that inherit it are counted, and it comes out as none
  const odd = collection({ auth: { type: "awsv4", awsv4: [] }, item: [{ name: "a", request: { url: "x" } }, { name: "b", request: { url: "x" } }] });
  assert.deepEqual(odd.folders, [{ path: "", auth: { type: "none" } }]);
  assert.deepEqual(notesOf(odd), ['2 request(s) use "awsv4" auth, which is not supported yet, so they have no auth.']);
});

test("Digest auth is imported with its user name and password; what the server's challenge says is not", () => {
  const digest = (attrs: Record<string, string>) => ({ type: "digest", digest: Object.entries(attrs).map(([key, value]) => ({ key, value })) });
  const r = collection({
    item: [
      { name: "plain", request: { url: "x", auth: digest({ username: "ann", password: "{{pw}}", algorithm: "MD5", qop: "auth" }) } },
      { name: "with realm", request: { url: "x", auth: digest({ username: "bob", password: "p", realm: "api", nonce: "n1" }) } },
      { name: "blank", request: { url: "x", auth: { type: "digest" } } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file.auth]));
  assert.deepEqual(f["plain"], { type: "digest", username: "ann", password: "{{pw}}" });
  assert.deepEqual(f["with realm"], { type: "digest", username: "bob", password: "p" });
  assert.deepEqual(f["blank"], { type: "digest", username: "", password: "" });
  assert.deepEqual(notesOf(r), ["Digest auth takes the realm, nonce and opaque value from the server's challenge, so any set in Postman were left out."]);
});

test("protocolProfileBehavior becomes request settings: inherited like auth, the nearest one wins, the rest is left", () => {
  const get = (name: string, extra: object = {}) => ({ name, request: { method: "GET", url: `http://x/${name}` }, ...extra });
  const r = collection({
    protocolProfileBehavior: { strictSSL: false },
    item: [
      get("A"),
      {
        name: "F",
        protocolProfileBehavior: { followRedirects: false },
        item: [get("B"), get("C", { protocolProfileBehavior: { strictSSL: true, maxRedirects: 3, disableBodyPruning: true, followRedirects: "no" } })],
      },
    ],
  });
  const settings = Object.fromEntries(r.requests.map((q) => [q.path, q.file.settings]));
  assert.deepEqual(settings, {
    A: { verifySsl: false },
    "F/B": { verifySsl: false, followRedirects: false },
    "F/C": { verifySsl: true, followRedirects: false }, // a value of the wrong type is ignored, the inherited one stays
  });
  // Nothing set anywhere: no settings in the file at all (so it gets the defaults).
  const plain = collection({ item: [get("A")] }).requests[0].file;
  assert.ok(!("settings" in plain));
});

test("OAuth 2.0 settings are imported for client credentials and authorization code", () => {
  const oauth2 = (attrs: Record<string, string>) => ({ type: "oauth2", oauth2: Object.entries(attrs).map(([key, value]) => ({ key, value })) });
  const r = collection({
    item: [
      { name: "cc", request: { url: "x", auth: oauth2({ grant_type: "client_credentials", accessTokenUrl: "https://a.io/token", clientId: "id", clientSecret: "{{secret}}", scope: "read", client_authentication: "body" }) } },
      { name: "code", request: { url: "x", auth: oauth2({ grant_type: "authorization_code", authUrl: "https://a.io/auth", accessTokenUrl: "https://a.io/token", clientId: "id", redirect_uri: "https://oauth.pstmn.io/v1/callback", client_authentication: "header", addTokenTo: "queryParams" }) } },
      { name: "pkce", request: { url: "x", auth: oauth2({ grant_type: "authorization_code_with_pkce", authUrl: "https://a.io/auth", accessTokenUrl: "https://a.io/token", clientId: "id" }) } },
      { name: "pasted", request: { url: "x", auth: oauth2({ accessToken: "tok-1", addTokenTo: "header" }) } },
      { name: "implicit", request: { url: "x", auth: oauth2({ grant_type: "implicit" }) } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file.auth]));
  assert.deepEqual(f["cc"], {
    type: "oauth2", grant: "client_credentials", tokenUrl: "https://a.io/token", authUrl: "", clientId: "id", clientSecret: "{{secret}}", scope: "read",
    clientAuth: "body", pkce: false, redirectUri: "http://127.0.0.1:8765/callback",
  });
  assert.deepEqual([f["code"].type === "oauth2" && f["code"].grant, f["code"].type === "oauth2" && f["code"].pkce, f["code"].type === "oauth2" && f["code"].clientAuth], ["authorization_code", false, "basic"]);
  assert.equal(f["code"].type === "oauth2" && f["code"].redirectUri, "http://127.0.0.1:8765/callback"); // Postman's hosted callback is replaced
  assert.equal(f["pkce"].type === "oauth2" && f["pkce"].pkce, true);
  assert.deepEqual(f["pasted"], { type: "bearer", token: "tok-1" });
  assert.deepEqual(f["implicit"], { type: "none" });
  assert.deepEqual(notesOf(r), [
    '1 request(s) use "oauth2 (implicit)" auth, which is not supported yet, so they have no auth.',
    "OAuth 2.0 requests that add the token to the query string send it as an Authorization header instead.",
    "The OAuth 2.0 callback URL was set to http://127.0.0.1:8765/callback; register that with your provider.",
  ]);
});

test("bodies: raw languages, forms as editable lines (what can't fit is counted), unsupported modes reported, scripts counted", () => {
  const raw = (body: string, language?: string) => ({ mode: "raw", raw: body, ...(language ? { options: { raw: { language } } } : {}) });
  const r = collection({
    item: [
      { name: "json", request: { url: "x", body: raw('{"a":1}', "json") } },
      { name: "text", request: { url: "x", body: raw("hello") } },
      { name: "xml", request: { url: "x", body: raw("<a/>", "xml") } },
      { name: "html", request: { url: "x", body: raw("<b/>", "html") } },
      { name: "js", request: { url: "x", body: raw("1", "javascript") } },
      { name: "yaml", request: { url: "x", body: raw("a: 1", "yaml") } },
      { name: "xml typed header", request: { url: "x", header: [{ key: "content-type", value: "text/xml" }], body: raw("<a/>", "xml") } },
      { name: "empty", request: { url: "x", body: raw("") } },
      {
        name: "form",
        request: { url: "x", body: { mode: "urlencoded", urlencoded: [{ key: "a b", value: "{{v}}&x" }, { key: "off", value: "1", disabled: true }, { key: "c:d", value: "1" }, { key: "multi", value: "x\ny" }] } },
      },
      { name: "multipart", event: [{ listen: "prerequest", script: { exec: ["", "  "] } }], request: { url: "x", body: { mode: "formdata", formdata: [] } } },
      {
        name: "fields",
        request: {
          url: "x",
          body: { mode: "formdata", formdata: [{ key: "name", value: "Ann", type: "text" }, { key: "doc", type: "file", src: "a.pdf" }, { key: "off", value: "1", disabled: true }, { key: "j", value: "{}", contentType: "application/json" }, { key: "//x", value: "1" }] },
        },
      },
      { name: "gql", request: { url: "x", body: { mode: "graphql", graphql: { query: "{a}" } } } },
      { name: "gql2", event: [{ listen: "test", script: { exec: ["x"] } }], request: { url: "x", body: { mode: "graphql" } } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file]));
  assert.deepEqual([f["json"].bodyType, f["json"].body, f["json"].headers], ["json", '{"a":1}', ""]);
  assert.deepEqual([f["text"].bodyType, f["text"].headers], ["text", ""]);
  // The body type decides the Content-Type now, so no header is added for these; one that Postman had is kept.
  assert.deepEqual([f["xml"].bodyType, f["xml"].headers, f["html"].bodyType, f["js"].bodyType, f["yaml"].bodyType], ["xml", "", "html", "javascript", "text"]);
  assert.deepEqual([f["xml typed header"].bodyType, f["xml typed header"].headers], ["xml", "content-type: text/xml"]);
  assert.equal(f["empty"].bodyType, "none");
  // A form is `name: value` lines: variables untouched, a disabled field commented out, a line break turned into a space.
  assert.deepEqual([f["form"].bodyType, f["form"].body, f["form"].headers], ["urlencoded", "a b: {{v}}&x\n// off: 1\nmulti: x y", ""]);
  assert.deepEqual([f["fields"].bodyType, f["fields"].body], ["formdata", "name: Ann\ndoc: @a.pdf\n// off: 1\nj: {}"]);
  assert.deepEqual([f["multipart"].bodyType, f["gql"].body], ["none", ""]); // no fields, no body
  assert.deepEqual([f["gql2"].testScript, f["multipart"].preScript], ["x", ""]); // blank lines are no script
  assert.deepEqual(notesOf(r), [
    "1 request(s) have scripts, which run when you press Send. Read scripts from files you don't trust first.",
    '2 request(s) have a "graphql" body, which is not supported yet, so the body was left empty.',
    "1 file(s) in request bodies are referenced by the path they had in Postman. Check that each is at that path on this computer (the desktop app and the command line read them; a browser can't).",
    "2 form field(s) were left out: a field name can't contain a colon, start with //, or span lines.",
    "1 form field(s) had a line break in the value turned into a space.",
    "1 form field(s) had their own Content-Type dropped.",
  ]);
});

test("files: a file field is `name: @path` (one line per file), a binary body is its path, and a text value starting with @ is escaped in a multipart form only", () => {
  const r = collection({
    item: [
      {
        name: "upload",
        request: {
          url: "x",
          body: {
            mode: "formdata",
            formdata: [
              { key: "photo", type: "file", src: "C:\\pics\\me.png" },
              { key: "many", type: "file", src: ["/a/1.txt", "/a/2.txt"] },
              { key: "off", type: "file", src: "/a/off.txt", disabled: true },
              { key: "empty", type: "file", src: null },
              { key: "none", type: "file" },
              { key: "handle", value: "@bob", type: "text" },
            ],
          },
        },
      },
      { name: "binary", request: { url: "x", body: { mode: "file", file: { src: "/data/blob.bin" } } } },
      { name: "binary without a file", request: { url: "x", body: { mode: "file", file: {} } } },
      { name: "urlencoded", request: { url: "x", body: { mode: "urlencoded", urlencoded: [{ key: "handle", value: "@bob" }] } } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file]));
  assert.deepEqual([f["upload"].bodyType, f["upload"].body], ["formdata", "photo: @C:\\pics\\me.png\nmany: @/a/1.txt\nmany: @/a/2.txt\n// off: @/a/off.txt\nhandle: \\@bob"]);
  assert.deepEqual([f["binary"].bodyType, f["binary"].body], ["binary", "/data/blob.bin"]);
  assert.deepEqual([f["binary without a file"].bodyType, f["binary without a file"].body], ["none", ""]);
  assert.deepEqual([f["urlencoded"].bodyType, f["urlencoded"].body], ["urlencoded", "handle: @bob"]);
  assert.deepEqual(notesOf(r), [
    "1 request(s) have a binary body with no file chosen, so the body was left empty.",
    "5 file(s) in request bodies are referenced by the path they had in Postman. Check that each is at that path on this computer (the desktop app and the command line read them; a browser can't).",
    "2 form field(s) were left out: a file field with no file chosen.",
  ]);
});

test("request-level scripts are imported as written, and a request with only one script above it just has that script", () => {
  const script = (listen: string, exec: string[] | string) => ({ listen, script: { type: "text/javascript", exec } });
  const r = collection({
    event: [script("test", ["// collection level"])],
    item: [
      { name: "F", event: [script("prerequest", ["// folder level"])], item: [
        { name: "both", event: [script("prerequest", ["const a = 1;", "pm.environment.set('a', a);"]), script("test", "pm.test('x', () => {});")], request: { url: "x" } },
      ] },
      { name: "plain", request: { url: "x" } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file]));
  // plain: the collection's test script is the only one that applies to it, so it is copied as it is.
  assert.deepEqual([f["plain"].preScript, f["plain"].testScript], ["", "// collection level"]);
  assert.deepEqual(
    [f["F/both"].preScript, f["F/both"].testScript],
    [
      '// folder "F"\n{\n// folder level\n}\n\n// this request\n{\nconst a = 1;\npm.environment.set(\'a\', a);\n}',
      '// collection "API"\n{\n// collection level\n}\n\n// this request\n{\npm.test(\'x\', () => {});\n}',
    ],
  );
  assert.deepEqual(notesOf(r), [
    "2 request(s) have scripts, which run when you press Send. Read scripts from files you don't trust first.",
    "2 request(s) got the script of their folder or collection added to their own, in the order Postman runs them (collection, then folder, then request). Each copy stands alone: editing one changes only that request.",
  ]);
  assert.equal(notesOf(collection({ item: [{ name: "alone", event: [script("test", "x")], request: { url: "x" } }] })).some((n) => n.includes("got the script")), false);
});

test("inherited scripts run collection, then folder, then sub-folder, then request, each on its own, before and after", () => {
  const script = (listen: string, code: string) => ({ listen, script: { exec: [code] } });
  const both = (who: string) => [script("prerequest", `const who = "${who}"; log("before " + who);`), script("test", `const who = "${who}"; log("after " + who);`)];
  const r = collection({
    event: both("collection"),
    item: [
      { name: "Outer", event: both("outer"), item: [
        { name: "Inner", event: both("inner"), item: [{ name: "deep", event: both("request"), request: { url: "x" } }] },
        { name: "shallow", request: { url: "x" } },
      ] },
      { name: "top", request: { url: "x" } },
    ],
  });
  const f = Object.fromEntries(r.requests.map((q) => [q.path, q.file]));
  // Run the copies for real: every script declares the same `const`, which only works because each is in its own block.
  const ran = (code: string) => {
    const log: string[] = [];
    new Function("log", code)((s: string) => log.push(s));
    return log;
  };
  assert.deepEqual(ran(f["Outer/Inner/deep"].preScript), ["before collection", "before outer", "before inner", "before request"]);
  assert.deepEqual(ran(f["Outer/Inner/deep"].testScript), ["after collection", "after outer", "after inner", "after request"]);
  assert.deepEqual(ran(f["Outer/shallow"].preScript), ["before collection", "before outer"]);
  assert.deepEqual(ran(f["top"].testScript), ["after collection"]); // only the collection's applies
  // A folder with no script of its own adds nothing, and a script that is only blank lines is no script.
  const blank = collection({ event: [script("test", "  \n ")], item: [{ name: "F", item: [{ name: "r", request: { url: "x" } }] }] });
  assert.deepEqual([blank.requests[0].file.preScript, blank.requests[0].file.testScript], ["", ""]);
  assert.deepEqual(notesOf(blank), []);
});

test("saved examples are imported with their request and response", () => {
  const r = collection({
    item: [
      { name: "Get user", request: { method: "GET", url: "{{base}}/users/1" }, response: [
        { name: "Found", originalRequest: { method: "get", url: { raw: "{{base}}/users/1" } }, code: 200, status: "OK",
          header: [{ key: "Content-Type", value: "application/json" }, { key: "X-Multi", value: "a\nb" }, { key: "", value: "dropped" }], body: '{"id":1}' },
        { name: "Missing", originalRequest: { method: "POST", url: "{{base}}/users", body: { mode: "raw", raw: '{"n":1}', options: { raw: { language: "json" } } } }, code: 404, status: "Not Found", body: "nope" },
        { originalRequest: {}, status: "OK" },
        "junk",
      ] },
      { name: "Plain", request: { url: "x" } },
    ],
  });
  const [withExamples, plain] = r.requests.map((q) => q.file);
  assert.deepEqual(withExamples.examples, [
    { name: "Found", savedAt: "", request: { method: "GET", url: "{{base}}/users/1", bodyType: "none", body: "" },
      response: { status: 200, statusText: "OK", headers: [["Content-Type", "application/json"], ["X-Multi", "a b"]], body: '{"id":1}' } },
    { name: "Missing", savedAt: "", request: { method: "POST", url: "{{base}}/users", bodyType: "json", body: '{"n":1}' },
      response: { status: 404, statusText: "Not Found", headers: [], body: "nope" } },
    { name: "Example", savedAt: "", request: { method: "GET", url: "", bodyType: "none", body: "" }, response: { status: 200, statusText: "OK", headers: [], body: "" } },
  ]);
  assert.deepEqual(plain.examples, []);
  assert.deepEqual(notesOf(r), ["3 saved example(s) were imported with their requests (Examples tab)."]);
});

test("environment files, API wrapper, and clear errors", () => {
  const env = parsePostman(JSON.stringify({ id: "1", name: "Prod", values: [{ key: "host", value: "a:b", enabled: true }, { key: "old", value: "x", enabled: false }, { key: "", value: "skip" }] }));
  assert.deepEqual(env, { kind: "environment", env: { name: "Prod", vars: "host: a:b\n// old: x" } });

  const wrapped = parsePostman(JSON.stringify({ collection: { info: { name: "W" }, item: [{ name: "r", request: { url: "x" } }] } }));
  assert.equal(wrapped.kind === "collection" && wrapped.name, "W");

  assert.throws(() => parsePostman("{nope"), /not a JSON file/);
  assert.throws(() => parsePostman('{"name":"v1","order":[],"requests":[]}'), /v1 collection/);
  assert.throws(() => parsePostman('{"hello":1}'), /not a Postman/);
  assert.throws(() => parsePostman("[]"), /not a Postman/);
});

test("collection variables that came with no value are named, so a request doesn't quietly go nowhere", () => {
  const r = collection({
    variable: [{ key: "local", value: "" }, { key: "server" }, { key: "set", value: "x" }, { key: "off", value: "", disabled: true }, { key: null, value: "", disabled: true }],
    item: [{ name: "a", request: { url: "{{local}}/a" } }],
  });
  assert.deepEqual(r.folders?.[0].variables, "local: \nserver: \nset: x\n// off: ");
  assert.deepEqual(notesOf(r), ["Collection variables with no value in the file: local, server. Postman exports a variable's initial value and keeps the current one to itself, so set them in Collection variables (or in an environment) before sending."]);
  assert.deepEqual(notesOf(collection({ variable: [{ key: "a", value: "1" }], item: [] })), []);
});
