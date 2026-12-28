import { test } from "node:test";
import assert from "node:assert/strict";
import { isV3File, parseCollectionFolder, type SourceFile } from "./postmanV3.ts";
import { type Imported } from "./postman.ts";

// The files are shaped like a real export of Postman's Native Git format (collection and folder `.resources/definition.yaml`,
// `*.request.yaml` with `$kind: http-request`, sparse `order`, scripts inline, `*.environment.yaml`).
const f = (path: string, text: string): SourceFile => ({ path, text });
type Collection = Extract<Imported, { kind: "collection" }>;
const collections = (r: Imported[]) => r.filter((x): x is Collection => x.kind === "collection");

const ORDER_NOTE = "Postman runs these requests in its own order, which isn't kept: here they run by name, each folder's own requests first and then its sub-folders. Put numbers at the start of names (01 Login) to control the order.";
const API = "postman/collections/Shop API";
const files: SourceFile[] = [
  f(`${API}/.resources/definition.yaml`, `
$kind: collection
name: Shop API
description: The shop.
variables:
  baseUrl: https://shop.test
  token: ""
auth:
  type: bearer
  credentials:
    - key: token
      value: "{{token}}"
scripts:
  - type: http:afterResponse
    language: text/javascript
    code: |-
      pm.test('fast', () => {});
`),
  f(`${API}/02 Orders/.resources/definition.yaml`, `
$kind: collection
name: 02 Orders
order: 2000
scripts:
  - type: http:beforeRequest
    code: console.log(1)
`),
  f(`${API}/01 Auth/.resources/definition.yaml`, `
$kind: collection
name: 01 Auth
order: 1000
auth:
  type: noauth
`),
  f(`${API}/01 Auth/Login.request.yaml`, `
$kind: http-request
name: Login
method: POST
url: "{{baseUrl}}/login"
order: 1000
headers:
  Content-Type: application/json
  X-Trace: abc
body:
  type: json
  content: |-
    {
      "user": "{{user}}",
      "ttl": {{ttl}}
    }
scripts:
  - type: beforeRequest
    language: text/javascript
    code: |-
      console.log('before');
  - type: afterResponse
    language: text/javascript
    code: |-
      pm.test('ok', () => pm.response.to.have.status(200));
      pm.collectionVariables.set('token', pm.response.json().token);
  - type: afterResponse
    code: pm.test('second', () => {});
`),
  f(`${API}/02 Orders/List orders.request.yaml`, `
$kind: http-request
name: List orders
method: get
url: "{{baseUrl}}/orders?page=1&old=1"
order: 1000
queryParams:
  - key: page
    value: "2"
  - key: sort
    value: name
  - key: debug
    value: "1"
    disabled: true
headers:
  - key: Accept
    value: application/json
  - key: X-Off
    value: "1"
    disabled: true
settings:
  followRedirects: false
  strictSSL: false
  maxRedirects: 3
  disableCookies: true
`),
  f(`${API}/02 Orders/Get order.request.yaml`, `
$kind: http-request
name: Get order
method: GET
url: "{{baseUrl}}/orders/:id/items/:missing"
order: 2000
pathVariables:
  - key: id
    value: "42"
  - key: missing
    value: ""
auth:
  type: inherit
`),
  f(`${API}/02 Orders/Upload.request.yaml`, `
$kind: http-request
name: Upload
method: POST
url: "{{baseUrl}}/upload"
order: 3000
body:
  type: formdata
  content:
    - type: text
      key: note
      value: hi
    - type: file
      key: photo
      src: /pics/me.png
    - type: file
      key: many
      src:
        - /a/1.txt
        - /a/2.txt
    - type: file
      key: nothing
`),
  f(`${API}/02 Orders/Blob.request.yaml`, `
$kind: http-request
name: Blob
method: PUT
url: "{{baseUrl}}/blob"
order: 4000
auth:
  type: basic
  credentials:
    - key: username
      value: ann
    - key: password
      value: pw
body:
  type: file
  content:
    src: /data/blob.bin
`),
  f(`${API}/02 Orders/Q.request.yaml`, `
$kind: graphql-request
name: Q
url: "{{baseUrl}}/graphql"
`),
  f(`${API}/02 Orders/Digest.request.yaml`, `
$kind: http-request
name: Digest
url: "{{baseUrl}}/d"
order: 5000
auth:
  type: digest
  credentials: []
body:
  type: graphql
  content:
    query: "{ a }"
`),
  f(`${API}/02 Orders/List orders.resources/examples/ok.yaml`, `
$kind: http-example
name: Two orders
request:
  method: GET
  url: "{{baseUrl}}/orders"
response:
  statusCode: 200
  statusText: OK
  headers:
    - key: Content-Type
      value: application/json
  body:
    type: json
    content: '[{"id":1},{"id":2}]'
`),
  f(`${API}/02 Orders/List orders.resources/scripts/helper.js`, "// something kept beside a request"),
  f(`postman/environments/shop.environment.yaml`, `
name: Shop - Local
values:
  - key: baseUrl
    value: http://localhost:3000
    enabled: true
  - key: debug
    value: "1"
    enabled: false
`),
  f(`postman/globals/workspace.globals.yaml`, `
name: Globals
values: []
`),
  f(`postman/README.md`, "# not part of it"),
  f(`.postman/resources.yaml`, "workspace:\n  id: x\n"),
];

test("a collection folder: folders in order, requests with their fields, names that are file names", () => {
  const r = parseCollectionFolder(files);
  const [shop] = collections(r);
  assert.equal(collections(r).length, 1);
  assert.equal(shop.name, "Shop API");
  // Each folder's requests in `order`, folders in `order` too (01 Auth before 02 Orders), as paths the app can store.
  assert.deepEqual(shop.requests.map((q) => q.path), ["01 Auth/Login", "02 Orders/List orders", "02 Orders/Get order", "02 Orders/Upload", "02 Orders/Blob", "02 Orders/Digest"]);
  const by = Object.fromEntries(shop.requests.map((q) => [q.path, q.file]));

  const login = by["01 Auth/Login"];
  assert.deepEqual([login.method, login.url, login.bodyType], ["POST", "{{baseUrl}}/login", "json"]);
  assert.equal(login.headers, "Content-Type: application/json\nX-Trace: abc"); // a map of headers
  assert.equal(login.body, '{\n  "user": "{{user}}",\n  "ttl": {{ttl}}\n}'); // the template stays as written, variables and all
  assert.equal(login.preScript, "console.log('before');"); // nothing above it runs before the request
  // Only its own script: the collection's and the folder's stay on them (see `folders` below).
  assert.equal(login.testScript, ["pm.test('ok', () => pm.response.to.have.status(200));", "pm.collectionVariables.set('token', pm.response.json().token);", "pm.test('second', () => {});"].join("\n"));
  assert.deepEqual(login.auth, { type: "inherit" }); // it sets none of its own; its folder says noauth (see `folders` below), which beats the collection's bearer

  const list = by["02 Orders/List orders"];
  assert.equal(list.method, "GET");
  assert.equal(list.url, "{{baseUrl}}/orders?page=2&sort=name"); // the query string is rebuilt from queryParams, a disabled one dropped
  assert.equal(list.headers, "Accept: application/json\n// X-Off: 1"); // a list of headers, a disabled one commented out
  assert.deepEqual(list.settings, { followRedirects: false, verifySsl: false });
  assert.deepEqual(list.auth, { type: "inherit" }); // the collection's bearer reaches it through its folder, which sets none
  assert.deepEqual([list.preScript, list.testScript], ["", ""]);
  assert.equal(list.examples?.length, 1);
  assert.deepEqual(list.examples?.[0], {
    name: "Two orders", savedAt: "", request: { method: "GET", url: "{{baseUrl}}/orders", bodyType: "none", body: "" },
    response: { status: 200, statusText: "OK", headers: [["Content-Type", "application/json"]], body: '[{"id":1},{"id":2}]' },
  });

  const get = by["02 Orders/Get order"];
  assert.deepEqual([get.url, get.pathVars], ["{{baseUrl}}/orders/:id/items/:missing", { id: "42" }]); // kept beside the URL
  assert.deepEqual(get.auth, { type: "inherit" }); // saying `inherit` is the same as saying nothing
  assert.ok(!("settings" in get));

  const blob = by["02 Orders/Blob"];
  assert.deepEqual([blob.bodyType, blob.body, blob.auth], ["binary", "/data/blob.bin", { type: "basic", username: "ann", password: "pw" }]);
  assert.deepEqual([by["02 Orders/Upload"].bodyType, by["02 Orders/Upload"].body], ["formdata", "note: hi\nphoto: @/pics/me.png\nmany: @/a/1.txt\nmany: @/a/2.txt"]);
  assert.deepEqual([by["02 Orders/Digest"].bodyType, by["02 Orders/Digest"].auth], ["none", { type: "digest", username: "", password: "" }]); // Digest is supported now
  // What the collection and its folders set is kept for them, for the requests that inherit it.
  assert.deepEqual(shop.folders, [
    { path: "", auth: { type: "bearer", token: "{{token}}" }, testScript: "pm.test('fast', () => {});", variables: "baseUrl: https://shop.test\ntoken: " },
    { path: "01 Auth", auth: { type: "none" } },
    { path: "02 Orders", preScript: "console.log(1)" },
  ]);
  assert.equal(shop.env, null); // its variables are the collection's own (see `folders`), not an environment
});

test("what can't be imported is counted in the notes, and nothing is lost silently", () => {
  const [shop] = collections(parseCollectionFolder(files));
  assert.deepEqual(shop.notes, [
    "1 request(s) and 2 folder(s) or collection(s) have scripts, which run when you press Send. Read scripts from files you don't trust first.",
    "1 saved example(s) were imported with their requests (Examples tab).",
    '1 request(s) have a "graphql" body, which is not supported yet, so the body was left empty.',
    "4 file(s) in request bodies are referenced by the path they had in Postman. Check that each is at that path on this computer.",
    "1 form field(s) were left out: a file field with no file chosen.",
    '1 request(s) of kind "graphql-request" were not imported; only HTTP requests are supported yet.',
    "1 disabled query parameter(s) were left out of the URLs.",
    "Collection variables with no value in the file: token. Postman exports a variable's initial value and keeps the current one to itself, so set them in Collection variables (or in an environment) before sending.",
    ORDER_NOTE,
    "1 file(s) kept beside requests (scripts and other resources) were not imported.",
  ]);
});

test("a note says when Postman's order isn't the order requests run in here (a request between two folders, or names out of order)", () => {
  const order = (...paths: string[]) => {
    const [c] = collections(parseCollectionFolder([f("c/.resources/definition.yaml", "$kind: collection\nname: C\n"), ...paths.map((p) => f(`c/${p}`, `name: ${p.split("/").pop()!.replace(".request.yaml", "")}\nurl: x.io\n`))]));
    return c.notes.filter((n) => n.startsWith("Postman runs"));
  };
  assert.deepEqual(order("a.request.yaml", "b.request.yaml", "sub/x.request.yaml"), []); // already the order they run in
  // Postman puts the request after the folder here; this app runs a folder's own requests first.
  const f1 = f("c/.resources/definition.yaml", "$kind: collection\nname: C\n");
  const mixed = collections(parseCollectionFolder([
    f1,
    f("c/01 Auth/.resources/definition.yaml", "$kind: collection\nname: 01 Auth\norder: 1000\n"),
    f("c/01 Auth/Login.request.yaml", "name: Login\nurl: x.io\n"),
    f("c/02 Me.request.yaml", "name: 02 Me\nurl: x.io\norder: 2000\n"),
  ]))[0];
  assert.deepEqual(mixed.requests.map((q) => q.path), ["01 Auth/Login", "02 Me"]); // Postman's order
  assert.deepEqual(mixed.notes, [ORDER_NOTE]);
  // Names out of alphabetical order, but Postman's `order` says so: Zeta first, and this app would run Alpha first.
  const unsorted = collections(parseCollectionFolder([f1, f("c/z.request.yaml", "name: Zeta\nurl: x.io\norder: 1000\n"), f("c/a.request.yaml", "name: Alpha\nurl: x.io\norder: 2000\n")]))[0];
  assert.deepEqual(unsorted.requests.map((q) => q.path), ["Zeta", "Alpha"]);
  assert.deepEqual(unsorted.notes, [ORDER_NOTE]);
  // With no `order` there is no order of Postman's to keep: they are by name.
  assert.deepEqual(order("Zeta.request.yaml", "Alpha.request.yaml"), []);
});

test("environment files come with the collection; an empty globals file does not", () => {
  const envs = parseCollectionFolder(files).filter((x): x is Extract<Imported, { kind: "environment" }> => x.kind === "environment");
  assert.deepEqual(envs.map((e) => e.env), [{ name: "Shop - Local", vars: "baseUrl: http://localhost:3000\n// debug: 1" }]);
  // On their own they are an import too, named by the file when the file has no name.
  const alone = parseCollectionFolder([f("x/qa.environment.yaml", "values:\n  - key: a\n    value: b\n")]);
  assert.deepEqual(alone, [{ kind: "environment", env: { name: "qa", vars: "a: b" } }]);
  const globals = parseCollectionFolder([f("g/workspace.globals.yaml", "name: Globals\nvalues:\n  - key: k\n    value: v\n")]);
  assert.deepEqual(globals, [{ kind: "environment", env: { name: "Globals", vars: "k: v" } }]);
});

test("the folder you pick can be the collection, a folder with several, or any folder of requests", () => {
  // Paths relative to the collection itself (the command line), and with the picked folder's name in front (a browser).
  const inside = files.filter((x) => x.path.startsWith(API)).map((x) => ({ ...x, path: x.path.slice(API.length + 1) }));
  const [relative] = collections(parseCollectionFolder(inside));
  assert.equal(relative.name, "Shop API");
  assert.equal(relative.requests.length, 6);

  const second = [f("postman/collections/Other/.resources/definition.yaml", "$kind: collection\nname: Other\n"), f("postman/collections/Other/Ping.request.yaml", "$kind: http-request\nname: Ping\nurl: x.io\n")];
  const both = collections(parseCollectionFolder([...files, ...second]));
  assert.deepEqual(both.map((c) => [c.name, c.requests.length]), [["Other", 1], ["Shop API", 6]]); // by folder name
  assert.deepEqual(both[0].requests[0].file.method, "GET"); // no method means GET

  // No definition files at all: the folder that holds the requests is the collection, named after the folder.
  const bare = collections(parseCollectionFolder([f("my stuff/a.request.yaml", "name: A\nurl: x.io\n"), f("my stuff/sub/b.request.yaml", "name: B\nurl: y.io\n")]));
  assert.deepEqual(bare.map((c) => [c.name, c.requests.map((q) => q.path)]), [["my stuff", ["A", "sub/B"]]]);
});

test("two requests with one name get distinct files, and unsafe names are made safe", () => {
  const dup = collections(parseCollectionFolder([
    f("c/.resources/definition.yaml", "$kind: collection\nname: C\n"),
    f("c/a.request.yaml", "name: Same\nurl: x.io\norder: 1\n"),
    f("c/b.request.yaml", "name: same\nurl: y.io\norder: 2\n"),
    f("c/c.request.yaml", "name: 'Get /users: all?'\nurl: z.io\n"),
    f("c/d.request.yaml", "url: w.io\n"), // no name: the file name
  ]))[0];
  assert.deepEqual(dup.requests.map((q) => q.path), ["Same", "same (2)", "d", "Get -users- all-"]);
});

test("a file that isn't valid YAML is reported and skipped; nothing found at all is an error", () => {
  const [c] = collections(parseCollectionFolder([...files.slice(0, 4), f(`${API}/01 Auth/Broken.request.yaml`, "name: [unclosed\nurl: x\n")]));
  assert.equal(c.requests.length, 1);
  assert.match(c.notes[0], new RegExp(`^${API.replace(/[/]/g, "\\/")}/01 Auth/Broken\\.request\\.yaml: not valid YAML \\(.+\\), so it was skipped\\.$`));
  assert.throws(() => parseCollectionFolder([f("a/readme.md", "x"), f("a/x.json", "{}")]), /no Postman collection .* were found in it/);
  assert.throws(() => parseCollectionFolder([f("a/Only.request.yaml", ": : :\n  - [")]), /not valid YAML/);
  assert.throws(() => parseCollectionFolder([]), /were found in it/);
});

test("isV3File tells the files of the format from other files", () => {
  assert.ok(isV3File("a/b/Get user.request.yaml") && isV3File("a/b/Get user.request.yml") && isV3File("a\\.resources\\definition.yaml") && isV3File(".resources/definition.yml"));
  assert.ok(!isV3File("a/b.json") && !isV3File("a/definition.yaml") && !isV3File("a/x.environment.yaml") && !isV3File("a/Get user.req.json"));
});

test("the shapes `postman collection migrate` writes: auth as a list, fields as a map", () => {
  const [c] = collections(
    parseCollectionFolder([
      { path: "c/.resources/definition.yaml", text: '$kind: collection\nname: C\nauth:\n  - id: a\n    type: bearer\n    name: bearer auth\n    credentials:\n      token: "{{t}}"\n' },
      { path: "c/Login.request.yaml", text: "$kind: http-request\nurl: x.io\nmethod: POST\nbody:\n  type: urlencoded\n  content:\n    user: ann\n    n: 2\n" },
    ]),
  );
  assert.deepEqual(c.folders, [{ path: "", auth: { type: "bearer", token: "{{t}}" } }]);
  assert.deepEqual([c.requests[0].file.bodyType, c.requests[0].file.body], ["urlencoded", "user: ann\nn: 2"]);
});
