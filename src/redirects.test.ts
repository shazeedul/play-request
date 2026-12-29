import { test } from "node:test";
import assert from "node:assert/strict";
import { setCookies } from "./cookieJar.ts";
import { sendFollowing } from "./redirects.ts";

type Sent = Parameters<Parameters<typeof sendFollowing>[0]>[0];

/** A server that answers each send with the next of `answers`: status, and headers. */
function server(...answers: [number, [string, string][]?][]) {
  const sent: Sent[] = [];
  const send = async (p: Sent) => {
    sent.push(p);
    const [status, headers = []] = answers[Math.min(sent.length, answers.length) - 1];
    return { status, statusText: "", headers, body: "", size: 0, ms: 5 };
  };
  return { sent, send };
}
const request = { method: "POST", url: "{{base}}/login", headers: "Authorization: Bearer t\nX-A: 1", bodyType: "json", body: "{}", vars: "base: https://api.shop.test", auth: { type: "bearer", token: "t" } };

test("a cookie set during a redirect is kept and sent with the next hop", async () => {
  setCookies([]);
  const s = server([302, [["location", "/me"], ["set-cookie", "sid=abc; Path=/"]]], [200]);
  const res = await sendFollowing(s.send, request, true);
  assert.equal(res.status, 200);
  assert.equal(res.ms, 10);
  assert.deepEqual(s.sent.map((p) => [p.method, p.url, p.bodyType]), [["POST", "{{base}}/login", "json"], ["GET", "https://api.shop.test/me", "none"]]);
  assert.match(s.sent[1].headers, /Cookie: sid=abc/);
  assert.match(s.sent[1].headers, /Authorization: Bearer t/); // same site
  assert.ok(s.sent.every((p) => p.settings?.followRedirects === false));
  setCookies([]);
});

test("another site gets no credentials, and 307 keeps method and body", async () => {
  setCookies([]);
  const s = server([307, [["location", "https://other.test/x"]]], [200]);
  await sendFollowing(s.send, request, true);
  assert.deepEqual([s.sent[1].method, s.sent[1].body, s.sent[1].headers, s.sent[1].auth], ["POST", "{}", "X-A: 1", { type: "none" }]);
});

test("redirects off shows the 3xx, a loop stops, and a browser that hides headers follows by itself", async () => {
  const off = server([302, [["location", "/me"]]]);
  assert.equal((await sendFollowing(off.send, { ...request, settings: { followRedirects: false } }, true)).status, 302);
  assert.equal(off.sent.length, 1);
  await assert.rejects(sendFollowing(server([302, [["location", "/again"]]]).send, request, true), /more than 10 times/);
  const hidden = server([200]);
  await sendFollowing(hidden.send, request, false);
  assert.equal(hidden.sent[0].settings, undefined);
});
