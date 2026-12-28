import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOpenApi } from "./openapi.ts";

const SPEC = `
openapi: 3.0.3
info: { title: Shop }
servers: [{ url: "https://{env}.shop.test/v1/", variables: { env: { default: api } } }]
security: [{ key: [] }]
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key }
    login: { type: http, scheme: bearer }
  schemas:
    Node:
      type: object
      properties:
        name: { type: string }
        child: { $ref: "#/components/schemas/Node" }
paths:
  /users/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: integer }, example: 7 }]
    get:
      tags: [Users]
      summary: Get user
      security: [{ login: [] }]
      parameters:
        - { name: full, in: query, required: true, schema: { type: boolean, default: true } }
        - { name: skip, in: query, schema: { type: string } }
        - { name: X-Trace, in: header, schema: { type: string } }
    post:
      tags: [Users]
      summary: Get user
      security: []
      requestBody:
        content:
          application/json: { schema: { $ref: "#/components/schemas/Node" } }
`;

test("an OpenAPI description becomes a collection", () => {
  const c = parseOpenApi(SPEC)!;
  assert.equal(c.name, "Shop");
  assert.deepEqual(c.folders, [{ path: "", auth: { type: "apiKey", key: "X-Key", value: "{{apiKey}}", in: "header" }, variables: "baseUrl: https://api.shop.test/v1\ntoken: \napiKey: " }]);
  assert.deepEqual(c.requests.map((r) => r.path), ["Users/Get user", "Users/Get user (2)"]);
  const [get, post] = c.requests.map((r) => r.file as { url: string; pathVars: object; headers: string; auth: object; body: string });
  assert.equal(get.url, "{{baseUrl}}/users/:id?full=true");
  assert.deepEqual(get.pathVars, { id: "7" });
  assert.equal(get.headers, "// X-Trace: ");
  assert.deepEqual(get.auth, { type: "bearer", token: "{{token}}" });
  assert.deepEqual(post.auth, { type: "none" });
  assert.deepEqual(JSON.parse(post.body), { name: "string", child: null });
  assert.match(c.notes.join(" "), /Set these.*token, apiKey.*1 optional query/);
});

test("other files are left to the other importers", () => {
  assert.equal(parseOpenApi('{"info":{},"item":[]}'), null);
  assert.equal(parseOpenApi("{"), null);
  assert.throws(() => parseOpenApi('{"swagger":"2.0"}'), /Swagger 2\.0/);
});
