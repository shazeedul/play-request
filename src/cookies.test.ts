import { test } from "node:test";
import assert from "node:assert/strict";
import { cookiesOf } from "./cookies.ts";

test("each Set-Cookie header becomes a cookie, whatever the case of the header name", () => {
  const cookies = cookiesOf([
    ["Content-Type", "text/html"],
    ["Set-Cookie", "sid=abc123; Path=/; Domain=example.com; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Secure; HttpOnly; SameSite=Lax"],
    ["set-cookie", "theme=dark=blue; Max-Age=3600; Expires=Wed, 21 Oct 2026 07:28:00 GMT; Partitioned"],
    ["SET-COOKIE", "bare; path=/x"],
    ["Set-Cookie", "gone=; Max-Age=0"],
  ]);
  assert.deepEqual(cookies, [
    { name: "sid", value: "abc123", domain: "example.com", path: "/", expires: "Wed, 21 Oct 2026 07:28:00 GMT", flags: ["Secure", "HttpOnly", "SameSite=Lax"] },
    { name: "theme", value: "dark=blue", domain: "", path: "", expires: "in 3600 s", flags: ["Partitioned"] },
    { name: "", value: "bare", domain: "", path: "/x", expires: "", flags: [] },
    { name: "gone", value: "", domain: "", path: "", expires: "in 0 s", flags: [] },
  ]);
});

test("a response with no Set-Cookie header has no cookies", () => {
  assert.deepEqual(cookiesOf([]), []);
  assert.deepEqual(cookiesOf([["Content-Type", "x"], ["Cookie", "a=b"]]), []);
});
