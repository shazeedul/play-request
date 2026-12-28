// A folder, and the collection itself, can say what auth its requests use. A request whose auth is "Inherit from parent"
// takes the nearest one above it. They are kept in a `folder.json` in each folder (`host.loadFolder` / `saveFolder`).

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * What a folder shares with its requests: their auth, and variables (`key: value` lines, like an environment's) that every
 * request below it sees. In the file the variables are a list of lines, so they read well and change line by line in Git.
 */
export type FolderSettings = { auth?: Obj & { type: string }; variables?: string; preScript?: string; testScript?: string };

/** A script or variables as the file holds them (a list of lines, or one text); `""` for none. */
const linesOf = (v: unknown) => {
  const text = Array.isArray(v) ? v.map(String).join("\n") : typeof v === "string" ? v : "";
  return text.trim() ? text : "";
};

/** Reads a folder's settings file; `folder` is only for the message. A blank file has no settings; a broken one is an error. */
export function parseFolder(text: string, folder: string): FolderSettings {
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new Error(`The settings of ${describeFolder(folder)} (folder.json) aren't valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (!isObj(value)) throw new Error(`The settings of ${describeFolder(folder)} (folder.json) should be a JSON object.`);
  const vars = linesOf(value.variables);
  const preScript = linesOf(value.preScript);
  const testScript = linesOf(value.testScript);
  return {
    ...(preScript ? { preScript } : {}),
    ...(testScript ? { testScript } : {}),
    ...(isObj(value.auth) && typeof value.auth.type === "string" ? { auth: value.auth as FolderSettings["auth"] } : {}),
    ...(vars ? { variables: vars } : {}),
  };
}

export const folderText = (settings: FolderSettings) => {
  const { variables, preScript, testScript, ...rest } = settings;
  const lines = (key: string, text = "") => (text.trim() ? { [key]: text.replace(/\n+$/, "").split(/\r?\n/) } : {});
  return JSON.stringify({ ...rest, ...lines("variables", variables), ...lines("preScript", preScript), ...lines("testScript", testScript) }, null, 2) + "\n";
};

/** The text of a folder's settings with `patch` applied, keeping whatever else is in it. Blank when nothing is left. */
export function updateFolder(text: string, folder: string, patch: FolderSettings): string {
  const next = { ...parseFolder(text, folder), ...patch };
  for (const key of ["variables", "preScript", "testScript"] as const) if (!next[key]?.trim()) delete next[key];
  if (!next.auth) delete next.auth;
  return Object.keys(next).length ? folderText(next) : "";
}

export const describeFolder = (folder: string) => (folder ? `the folder "${folder}"` : "the collection");

/** The folders a request sits in, nearest first, ending with `""` (the collection itself): "a/b/Req" gives ["a/b", "a", ""]. */
export function foldersAbove(name: string): string[] {
  const parts = name.split("/").slice(0, -1);
  const out: string[] = [];
  for (let n = parts.length; n > 0; n--) out.push(parts.slice(0, n).join("/"));
  out.push("");
  return out;
}

/** Reads the text of a folder's settings file: `""` when it has none. */
export type FolderLoader = (folder: string) => Promise<string>;

export type Resolved = {
  /** What to send: the request's own auth, or the one it inherits (no auth when nothing above sets one). */
  auth: unknown;
  /** Where an inherited auth came from ("the folder \"a/b\"", "the collection"); `""` when it inherits and nothing above sets one; null when it isn't inheriting. */
  from: string | null;
};

/**
 * What auth the request `name` really uses. Anything but "inherit" is used as it is, without looking at a folder. "Inherit"
 * takes the nearest folder above that sets one, or else the collection's; a folder that is itself set to inherit passes
 * the question up. A folder file that can't be read or isn't valid throws, so a request is never sent without the auth
 * somebody set because its file was broken.
 */
export async function resolveAuth(auth: unknown, name: string, load: FolderLoader): Promise<Resolved> {
  if (!isObj(auth) || auth.type !== "inherit") return { auth, from: null };
  for (const folder of foldersAbove(name)) {
    const own = parseFolder(await load(folder), folder).auth;
    if (own && own.type !== "inherit") return { auth: own, from: describeFolder(folder) };
  }
  return { auth: { type: "none" }, from: "" };
}

/** The variables of each folder above the request `name`, nearest first, ending with the collection's own (`""`). */
export async function folderVariables(name: string, load: FolderLoader): Promise<{ folder: string; text: string }[]> {
  return Promise.all(foldersAbove(name).map(async (folder) => ({ folder, text: parseFolder(await load(folder), folder).variables ?? "" })));
}

export type FolderScript = { folder: string; preScript?: string; testScript?: string };

/** The scripts around the request `name`, in the order they run: the collection's, then each folder's going down. */
export async function folderScripts(name: string, load: FolderLoader): Promise<FolderScript[]> {
  const all = await Promise.all(foldersAbove(name).reverse().map(async (folder) => ({ folder, ...parseFolder(await load(folder), folder) })));
  return all.filter((f) => f.preScript || f.testScript).map(({ folder, preScript, testScript }) => ({ folder, preScript, testScript }));
}

/** A loader that reads each folder once (a collection run asks for the same folders over and over). */
export function cachedLoader(load: FolderLoader): FolderLoader {
  const seen = new Map<string, Promise<string>>();
  return (folder) => seen.get(folder) ?? seen.set(folder, load(folder)).get(folder)!;
}
