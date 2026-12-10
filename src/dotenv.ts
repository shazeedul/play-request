// `.env` files: `KEY=value` lines, as used by dotenv and most frameworks. Read into an environment's `key: value` text.

export type Dotenv = { vars: string; /** lines that weren't `KEY=value` (blank lines and # comments don't count) */ skipped: number };

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s?(.*)$/;

/** Reads the text of a `.env` file. Later lines win over earlier ones with the same key. A value in quotes may span lines. */
export function parseDotenv(source: string): Dotenv {
  const lines = source.replace(/^\uFEFF/, "").split(/\r?\n/);
  const vars = new Map<string, string>();
  let skipped = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = LINE.exec(line);
    if (!m) {
      skipped++;
      continue;
    }
    const [, key] = m;
    let rest = m[2].trimStart();
    let value: string;
    const quote = rest[0] === '"' || rest[0] === "'" || rest[0] === "`" ? rest[0] : "";
    if (quote) {
      // up to the closing quote, on this line or a later one; what follows it (a comment) is dropped
      let body = rest.slice(1);
      let end = closing(body, quote);
      while (end < 0 && i + 1 < lines.length) {
        body += "\n" + lines[++i];
        end = closing(body, quote);
      }
      value = end < 0 ? body : body.slice(0, end);
      if (quote === '"') value = value.replace(/\\n/g, "\n").replace(/\\r/g, "\r").replace(/\\t/g, "\t").replace(/\\(["\\])/g, "$1");
    } else {
      rest = rest.replace(/\s+#.*$/, "").trim(); // an unquoted value ends at " #"
      value = rest;
    }
    vars.set(key, value.replace(/\s*[\r\n]+\s*/g, " ")); // an environment line holds one line of text
  }
  return { vars: [...vars].map(([k, v]) => `${k}: ${v}`).join("\n"), skipped };
}

/** Index of the quote that ends the value (an escaped one with a backslash doesn't, except in single quotes), or -1. */
function closing(body: string, quote: string): number {
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && quote !== "'") i++;
    else if (body[i] === quote) return i;
  }
  return -1;
}

/** An environment name for a file: `.env` stays `.env`, `.env.staging` and `staging.env` become `staging`. */
export function dotenvName(fileName: string): string {
  const name = fileName.split(/[\\/]/).pop() ?? fileName;
  if (name.toLowerCase() === ".env") return ".env";
  return name.replace(/^\.env\./i, "").replace(/\.env$/i, "") || ".env";
}

/** Whether a file name is a `.env` file: `.env`, `.env.local`, `staging.env`. */
export const isDotenvFile = (fileName: string) => /(^|[\\/])(\.env(\..+)?|.+\.env)$/i.test(fileName);
