// A GraphQL body is kept as `{ "query": …, "variables": … }` text (the variables as typed) and sent as the usual JSON.
import { buildClientSchema, getIntrospectionQuery, getNamedType, isInterfaceType, isObjectType, Lexer, parse, Source, TokenKind, validate, type GraphQLNamedType, type GraphQLSchema } from "graphql";

export type GraphqlBody = { query: string; variables: string };

export function readBody(body: string): GraphqlBody {
  try {
    const v = JSON.parse(body) as { query?: unknown; variables?: unknown };
    if (typeof v?.query === "string") return { query: v.query, variables: typeof v.variables === "string" ? v.variables : v.variables ? JSON.stringify(v.variables, null, 2) : "" };
  } catch {
    // typed as a bare query under another body type
  }
  return { query: body, variables: "" };
}

export const writeBody = (b: GraphqlBody) => JSON.stringify(b);

/** The request with a GraphQL body turned into the JSON that is sent; any other request as it is. */
export function graphqlToJson<T extends { bodyType: string; body: string }>(p: T): T {
  if (p.bodyType !== "graphql") return p;
  const { query, variables } = readBody(p.body);
  // The variables go in as typed, so a `{{name}}` in them may stand for a number or an object.
  return { ...p, bodyType: "json", body: `{"query":${JSON.stringify(query)},"variables":${variables.trim() || "{}"}}` };
}

export const INTROSPECTION = JSON.stringify({ query: getIntrospectionQuery() });

export function schemaFrom(responseText: string): GraphQLSchema {
  let json: { data?: unknown; errors?: { message?: string }[] };
  try {
    json = JSON.parse(responseText);
  } catch {
    throw new Error("The answer isn't JSON, so this may not be a GraphQL address.");
  }
  if (!json.data) throw new Error(json.errors?.[0]?.message ?? "The server didn't return a schema.");
  return buildClientSchema(json.data as never);
}

/** What the schema says is wrong with the query, one line each. */
export function problems(schema: GraphQLSchema, query: string): string[] {
  if (!query.trim()) return [];
  try {
    return validate(schema, parse(query)).map((e) => e.message);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
}

/** The fields that fit where the cursor is, narrowed by the word being typed there. */
export function suggest(schema: GraphQLSchema, query: string, cursor: number): { word: string; fields: string[] } {
  const before = query.slice(0, cursor);
  const word = /[_A-Za-z][_0-9A-Za-z]*$/.exec(before)?.[0] ?? "";
  const lexer = new Lexer(new Source(before.slice(0, before.length - word.length)));
  const open: (GraphQLNamedType | undefined)[] = []; // the type of each selection set the cursor is inside
  let parens = 0;
  let name = "";
  let previous = "";
  let root = schema.getQueryType();
  let pending: GraphQLNamedType | undefined; // a fragment's `on Type`
  try {
    for (let t = lexer.advance(); t.kind !== TokenKind.EOF; t = lexer.advance()) {
      if (t.kind === TokenKind.PAREN_L) parens++;
      else if (t.kind === TokenKind.PAREN_R) parens--;
      else if (parens) continue;
      else if (t.kind === TokenKind.NAME) {
        if (previous === "on") pending = schema.getType(t.value!) ?? undefined;
        else if (!open.length && t.value === "mutation") root = schema.getMutationType();
        else if (!open.length && t.value === "subscription") root = schema.getSubscriptionType();
        name = previous === "@" ? name : t.value!;
      } else if (t.kind === TokenKind.BRACE_L) {
        const parent = open[open.length - 1];
        const field = parent && (isObjectType(parent) || isInterfaceType(parent)) ? parent.getFields()[name] : undefined;
        open.push(pending ?? (open.length ? field && getNamedType(field.type) : (root ?? undefined)));
        pending = undefined;
      } else if (t.kind === TokenKind.BRACE_R) open.pop();
      previous = t.kind === TokenKind.NAME ? t.value! : t.kind === TokenKind.AT ? "@" : "";
    }
  } catch {
    return { word, fields: [] }; // an unfinished string, say
  }
  const type = open[open.length - 1];
  const fields = !parens && type && (isObjectType(type) || isInterfaceType(type)) ? Object.keys(type.getFields()) : [];
  return { word, fields: fields.filter((f) => f.startsWith(word) && f !== word) };
}
