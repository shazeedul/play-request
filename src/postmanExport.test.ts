import { test } from "node:test";
import assert from "node:assert/strict";
import { folderText } from "./inherit.ts";
import { parsePostman } from "./postman.ts";
import { toPostman, toPostmanEnv } from "./postmanExport.ts";
import { cleanSettings } from "./settings.ts";

const file = (o: Record<string, unknown>) => JSON.stringify({ method: "GET", url: "", headers: "", bodyType: "none", body: "", auth: { type: "inherit" }, preScript: "", testScript: "", examples: [], ...o });

const requests = [
  { path: "Health", text: file({ url: "{{base}}/health", auth: { type: "none" }, settings: { timeoutSecs: 30, followRedirects: false, verifySsl: false } }) },
  {
    path: "Users/Create",
    text: file({
      method: "POST",
      url: "{{base}}/users?notify=1",
      headers: "Content-Type: application/json\n// X-Debug: 1",
      bodyType: "json",
      body: '{\n  "name": "{{name}}"\n}',
      preScript: "pm.environment.set('t', Date.now());",
      testScript: "pm.test('created', () => pm.response.to.have.status(201));\nconst id = pm.response.json().id;",
      examples: [{ name: "Created", savedAt: "2026-01-01T00:00:00.000Z", request: { method: "POST", url: "{{base}}/users", bodyType: "json", body: "{}" }, response: { status: 201, statusText: "Created", headers: [["Content-Type", "application/json"]], body: '{"id":1}' } }],
    }),
  },
  { path: "Users/Login", text: file({ method: "POST", url: "{{base}}/login", bodyType: "urlencoded", body: "user: {{user}}\n// remember: 1\npass: {{pass}}", auth: { type: "basic", username: "a", password: "{{pw}}" } }) },
  { path: "Users/Files/Upload", text: file({ method: "PUT", url: "{{base}}/files", bodyType: "formdata", body: "note: hi\nphoto: @C:\\pics\\me.png\nhandle: \\@bob" }) },
  { path: "Users/Files/Blob", text: file({ method: "PUT", url: "{{base}}/blob", bodyType: "binary", body: "/data/blob.bin", auth: { type: "digest", username: "d", password: "p" } }) },
  { path: "Keys", text: file({ url: "{{base}}/keys", auth: { type: "apiKey", key: "X-Key", value: "{{key}}", in: "query" } }) },
  { path: "Secure", text: file({ url: "{{base}}/secure", auth: { type: "oauth2", grant: "authorization_code", tokenUrl: "https://a.io/token", authUrl: "https://a.io/auth", clientId: "id", clientSecret: "{{secret}}", scope: "read", clientAuth: "body", pkce: true, redirectUri: "http://127.0.0.1:8765/callback" } }) },
  { path: "Broken", text: "{not json" },
];
const folders = [
  { path: "", text: folderText({ auth: { type: "bearer", token: "{{token}}" }, variables: "base: https://api.test\n// old: 1\nname: Ann" }) },
  { path: "Users", text: folderText({ auth: { type: "none" } }) },
  { path: "Users/Files", text: folderText({ variables: "dir: /tmp" }) },
];

test("an export is a Postman Collection v2.1 file with the requests in their folders", () => {
  const { text } = toPostman("My API", requests, folders);
  const c = JSON.parse(text);
  assert.deepEqual(c.info, { name: "My API", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" });
  assert.deepEqual(c.item.map((i: { name: string }) => i.name), ["Health", "Users", "Keys", "Secure"]);
  const users = c.item[1];
  assert.deepEqual(users.item.map((i: { name: string }) => i.name), ["Create", "Login", "Files"]);
  assert.deepEqual(users.auth, { type: "noauth" });
  assert.deepEqual(c.auth, { type: "bearer", bearer: [{ key: "token", value: "{{token}}", type: "string" }] });
  assert.deepEqual(c.variable, [{ key: "base", value: "https://api.test", type: "string" }, { key: "old", value: "1", type: "string", disabled: true }, { key: "name", value: "Ann", type: "string" }]);
  const create = users.item[0];
  assert.deepEqual(create.request.header, [{ key: "Content-Type", value: "application/json" }, { key: "X-Debug", value: "1", disabled: true }]);
  assert.deepEqual(create.request.body, { mode: "raw", raw: '{\n  "name": "{{name}}"\n}', options: { raw: { language: "json" } } });
  assert.ok(!("auth" in create.request), "a request that inherits has no auth of its own, which is how Postman says inherit");
  assert.deepEqual(create.event.map((e: { listen: string }) => e.listen), ["prerequest", "test"]);
  assert.deepEqual(create.response[0].code, 201);
  assert.deepEqual(c.item[0].protocolProfileBehavior, { followRedirects: false, strictSSL: false });
});

test("importing the export gives the same collection back", () => {
  const { text, notes } = toPostman("My API", requests, folders);
  const back = parsePostman(text);
  assert.equal(back.kind, "collection");
  if (back.kind !== "collection") return;
  const before = Object.fromEntries(requests.filter((r) => r.path !== "Broken").map((r) => [r.path, JSON.parse(r.text)]));
  const after = Object.fromEntries(back.requests.map((r) => [r.path, r.file]));
  assert.deepEqual(Object.keys(after), Object.keys(before));
  for (const [path, b] of Object.entries(before)) {
    const a = after[path];
    const same = (k: string) => assert.deepEqual((a as Record<string, unknown>)[k], b[k], `${path}: ${k}`);
    ["method", "url", "headers", "bodyType", "body", "preScript", "testScript"].forEach(same);
    assert.deepEqual(cleanSettings(a.settings), cleanSettings(b.settings), `${path}: settings`);
    assert.deepEqual(a.examples?.map(({ savedAt: _, ...e }) => e), b.examples.map(({ savedAt: _, ...e }: { savedAt: string }) => e), `${path}: examples`);
  }
  // Auth comes back as it was: inherit stays inherit, the rest by type (the OAuth 2.0 callback is the app's own anyway).
  for (const path of ["Health", "Users/Create", "Users/Login", "Users/Files/Upload", "Users/Files/Blob", "Keys", "Secure"]) {
    assert.deepEqual(after[path].auth, before[path].auth, `${path}: auth`);
  }
  // What the folders share comes back too, folder variables included.
  assert.deepEqual(back.folders, [
    { path: "", auth: { type: "bearer", token: "{{token}}" }, variables: "base: https://api.test\n// old: 1\nname: Ann" },
    { path: "Users", auth: { type: "none" } },
    { path: "Users/Files", variables: "dir: /tmp" },
  ]);
  assert.deepEqual(notes, [
    "OAuth 2.0 settings were exported; tokens never are, so get a new one in Postman.",
    "Folder variables were kept on their folders; Postman only reads the collection's, so move them there if a request needs them.",
    "Left out because the file isn't valid JSON: Broken.",
  ]);
});

test("a collection with nothing shared, and a broken folder file, still export", () => {
  const { text, notes } = toPostman("Plain", [{ path: "a", text: file({ url: "x" }) }], [{ path: "f", text: "{oops" }]);
  const c = JSON.parse(text);
  assert.ok(!("auth" in c) && !("variable" in c));
  assert.deepEqual(c.item[0].name, "a");
  assert.deepEqual(notes, ["Left out because the file isn't valid JSON: f/folder.json."]);
  // a request with a timeout other than the default says it can't go along
  assert.deepEqual(toPostman("T", [{ path: "a", text: file({ settings: { timeoutSecs: 5, followRedirects: true, verifySsl: true } }) }], []).notes, ["Request timeouts were left out: Postman keeps a timeout in its own settings, not in the collection."]);
});

test("an environment exports as Postman's and reads back the same, switched-off values included", () => {
  const vars = "baseUrl: https://x.io\n// old: 1\nempty: ";
  const back = parsePostman(toPostmanEnv("Dev", vars));
  assert.deepEqual(back, { kind: "environment", env: { name: "Dev", vars } });
});

test("path variables export with the URL and import beside it", () => {
  const file = { method: "GET", url: "{{b}}/u/:id", pathVars: { id: "7" } };
  const back = parsePostman(toPostman("C", [{ path: "R", text: JSON.stringify(file) }], []).text);
  assert.ok(back.kind === "collection");
  assert.deepEqual([back.requests[0].file.url, back.requests[0].file.pathVars], [file.url, file.pathVars]);
});

test("a URL with path variables is written with the parts Postman builds it from", () => {
  const urlOf = (url: string) => JSON.parse(toPostman("C", [{ path: "R", text: JSON.stringify({ url, pathVars: { id: "7" } }) }], []).text).item[0].request.url;
  const full = urlOf("http://127.0.0.1:8000/u/:id?a={{b}}");
  assert.deepEqual([full.protocol, full.host, full.port, full.path, full.query], ["http", ["127", "0", "0", "1"], "8000", ["u", ":id"], [{ key: "a", value: "{{b}}" }]]);
  const based = urlOf("{{baseUrl}}/u/:id");
  assert.deepEqual([based.protocol, based.host, based.port, based.path], [undefined, ["{{baseUrl}}"], undefined, ["u", ":id"]]);
});
