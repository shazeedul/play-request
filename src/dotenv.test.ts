import { test } from "node:test";
import assert from "node:assert/strict";
import { dotenvName, isDotenvFile, parseDotenv } from "./dotenv.ts";

test("KEY=value lines become environment lines; comments, blank lines and export are handled", () => {
  const r = parseDotenv("# database\nDB_HOST=localhost\n\nexport DB_PORT=5432\n  API_URL = https://x.io/v1  \nEMPTY=\n");
  assert.deepEqual(r, { vars: "DB_HOST: localhost\nDB_PORT: 5432\nAPI_URL: https://x.io/v1\nEMPTY: ", skipped: 0 });
});

test("quotes keep their contents; an unquoted value ends at ' #'", () => {
  const r = parseDotenv([
    'A="hello world"  # note',
    "B='single # not a comment'",
    "C=plain # a comment",
    "D=a#b",
    'E="say \\"hi\\""',
    "F='keeps \\n as typed'",
    'G="line1\\nline2"',
    "H=`tick`",
  ].join("\n"));
  assert.equal(
    r.vars,
    ["A: hello world", "B: single # not a comment", "C: plain", "D: a#b", 'E: say "hi"', "F: keeps \\n as typed", "G: line1 line2", "H: tick"].join("\n"),
  );
});

test("a quoted value can span lines (kept as one line of text); a later key wins; odd lines are counted", () => {
  const r = parseDotenv('KEY="first\nsecond\nthird"\nNEXT=1\nKEY=again\nthis is not a setting\n1BAD=x\nOK.dotted-name=v\r\nWIN=crlf\r\n');
  assert.deepEqual(r, { vars: "KEY: again\nNEXT: 1\nOK.dotted-name: v\nWIN: crlf", skipped: 2 });
  assert.equal(parseDotenv('A="never closed\nB=2').vars, "A: never closed B=2"); // an unclosed quote runs to the end, as dotenv does
  assert.deepEqual(parseDotenv("\uFEFFA=1"), { vars: "A: 1", skipped: 0 }); // a byte order mark
  assert.deepEqual(parseDotenv(""), { vars: "", skipped: 0 });
});

test("environment names and which files are .env files", () => {
  assert.equal(dotenvName(".env"), ".env");
  assert.equal(dotenvName("C:\\work\\.env.production"), "production");
  assert.equal(dotenvName("staging.env"), "staging");
  assert.equal(dotenvName("/a/b/.ENV.local"), "local");
  for (const yes of [".env", ".env.local", ".env.development.local", "staging.env", "a/b/.env", "C:\\x\\prod.env"]) assert.ok(isDotenvFile(yes), yes);
  for (const no of ["env.json", "environment.yaml", "a.env.json", "dotenv.txt", ".envrc"]) assert.ok(!isDotenvFile(no), no);
});
