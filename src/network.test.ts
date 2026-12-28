import { test } from "node:test";
import assert from "node:assert/strict";
import { NO_NETWORK, withNetwork } from "./network.ts";

test("network settings go with a send only when something is set", () => {
  const payload = { url: "x", settings: { timeoutSecs: 5 } };
  assert.equal(withNetwork(payload, NO_NETWORK), payload);
  assert.deepEqual(withNetwork(payload, { ...NO_NETWORK, proxy: "http://p:1" }).settings, { timeoutSecs: 5, network: { ...NO_NETWORK, proxy: "http://p:1" } });
});
