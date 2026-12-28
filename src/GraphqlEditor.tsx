import { useState } from "react";
import type { GraphQLSchema } from "graphql";
import { problems, readBody, schemaFrom, suggest, writeBody } from "./graphql";

/** The query and variables of a GraphQL body. With the schema loaded, fields are suggested and mistakes are listed. */
export function GraphqlEditor({ body, onChange, introspect }: { body: string; onChange: (body: string) => void; /** asks the request's address for its schema; resolves to the response's text */ introspect: () => Promise<string> }) {
  const { query, variables } = readBody(body);
  const [schema, setSchema] = useState<GraphQLSchema | null>(null);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [cursor, setCursor] = useState(0);
  const [loading, setLoading] = useState(false);
  const hint = schema ? suggest(schema, query, cursor) : null;
  const wrong = schema ? problems(schema, query) : [];

  async function load() {
    setLoading(true);
    setNote(null);
    try {
      setSchema(schemaFrom(await introspect()));
      setNote({ text: "Schema loaded." });
    } catch (err) {
      setNote({ text: err instanceof Error ? err.message : String(err), bad: true });
    } finally {
      setLoading(false);
    }
  }

  const insert = (field: string) => {
    const start = cursor - (hint?.word.length ?? 0);
    onChange(writeBody({ query: query.slice(0, start) + field + query.slice(cursor), variables }));
    setCursor(start + field.length);
  };

  return (
    <>
      <div className="bar">
        <button type="button" onClick={load} disabled={loading}>
          {loading ? "Loading schema…" : schema ? "Reload schema" : "Load schema"}
        </button>
        {note && (
          <span className={note.bad ? "error" : "hint"} role="status">
            {note.text}
          </span>
        )}
      </div>
      <textarea
        className="script"
        aria-label="GraphQL query"
        placeholder="query { … }"
        spellCheck={false}
        value={query}
        onChange={(e) => (setCursor(e.target.selectionStart), onChange(writeBody({ query: e.target.value, variables })))}
        onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
      />
      {hint && hint.fields.length > 0 && (
        <div className="bar" role="group" aria-label="Fields that fit here">
          {hint.fields.slice(0, 20).map((f) => (
            <button key={f} type="button" onClick={() => insert(f)}>
              {f}
            </button>
          ))}
        </div>
      )}
      {wrong.length > 0 && (
        <ul className="error">
          {wrong.slice(0, 5).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <textarea className="script" aria-label="GraphQL variables" placeholder={'Variables as JSON: {"id": "{{userId}}"}'} spellCheck={false} value={variables} onChange={(e) => onChange(writeBody({ query, variables: e.target.value }))} />
    </>
  );
}
