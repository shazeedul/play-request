import { test } from "node:test";
import assert from "node:assert/strict";
import { waitForCallback, type Listen } from "./oauthCallback.ts";

const sends =
  (...urls: string[]): Listen =>
  (on) => {
    queueMicrotask(() => urls.forEach(on));
    return () => {};
  };
const wait = (listen: Listen, signal = new AbortController().signal) => waitForCallback(listen, "s1", 5, signal);

test("only the redirect with our state counts", async () => {
  assert.equal(await wait(sends("https://a/cb?code=bad&state=other", "https://a/cb?code=good&state=s1")), "good");
  await assert.rejects(wait(sends("https://a/cb?state=s1&error=access_denied")), /access_denied/);
  const stop = new AbortController();
  stop.abort();
  await assert.rejects(wait(sends(), stop.signal), /cancelled/);
});
