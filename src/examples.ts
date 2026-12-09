import type { Res } from "./Response.tsx";

/**
 * A saved response, kept in the request's own file. The request part is only enough to tell examples apart (and to
 * build a mock from later): no auth and no request headers, since those are where tokens live.
 */
export type Example = {
  name: string;
  /** ISO time it was saved; empty for one imported from a file that didn't say. */
  savedAt: string;
  request: { method: string; url: string; bodyType: string; body: string };
  response: { status: number; statusText: string; headers: [string, string][]; body: string; /** the body was cut at MAX_BODY */ truncated?: boolean };
};

/** Longest response body kept, so one huge download can't swell the request file. */
export const MAX_BODY = 512 * 1024;

export const defaultName = (r: { status: number; statusText: string }) => `${r.status} ${r.statusText}`.trim();

export function makeExample(
  name: string,
  request: { method: string; url: string; bodyType: string; body: string },
  res: Pick<Res, "status" | "statusText" | "headers" | "body">,
  now = new Date(),
): Example {
  const truncated = res.body.length > MAX_BODY;
  return {
    name: name.trim() || defaultName(res),
    savedAt: now.toISOString(),
    request: { method: request.method, url: request.url, bodyType: request.bodyType, body: request.body },
    response: {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
      body: truncated ? res.body.slice(0, MAX_BODY) : res.body,
      ...(truncated ? { truncated: true } : {}),
    },
  };
}

/** An example in the shape the response viewer takes (it has no timing). */
export const exampleRes = (ex: Example): Res => ({ ...ex.response, size: new TextEncoder().encode(ex.response.body).length, ms: 0 });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/**
 * The examples from a request file, forced into shape. A hand-edited or older file must not be able to break the editor,
 * so anything that isn't an example is dropped and odd fields get safe defaults.
 */
export function cleanExamples(v: unknown): Example[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).filter((e) => isObj(e.response)).map((e) => {
    const r = e.response as Record<string, unknown>;
    const q = isObj(e.request) ? e.request : {};
    return {
      name: str(e.name) || "Example",
      savedAt: str(e.savedAt),
      request: { method: str(q.method) || "GET", url: str(q.url), bodyType: str(q.bodyType) || "none", body: str(q.body) },
      response: {
        status: Number.isFinite(Number(r.status)) ? Number(r.status) : 0,
        statusText: str(r.statusText),
        headers: (Array.isArray(r.headers) ? r.headers : []).filter((h): h is unknown[] => Array.isArray(h) && h.length === 2).map(([k, x]) => [str(k), str(x)] as [string, string]),
        body: str(r.body),
        ...(r.truncated === true ? { truncated: true } : {}),
      },
    };
  });
}
