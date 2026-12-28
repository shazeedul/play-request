import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, type ScriptContext } from "./scriptCore.ts";

test("scripts can require the extra libraries", async () => {
  const ctx: ScriptContext = { kind: "prerequest", requestName: "r", request: { method: "GET", url: "http://x", headers: "", bodyType: "none", body: "" }, vars: "", local: {}, data: {} };
  const source = `
    const Ajv = require("ajv");
    pm.environment.set("ajv", new Ajv().validate({ type: "number" }, 1));
    pm.environment.set("html", require("cheerio").load("<b>hi</b>")("b").text());
    pm.environment.set("day", require("moment")("2026-12-28").format("dddd"));
    require("xml2js").parseString("<a><b>1</b></a>", (err, r) => pm.environment.set("xml", r.a.b[0]));
  `;
  const r = await execute(source, ctx, { sendRequest: async () => assert.fail() });
  assert.equal(r.error, "");
  assert.deepEqual(r.env.set, { ajv: "true", html: "hi", day: "Monday", xml: "1" });
});

test("a script may declare the names it is already given", async () => {
  const ctx: ScriptContext = { kind: "prerequest", requestName: "r", request: { method: "GET", url: "http://x", headers: "", bodyType: "none", body: "" }, vars: "", local: {}, data: {} };
  const r = await execute('const _ = require("lodash"); let CryptoJS = require("crypto-js"); const postman = 1; pm.environment.set("n", _.sum([1, 2])); // done', ctx, { sendRequest: async () => assert.fail() });
  assert.equal(r.error, "");
  assert.deepEqual(r.env.set, { n: "3" });
});
