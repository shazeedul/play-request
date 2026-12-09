import { fileSafe, type Imported } from "./postman.ts";

// A whole collection in one file: how a collection kept in the browser is exported, and imported again. It holds the
// request files as saved, so nothing is lost on the way.

const FORMAT = "play-request-collection";

/** The text of a bundle, and the requests that were left out because their file isn't valid JSON. */
export function makeBundle(name: string, files: { path: string; text: string }[]): { text: string; skipped: string[] } {
  const requests: { path: string; file: unknown }[] = [];
  const skipped: string[] = [];
  for (const { path, text } of files) {
    try {
      requests.push({ path, file: JSON.parse(text) });
    } catch {
      skipped.push(path);
    }
  }
  return { text: JSON.stringify({ format: FORMAT, version: 1, name, requests }, null, 2) + "\n", skipped };
}

/** A bundle as an import, or null when the text isn't one (so the caller can try a Postman file next). */
export function parseBundle(source: string): Extract<Imported, { kind: "collection" }> | null {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return null;
  }
  const b = json as { format?: unknown; name?: unknown; requests?: unknown };
  if (typeof json !== "object" || json === null || b.format !== FORMAT || !Array.isArray(b.requests)) return null;
  const requests: { path: string; file: never }[] = [];
  let skipped = 0;
  for (const item of b.requests as { path?: unknown; file?: unknown }[]) {
    if (typeof item?.path !== "string" || typeof item.file !== "object" || item.file === null) skipped++;
    else requests.push({ path: item.path.split("/").map(fileSafe).join("/"), file: item.file as never });
  }
  return {
    kind: "collection",
    name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : "Imported collection",
    requests,
    env: null,
    notes: skipped ? [`${skipped} entr${skipped === 1 ? "y" : "ies"} in the file weren't requests and were left out.`] : [],
  };
}
