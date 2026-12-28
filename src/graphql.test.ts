import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSchema, introspectionFromSchema } from "graphql";
import { graphqlToJson, problems, readBody, schemaFrom, suggest, writeBody } from "./graphql.ts";
import { prepareRequest } from "./request.ts";

test("a GraphQL body is sent as JSON, with variables filled in", () => {
  const body = writeBody({ query: 'query { user(id: "1") { name } }', variables: '{"n": {{n}}}' });
  const p = prepareRequest({ method: "POST", url: "http://x", headers: "", bodyType: "graphql", body, vars: "n: 5" });
  assert.deepEqual(JSON.parse(p.body!), { query: 'query { user(id: "1") { name } }', variables: { n: 5 } });
  assert.deepEqual(p.headers, [["Content-Type", "application/json"]]);
  assert.equal(readBody("{ a }").query, "{ a }");
  assert.equal(graphqlToJson({ bodyType: "text", body }).body, body);
});

test("fields are suggested for where the cursor is, and mistakes are named", () => {
  const schema = schemaFrom(JSON.stringify({ data: introspectionFromSchema(buildSchema("type Query { user(id: ID): User, users: [User] } type User { name: String, email: String, friend: User } type Mutation { rename: User }")) }));
  const at = (q: string) => suggest(schema, q, q.length).fields;
  assert.deepEqual(at("{ "), ["user", "users"]);
  assert.deepEqual(at('query Q { a: user(id: "{") { friend { em'), ["email"]);
  assert.deepEqual(at("{ users { name } "), ["user", "users"]);
  assert.deepEqual(at("mutation { "), ["rename"]);
  assert.deepEqual(at("fragment f on User { n"), ["name"]);
  assert.match(problems(schema, "{ nope }")[0], /nope/);
  assert.deepEqual(problems(schema, "{ users { name } }"), []);
});
