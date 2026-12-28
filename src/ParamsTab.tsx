import { VarInput } from "./VarField";
import type { Defs } from "./highlight";
import { pathVarNames, queryRows, setQuery, type Pair } from "./url";

type Props = {
  url: string;
  pathVars: Record<string, string> | undefined;
  defs: Defs;
  onChange: (patch: { url?: string; pathVars?: Record<string, string> }) => void;
};

/** The URL's query parameters and `:name` path segments as fields. The URL stays the one record of the query. */
export function ParamsTab({ url, pathVars = {}, defs, onChange }: Props) {
  const rows = queryRows(url);
  const names = pathVarNames(url);
  // One empty row is always last: typing in it adds a parameter.
  const shown: Pair[] = [...rows, ["", ""]];

  const setRow = (i: number, row: Pair) => onChange({ url: setQuery(url, shown.map((r, j) => (j === i ? row : r))) });
  function setPathVar(name: string, value: string) {
    const next = { ...pathVars, [name]: value };
    if (!value) delete next[name];
    onChange({ pathVars: Object.keys(next).length ? next : undefined });
  }

  return (
    <div className="params">
      <h3>Query parameters</h3>
      {shown.map(([key, value], i) => (
        <div className="param" key={i}>
          <VarInput label={`Parameter ${i + 1} name`} placeholder="name" defs={defs} value={key} onChange={(k) => setRow(i, [k, value])} />
          <VarInput label={`Parameter ${i + 1} value`} placeholder="value" defs={defs} value={value} onChange={(v) => setRow(i, [key, v])} />
          <button type="button" aria-label={`Remove parameter ${i + 1}`} disabled={i === rows.length} onClick={() => onChange({ url: setQuery(url, rows.filter((_, j) => j !== i)) })}>
            ×
          </button>
        </div>
      ))}
      <h3>Path variables</h3>
      {names.length === 0 && (
        <p className="hint">
          Write <code>:name</code> in the URL's path (<code>/users/:id</code>) to give it a value here.
        </p>
      )}
      {names.map((name) => (
        <div className="param" key={name}>
          <code>:{name}</code>
          <VarInput label={`Path variable ${name}`} placeholder="value" defs={defs} value={pathVars[name] ?? ""} onChange={(v) => setPathVar(name, v)} />
        </div>
      ))}
    </div>
  );
}
