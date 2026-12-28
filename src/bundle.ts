import type { Auth } from "./Auth";
import { fileSafe, type Imported } from "./postman.ts";

// A whole collection in one file: how a collection kept in the browser is exported, and imported again. It holds the
// request files as saved, and what each folder shares with its requests (its auth), so nothing is lost on the way.

const FORMAT = "play-request-collection";

/** The text of a bundle, and the files that were left out because they aren't valid JSON. */
export function makeBundle(
  name: string,
  files: { path: string; text: string }[],
  /** The `folder.json` of each folder that has one (`""` is the collection itself). */
  folders: { path: string; text: string }[] = [],
): { text: string; skipped: string[] } {
  const requests: { path: string; file: unknown }[] = [];
  const settings: { path: string; settings: unknown }[] = [];
  const skipped: string[] = [];
  for (const { path, text } of files) {
    try {
      requests.push({ path, file: JSON.parse(text) });
    } catch {
      skipped.push(path);
    }
  }
  for (const { path, text } of folders) {
    try {
      settings.push({ path, settings: JSON.parse(text) });
    } catch {
      skipped.push(`${path ? path + "/" : ""}folder.json`);
    }
  }
  const bundle = { format: FORMAT, version: 1, name, requests, ...(settings.length ? { folders: settings } : {}) };
  return { text: JSON.stringify(bundle, null, 2) + "\n", skipped };
}

/** A bundle as an import, or null when the text isn't one (so the caller can try a Postman file next). */
export function parseBundle(source: string): Extract<Imported, { kind: "collection" }> | null {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch {
    return null;
  }
  const b = json as { format?: unknown; name?: unknown; requests?: unknown; folders?: unknown };
  if (typeof json !== "object" || json === null || b.format !== FORMAT || !Array.isArray(b.requests)) return null;
  const requests: { path: string; file: never }[] = [];
  let skipped = 0;
  for (const item of b.requests as { path?: unknown; file?: unknown }[]) {
    if (typeof item?.path !== "string" || typeof item.file !== "object" || item.file === null) skipped++;
    else requests.push({ path: item.path.split("/").map(fileSafe).join("/"), file: item.file as never });
  }
  // A folder's auth (an object with a type) and variables (lines) are read from its settings; anything else is ignored.
  const folders: { path: string; auth?: Auth; variables?: string; preScript?: string; testScript?: string }[] = [];
  if (Array.isArray(b.folders)) {
    for (const f of b.folders as { path?: unknown; settings?: { auth?: { type?: unknown }; variables?: unknown; preScript?: unknown; testScript?: unknown } }[]) {
      if (typeof f?.path !== "string") continue;
      const auth = f.settings?.auth;
      const lines = f.settings?.variables;
      const variables = Array.isArray(lines) ? lines.map(String).join("\n") : typeof lines === "string" ? lines : "";
      const hasAuth = typeof auth === "object" && auth !== null && typeof auth.type === "string";
      const script = (v: unknown) => (Array.isArray(v) ? v.map(String).join("\n") : typeof v === "string" ? v : "");
      const preScript = script(f.settings?.preScript);
      const testScript = script(f.settings?.testScript);
      if (!hasAuth && !variables.trim() && !preScript.trim() && !testScript.trim()) continue;
      folders.push({ path: f.path ? f.path.split("/").map(fileSafe).join("/") : "", ...(hasAuth ? { auth: auth as Auth } : {}), ...(variables.trim() ? { variables } : {}), ...(preScript.trim() ? { preScript } : {}), ...(testScript.trim() ? { testScript } : {}) });
    }
  }
  return {
    kind: "collection",
    name: typeof b.name === "string" && b.name.trim() ? b.name.trim() : "Imported collection",
    requests,
    ...(folders.length ? { folders } : {}),
    env: null,
    notes: skipped ? [`${skipped} entr${skipped === 1 ? "y" : "ies"} in the file weren't requests and were left out.`] : [],
  };
}
