import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOtherImport } from "./otherImports.ts";

type File = { method: string; url: string; headers: string; bodyType: string; body: string; auth: object };
const files = (source: unknown) => parseOtherImport(typeof source === "string" ? source : JSON.stringify(source))!;

test("HAR entries become requests, without the headers a client writes itself", () => {
  const c = files({
    log: {
      entries: [
        { request: { method: "POST", url: "https://a.test/v1/users?x=1", headers: [{ name: ":authority", value: "a.test" }, { name: "Host", value: "a.test" }, { name: "Accept", value: "*/*" }], postData: { mimeType: "application/x-www-form-urlencoded", text: "a=1&b=two+words" } } },
        { request: { method: "GET", url: "data:text/plain,x" } },
      ],
    },
  });
  assert.equal(c.requests[0].path, "POST v1 users");
  const f = c.requests[0].file as File;
  assert.deepEqual([f.url, f.headers, f.bodyType, f.body], ["https://a.test/v1/users?x=1", "Accept: */*", "urlencoded", "a: 1\nb: two words"]);
  assert.match(c.notes.join(" "), /1 entries .* skipped/);
});

test("Insomnia v4: folders, variables, params and auth", () => {
  const c = files({
    _type: "export",
    __export_format: 4,
    resources: [
      { _id: "w", _type: "workspace", name: "Shop" },
      { _id: "e", _type: "environment", parentId: "w", data: { base: "http://x" } },
      { _id: "g", _type: "request_group", parentId: "w", name: "Users" },
      { _id: "r", _type: "request", parentId: "g", name: "Get", method: "GET", url: "{{ _.base }}/u", parameters: [{ name: "q", value: "1" }], authentication: { type: "bearer", token: "{{ _.token }}" } },
    ],
  });
  assert.equal(c.name, "Shop");
  assert.equal(c.requests[0].path, "Users/Get");
  const f = c.requests[0].file as File;
  assert.deepEqual([f.url, f.auth], ["{{base}}/u?q=1", { type: "bearer", token: "{{token}}" }]);
  assert.equal(c.folders![0].variables, "base: http://x");
});

test("Insomnia v5 YAML, and other files are left alone", () => {
  const c = files("type: collection.insomnia.rest/5.0\nname: S\ncollection:\n  - name: A\n    children:\n      - { name: B, method: put, url: 'http://x', body: { mimeType: application/json, text: '{}' } }\n");
  assert.equal(c.requests[0].path, "A/B");
  assert.equal((c.requests[0].file as File).bodyType, "json");
  assert.equal(parseOtherImport('{"info":{},"item":[]}'), null);
  assert.equal(parseOtherImport("{"), null);
});

test("Insomnia template tags become variables, and the note says which to set", () => {
  const jsonpath = `b64::${btoa("$.results[0].access_token")}::46b`;
  const c = files({
    _type: "export",
    resources: [
      { _id: "req_1", _type: "request", name: "Token", url: "http://x/t", method: "POST" },
      {
        _id: "req_2", _type: "request", name: "Pay", method: "POST", url: "http://x/{% prompt 'Payment\n  ID', '', '', '', false, true %}",
        headers: [{ name: "Idempotency-Key", value: "{% uuid 'v4' %}" }, { name: "At", value: "{% now 'iso-8601', '' %} {% faker 'guid' %} {% now 'unix', '' %}" }],
        authentication: { type: "bearer", token: `{% response 'body', 'req_1', '${jsonpath}', 'never', 60 %}` },
        body: { mimeType: "application/json", text: `{"c":"{% response 'body', 'req_8', '${jsonpath}' %}","a":"{% response 'body', 'req_9', '${jsonpath}' %}","b":"{% base64 'encode' %}"}` },
      },
    ],
  });
  const f = c.requests[1].file as File & { body: string; headers: string };
  assert.equal(f.url, "http://x/{{Payment_ID}}");
  assert.equal(f.headers, "Idempotency-Key: {{$guid}}\nAt: {{$isoTimestamp}} {{$guid}} {{$timestamp}}");
  assert.deepEqual(f.auth, { type: "bearer", token: "{{access_token}}" });
  assert.equal(f.body, `{"c":"{{access_token_2}}","a":"{{access_token_2}}","b":"{% base64 'encode' %}"}`); // another request's token; an unknown tag stays
  const note = c.notes.join("\n");
  assert.match(note, /Payment_ID/);
  assert.match(note, /access_token \(\$\.results\[0\]\.access_token of "Token"\)/);
  assert.match(note, /template tags? .*left as written.*base64/i);
});

test("Insomnia OAuth 2.0 and sub-environments", () => {
  const c = files({
    _type: "export",
    resources: [
      { _id: "w", _type: "workspace", name: "Xero" },
      { _id: "base", _type: "environment", parentId: "w", name: "Base Environment", data: { host: "h" } },
      { _id: "s1", _type: "environment", parentId: "base", name: "Live", data: { client_id: "c1" } },
      { _id: "s2", _type: "environment", parentId: "base", name: "Test", data: { client_id: "c2" } },
      { _id: "r", _type: "request", parentId: "w", name: "Get", url: "http://x", authentication: { type: "oauth2", grantType: "authorization_code", accessTokenUrl: "http://t", authorizationUrl: "http://a", clientId: "{{ client_id  }}", clientSecret: "s", scope: "read", credentialsInBody: true, usePkce: true, redirectUrl: "http://cb" } },
    ],
  });
  assert.deepEqual((c.requests[0].file as File).auth, { type: "oauth2", grant: "authorization_code", tokenUrl: "http://t", authUrl: "http://a", clientId: "{{client_id}}", clientSecret: "s", scope: "read", clientAuth: "body", pkce: true, redirectUri: "http://cb" });
  assert.equal(c.folders![0].variables, "host: h");
  assert.deepEqual([c.env, ...(c.moreEnvs ?? [])], [{ name: "Live", vars: "client_id: c1" }, { name: "Test", vars: "client_id: c2" }]);
  const v5 = files("type: collection.insomnia.rest/5.0\nname: S\ncollection: []\nenvironments:\n  name: Base\n  data: { a: 1 }\n  subEnvironments:\n    - { name: Dev, data: { b: 2 } }\n    - { name: Empty }\n");
  assert.deepEqual([v5.env, v5.moreEnvs ?? []], [{ name: "Dev", vars: "b: 2" }, []]);
});
