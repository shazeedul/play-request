import type { Example } from "./examples.ts";

/** What the Rust side serves. `from` is only for showing in the list (the Rust side ignores it). */
export type MockRoute = {
  name: string;
  from: string;
  method: string;
  path: string;
  query: [string, string][];
  requestBody: string;
  status: number;
  headers: [string, string][];
  body: string;
};

/**
 * The path and query an example's URL stands for, whatever came before them: `{{base}}/users/1?x=1`,
 * `https://api.example.com/users/1?x=1` and `/users/1?x=1` all give `/users/1` and x=1.
 */
export function pathAndQuery(url: string): { path: string; query: [string, string][] } {
  let rest = url.trim().replace(/#.*$/, "");
  const q = rest.indexOf("?");
  const queryText = q < 0 ? "" : rest.slice(q + 1);
  if (q >= 0) rest = rest.slice(0, q);
  let path: string;
  if (rest.startsWith("/")) path = rest;
  else {
    // Drop the scheme, then the host (or {{base}}) up to the first slash.
    rest = rest.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const slash = rest.indexOf("/");
    path = slash < 0 ? "/" : rest.slice(slash);
  }
  const query = queryText
    .split("&")
    .filter(Boolean)
    .map((pair): [string, string] => {
      const eq = pair.indexOf("=");
      return eq < 0 ? [pair, ""] : [pair.slice(0, eq), pair.slice(eq + 1)];
    });
  return { path, query };
}

/** One route per saved example, in request order then example order (the first one for a route is the default answer). */
export function routesFromExamples(requests: { name: string; examples: Example[] }[]): MockRoute[] {
  return requests.flatMap((r) =>
    r.examples
      .filter((e) => e.response.status >= 100 && e.response.status <= 599)
      .map((e) => ({
        name: e.name,
        from: r.name,
        method: e.request.method.toUpperCase() || "GET",
        ...pathAndQuery(e.request.url),
        requestBody: e.request.bodyType === "none" ? "" : e.request.body,
        status: e.response.status,
        headers: e.response.headers,
        body: e.response.body,
      })),
  );
}

/** `/users/1?page=2` for showing a route in a list. */
export const routeLabel = (r: Pick<MockRoute, "path" | "query">) => r.path + (r.query.length ? "?" + r.query.map(([k, v]) => (v ? `${k}=${v}` : k)).join("&") : "");
