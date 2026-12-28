// `play-request lint`: what would go wrong in a collection, found without sending anything.
import { parseFolder } from "../src/inherit.ts";
import { normalizeRequest } from "../src/runner.ts";
import type { Source } from "./inputs.ts";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const AsyncFunction = (async () => {}).constructor as new (body: string) => unknown;

/** A script is the body of an async function. It is only compiled here, never run. */
function syntaxError(script: string): string | null {
  try {
    new AsyncFunction(script);
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** A JSON body may hold {{variables}}, quoted or not, so stand a number in for each. */
function jsonError(body: string): string | null {
  try {
    if (body.trim()) JSON.parse(body.replace(/\{\{[^{}]*\}\}/g, "0"));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** One line per problem, as `name: what is wrong`. */
export async function lint(source: Source): Promise<string[]> {
  const out: string[] = [];
  const folders = new Set([""]);
  for (const name of source.names) {
    const parts = name.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
    const say = (what: string) => out.push(`${name}: ${what}`);
    let file: unknown;
    try {
      file = await source.load(name);
    } catch (e) {
      say(`the file can't be read: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (typeof file !== "object" || file === null || Array.isArray(file)) {
      say("the file isn't a request");
      continue;
    }
    const req = normalizeRequest(file);
    if (!req.url.trim()) say("no URL");
    if (!METHODS.includes(req.method)) say(`unknown method "${req.method}"`);
    const body = req.bodyType === "json" ? jsonError(req.body) : null;
    if (body) say(`the JSON body isn't valid: ${body}`);
    for (const [label, script] of [["pre-request", req.preScript], ["test", req.testScript]] as const) {
      const error = syntaxError(script);
      if (error) say(`the ${label} script doesn't compile: ${error}`);
    }
  }
  for (const folder of folders) {
    try {
      const text = await source.loadFolder(folder);
      if (!text.trim()) continue;
      const settings = parseFolder(text, folder);
      for (const [label, script] of [["pre-request", settings.preScript], ["test", settings.testScript]] as const) {
        const error = syntaxError(script ?? "");
        if (error) out.push(`${folder ? folder + "/" : ""}folder.json: the ${label} script doesn't compile: ${error}`);
      }
    } catch (e) {
      out.push(`${folder ? folder + "/" : ""}folder.json: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}
