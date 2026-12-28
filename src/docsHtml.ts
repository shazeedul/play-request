// A collection as one static page of documentation, made to be shared: no script, and no auth values or variable values.
// Headers and query parameters that look like secrets are hidden; bodies and example responses are shown as they are.
import { describeFolder, parseFolder } from "./inherit.ts";

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const SECRET = /auth|cookie|token|secret|passw|api[-_]?key|signature/i;
/** A literal value under a secret-looking name is hidden; a `{{variable}}` says nothing, so it stays. */
const hide = (name: string, value: string) => (SECRET.test(name) && value && !/^(\w+ )?\{\{[^}]*\}\}$/.test(value) ? "••••••" : value);
const hideUrl = (url: string) =>
  url.replace(/\/\/[^/@?#]*:[^/@?#]*@/, "//••••••@").replace(/([?&#])([^=&#]*)=([^&#]*)/g, (_, sep: string, k: string, v: string) => `${sep}${k}=${hide(k, v)}`);
const hideLines = (headers: string) =>
  headers
    .split("\n")
    .filter((l) => l.trim() && !l.trim().startsWith("//"))
    .map((l) => {
      const at = l.indexOf(":");
      return at < 0 ? l : `${l.slice(0, at)}: ${hide(l.slice(0, at), l.slice(at + 1).trim())}`;
    })
    .join("\n");

const block = (title: string, text: string) => (text ? `<h4>${title}</h4><pre>${esc(text)}</pre>` : "");

const STYLE = `body{font:14px/1.6 system-ui,sans-serif;margin:2rem auto;max-width:56rem;padding:0 1rem}
pre{background:#f4f4f6;padding:.6rem .8rem;border-radius:6px;overflow:auto;white-space:pre-wrap;word-break:break-word}
h3{margin-top:2rem}h4{margin:.8rem 0 .2rem}code{word-break:break-all}`;

/** `requests` are the request files (as saved) by name, in list order; `folders` the folder.json files by folder path. */
export function docsHtml(name: string, requests: { path: string; text: string }[], folders: { path: string; text: string }[]): { text: string; notes: string[] } {
  const skipped: string[] = [];
  const variables = new Set<string>();
  for (const f of folders) {
    try {
      for (const line of (parseFolder(f.text, f.path).variables ?? "").split("\n")) {
        if (line.includes(":") && !line.trim().startsWith("//")) variables.add(line.slice(0, line.indexOf(":")).trim());
      }
    } catch {
      skipped.push(`${describeFolder(f.path)}'s folder.json`);
    }
  }

  const toc: string[] = [];
  const sections: string[] = [];
  let group = "";
  for (const { path, text } of requests) {
    let file: unknown;
    try {
      file = JSON.parse(text);
    } catch {
      file = null;
    }
    if (!isObj(file)) {
      skipped.push(path);
      continue;
    }
    const cut = path.lastIndexOf("/");
    const folder = path.slice(0, Math.max(cut, 0));
    if (folder !== group) {
      group = folder;
      if (folder) sections.push(`<h2>${esc(folder)}</h2>`);
    }
    const id = `r${toc.length}`;
    const method = str(file.method) || "GET";
    toc.push(`<li><a href="#${id}">${esc(method)} ${esc(path)}</a></li>`);
    const auth = isObj(file.auth) ? str(file.auth.type) : "";
    const examples = (Array.isArray(file.examples) ? file.examples : []).filter(isObj).map((e) => {
      const res = isObj(e.response) ? e.response : {};
      const headers = (Array.isArray(res.headers) ? res.headers : []).map((h) => (Array.isArray(h) ? `${str(h[0])}: ${hide(str(h[0]), str(h[1]))}` : "")).join("\n");
      return block(`Example: ${esc(str(e.name))} (${esc(`${str(res.status)} ${str(res.statusText)}`)})`, [headers, str(res.body)].filter(Boolean).join("\n\n"));
    });
    const bodyType = str(file.bodyType);
    sections.push(
      `<h3 id="${id}">${esc(path.slice(cut + 1))}</h3><p><strong>${esc(method)}</strong> <code>${esc(hideUrl(str(file.url)))}</code></p>` +
        (auth && auth !== "none" ? `<p>Auth: ${auth === "inherit" ? "the folder's or collection's" : esc(auth)}</p>` : "") +
        block("Headers", hideLines(str(file.headers))) +
        (bodyType && bodyType !== "none" ? block(`Body (${esc(bodyType)})`, str(file.body)) : "") +
        examples.join(""),
    );
  }

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(name)}</title><style>${STYLE}</style></head>
<body><h1>${esc(name)}</h1>
${variables.size ? `<p>Variables: ${[...variables].map((v) => `<code>${esc(v)}</code>`).join(", ")}</p>\n` : ""}<ul>${toc.join("")}</ul>
${sections.join("\n")}
</body></html>
`;
  const notes = ["Auth and variable values are left out; request bodies and example responses are shown as they are, so read the page before sharing it."];
  if (skipped.length) notes.push(`Left out because the file isn't valid JSON: ${skipped.join(", ")}.`);
  return { text: html, notes };
}
