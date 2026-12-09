/** One iteration's variables: column name -> value. */
export type DataRow = Record<string, string>;

const badName = (k: string) => /[:\r\n]/.test(k);
const asText = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  text = text.replace(/^﻿/, ""); // the byte-order mark Excel puts first
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') (field += '"'), i++; // "" inside quotes is one quote
      else quoted = false;
    } else if (c === '"' && field === "") quoted = true; // a quote only opens a quoted field at its start
    else if (c === ",") (row.push(field), (field = ""));
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (quoted) throw new Error("a quoted value in the CSV file is never closed");
  if (field !== "" || row.length) rows.push([...row, field]);
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === "")); // blank lines
}

function checkName(k: string) {
  if (badName(k)) throw new Error(`the column name "${k}" can't contain ":" or a line break`);
}

/**
 * Rows for a data-driven run, from a CSV file (first line = column names) or a JSON file (an array of objects).
 * Every value is text, because that is what a {{variable}} is.
 */
export function parseDataFile(fileName: string, text: string): DataRow[] {
  const json = /\.json$/i.test(fileName) || (!/\.csv$/i.test(fileName) && /^\s*[[{]/.test(text));
  let rows: DataRow[];
  if (json) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("the JSON data file isn't valid JSON");
    }
    if (!Array.isArray(parsed) || !parsed.every((r) => typeof r === "object" && r !== null && !Array.isArray(r))) {
      throw new Error('a JSON data file must be an array of objects, like [{"name": "Ann"}, {"name": "Bo"}]');
    }
    rows = parsed.map((r) =>
      Object.fromEntries(Object.entries(r as Record<string, unknown>).map(([k, v]) => (checkName(k), [k.trim(), asText(v)]))),
    );
  } else {
    const [header, ...body] = csvRows(text);
    if (!header) throw new Error("the CSV data file is empty");
    const names = header.map((h) => h.trim());
    names.forEach(checkName);
    rows = body.map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ""]).filter(([n]) => n !== "")));
  }
  if (!rows.length) throw new Error("the data file has no rows");
  return rows;
}
