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
