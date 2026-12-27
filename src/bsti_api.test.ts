import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePostman, type Imported } from "./postman.ts";
import { readFileSync } from "node:fs";

test("BSTI_API collection parses correctly", () => {
  const collectionPath = "C:\\Users\\ORANGEBD\\Downloads\\BSTI_API.postman_collection.json";
  const collectionJson = readFileSync(collectionPath, "utf8");
  const parsed = parsePostman(collectionJson);
  console.log("Parsed object keys:", Object.keys(parsed));
  console.log("Item property:", parsed.item);
  console.log("Requests property:", parsed.requests);
  // Try to count requests from the 'requests' property instead of 'item'
  const requestCount = (parsed.requests || []).filter((req: any) => req !== undefined).length;
  console.log("Requests count:", requestCount);
  assert.ok(requestCount > 0, "Collection should contain at least one request");
});