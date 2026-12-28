import { test } from "node:test";
import assert from "node:assert/strict";
import { cookieHeader, cookies, setCookies, store, withCookies } from "./cookieJar.ts";

const set = (...values: string[]) => values.map((v): [string, string] => ["set-cookie", v]);

test("cookies go back to the site that set them, and only there", () => {
  setCookies([]);
  store("{{base}}/auth/login", "base: https://api.shop.test", set("sid=abc; Path=/; HttpOnly", "d=1; Domain=shop.test; Path=/", "p=2; Secure", "bad=1; Domain=other.test", "tld=1; Domain=test"));
  assert.deepEqual(cookies().map((c) => c.name), ["sid", "d", "p"]);
  assert.equal(cookieHeader("https://api.shop.test/auth/me", ""), "p=2; sid=abc; d=1");
  assert.equal(cookieHeader("https://api.shop.test/other", ""), "sid=abc; d=1");
  assert.equal(cookieHeader("https://www.shop.test/", ""), "d=1");
  assert.equal(cookieHeader("https://shop.test.evil.example/", ""), "");
  store("https://api.shop.test/", "", set("sid=; Max-Age=0; Path=/"));
  assert.deepEqual(cookies().map((c) => c.name), ["d", "p"]);
  const typed = { url: "https://api.shop.test/", headers: "Cookie: mine=1", vars: "" };
  assert.equal(withCookies(typed), typed);
  assert.equal(withCookies({ ...typed, headers: "" }).headers, "Cookie: d=1");
  setCookies([]);
});
