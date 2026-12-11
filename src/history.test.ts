import { test } from "node:test";
import assert from "node:assert/strict";
import { addEntry, cleanHistory, filterHistory, groupByDay, MAX_BODY, type HistoryEntry } from "./history.ts";

const entry = (over: Partial<HistoryEntry> & { url?: string; method?: string; body?: string } = {}): HistoryEntry => {
  const { url = "{{base}}/users", method = "GET", body = "", ...rest } = over;
  return { id: Math.random().toString(36), at: "2026-12-11T10:00:00.000Z", request: { method, url, headers: "", bodyType: body ? "json" : "none", body, auth: { type: "none" } }, root: null, name: null, status: 200, ms: 12, ...rest };
};

test("the newest send goes first, and the oldest drop off past the limit", () => {
  let list: HistoryEntry[] = [];
  for (let i = 1; i <= 5; i++) list = addEntry(list, entry({ url: `/u/${i}` }), 3);
  assert.deepEqual(list.map((e) => e.request.url), ["/u/5", "/u/4", "/u/3"]);
});

test("a body too long to keep is left out, and the entry says so", () => {
  const [big] = addEntry([], entry({ body: "x".repeat(MAX_BODY + 1) }));
  assert.equal(big.request.body, "");
  assert.equal(big.bodyLeftOut, true);
  const [small] = addEntry([], entry({ body: '{"a":1}' }));
  assert.equal(small.request.body, '{"a":1}');
  assert.ok(!("bodyLeftOut" in small));
});

test("searching matches every word in the method, URL, request name or status", () => {
  const list = [entry({ method: "POST", url: "{{base}}/orders", name: "orders/Create", status: 201 }), entry({ url: "{{base}}/users/1", status: 404 }), entry({ url: "https://x.io/health" })];
  assert.deepEqual(filterHistory(list, "").length, 3);
  assert.deepEqual(filterHistory(list, "post").map((e) => e.request.url), ["{{base}}/orders"]);
  assert.deepEqual(filterHistory(list, "USERS 404").map((e) => e.request.url), ["{{base}}/users/1"]);
  assert.deepEqual(filterHistory(list, "create").map((e) => e.name), ["orders/Create"]);
  assert.deepEqual(filterHistory(list, "users 500"), []);
});

test("entries are grouped by day: today, yesterday, then the date", () => {
  const now = new Date(2026, 11, 11, 15, 0);
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  const groups = groupByDay([entry({ at: at(11, 14) }), entry({ at: at(11, 9) }), entry({ at: at(10, 23) }), entry({ at: at(8, 8) }), entry({ at: at(8, 7) })], now);
  assert.deepEqual(groups.map((g) => [g.day.replace(/\d{4}$/, "YYYY"), g.entries.length]).slice(0, 2), [["Today", 2], ["Yesterday", 1]]);
  assert.equal(groups.length, 3);
  assert.match(groups[2].day, /8/); // the date itself, written the way this computer writes dates
  assert.equal(groups[2].entries.length, 2);
});

test("a stored history that is broken or hand-edited is read as far as it makes sense", () => {
  assert.deepEqual(cleanHistory("nope"), []);
  assert.deepEqual(cleanHistory(null), []);
  const good = entry({ url: "/ok", error: "refused", status: 0 });
  const kept = cleanHistory([good, null, 5, { at: "x" }, { request: { method: "GET", url: "/no-time" } }, { at: "2026-01-01T00:00:00Z", request: { method: "GET", url: "/odd", headers: 5 }, status: "200" }]);
  assert.deepEqual(kept.map((e) => e.request.url), ["/ok", "/odd"]);
  assert.deepEqual(kept[0], good);
  assert.deepEqual([kept[1].request.headers, kept[1].request.bodyType, kept[1].status, kept[1].root, kept[1].id.length > 0], ["", "none", 0, null, true]);
});
