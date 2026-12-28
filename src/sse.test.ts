import { test } from "node:test";
import assert from "node:assert/strict";
import { sseParser, type ServerEvent } from "./sse.ts";

test("events are read however the stream is cut", () => {
  const got: ServerEvent[] = [];
  const feed = sseParser((e) => got.push(e));
  for (const chunk of [": hi\r", "\nevent: tick\r\nda", "ta: 1\ndata:2\n", "\nid: 3\n\ndata: x\n\n"]) feed(chunk);
  assert.deepEqual(got, [{ event: "tick", data: "1\n2" }, { event: "message", data: "x" }]);
});
