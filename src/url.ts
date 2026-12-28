// The parts of a URL the Params tab edits. It works on the text as typed, so {{variables}} survive: a full URL parser
// would reject or re-encode them.

export type Pair = [key: string, value: string];

const split = (url: string) => {
  const hashAt = url.indexOf("#");
  const hash = hashAt < 0 ? "" : url.slice(hashAt);
  const rest = hashAt < 0 ? url : url.slice(0, hashAt);
  const q = rest.indexOf("?");
  return { base: q < 0 ? rest : rest.slice(0, q), query: q < 0 ? "" : rest.slice(q + 1), hash };
};

/** The query parameters as written in the URL (still encoded). */
export function queryRows(url: string): Pair[] {
  return split(url).query.split("&").filter(Boolean).map((p): Pair => {
    const eq = p.indexOf("=");
    return eq < 0 ? [p, ""] : [p.slice(0, eq), p.slice(eq + 1)];
  });
}

// Only what would change where a pair starts or ends is encoded; the rest stays as typed (sending encodes it).
const enc = (s: string, stop: RegExp) => s.replace(stop, (c) => encodeURIComponent(c));

/** The URL with these query parameters. A row with neither key nor value is dropped. */
export function setQuery(url: string, rows: Pair[]): string {
  const { base, hash } = split(url);
  const query = rows
    .filter(([k, v]) => k || v)
    .map(([k, v]) => (v || !k ? `${enc(k, /[&#=]/g)}=${enc(v, /[&#]/g)}` : enc(k, /[&#=]/g)))
    .join("&");
  return base + (query ? "?" + query : "") + hash;
}

const PATH_VAR = /(?<=\/):([^/?#]+)/g;

/** The names of the `:name` segments in the URL's path, each once. */
export function pathVarNames(url: string): string[] {
  return [...new Set([...split(url).base.matchAll(PATH_VAR)].map((m) => m[1]))];
}

/** The URL with its `:name` segments filled in. One with no value stays as written. */
export function fillPath(url: string, values: Record<string, string> | undefined): string {
  if (!values) return url;
  const { base } = split(url);
  // A value can't add segments or start the query, so those characters are encoded.
  const filled = base.replace(PATH_VAR, (all, name) => (values[name] ? enc(values[name], /[/?#]/g) : all));
  return filled + url.slice(base.length);
}
