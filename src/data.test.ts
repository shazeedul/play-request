import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDataFile } from "./data.ts";

test("CSV: header row, quotes, escaped quotes, commas and line breaks inside values, Windows line endings, BOM", () => {
  const csv = '﻿name,city,note\r\nAnn,Dhaka,plain\r\n"Smith, Bo","New ""York""","two\nlines"\r\n\r\nCy,,last';
  assert.deepEqual(parseDataFile("people.csv", csv), [
    { name: "Ann", city: "Dhaka", note: "plain" },
    { name: "Smith, Bo", city: 'New "York"', note: "two\nlines" },
    { name: "Cy", city: "", note: "last" },
  ]);
});

test("CSV: short rows give empty values, extra values and empty column names are ignored, spaces in the header are trimmed", () => {
  assert.deepEqual(parseDataFile("a.csv", " id , name ,,x\n1\n2,Bo,ignored,y,extra\n"), [
    { id: "1", name: "", x: "" },
    { id: "2", name: "Bo", x: "y" },
  ]);
  assert.deepEqual(parseDataFile("a.csv", "a,b\n1,2"), [{ a: "1", b: "2" }]); // no trailing newline
  // In a one-column file a line holding only an empty value can't be told from a blank line, so it is skipped.
  assert.deepEqual(parseDataFile("a.csv", 'a\n"x""y"\n""\n'), [{ a: 'x"y' }]);
});

test("JSON: an array of objects, values made into text, file type found from the name or the content", () => {
  const json = '[{"id":1,"ok":true,"none":null,"tags":["a","b"],"obj":{"k":1},"s":"text"}]';
  const expected = [{ id: "1", ok: "true", none: "", tags: '["a","b"]', obj: '{"k":1}', s: "text" }];
  assert.deepEqual(parseDataFile("d.json", json), expected);
  assert.deepEqual(parseDataFile("data.txt", json), expected); // starts with [ so it is read as JSON
  assert.deepEqual(parseDataFile("d.csv", "a\n[1]"), [{ a: "[1]" }]); // but a .csv name wins
});

test("data file problems say what is wrong", () => {
  assert.throws(() => parseDataFile("a.csv", ""), /CSV data file is empty/);
  assert.throws(() => parseDataFile("a.csv", "a,b\n"), /no rows/);
  assert.throws(() => parseDataFile("a.csv", 'a\n"never closed'), /never closed/);
  assert.throws(() => parseDataFile("a.csv", "a:b\n1"), /column name "a:b"/);
  assert.throws(() => parseDataFile("a.json", "{nope"), /isn't valid JSON/);
  assert.throws(() => parseDataFile("a.json", '{"a":1}'), /array of objects/);
  assert.throws(() => parseDataFile("a.json", "[1,2]"), /array of objects/);
  assert.throws(() => parseDataFile("a.json", "[]"), /no rows/);
  assert.throws(() => parseDataFile("a.json", '[{"bad:key":1}]'), /column name "bad:key"/);
});
