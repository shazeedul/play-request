import { test } from "node:test";
import assert from "node:assert/strict";
import { DYNAMIC_NAMES, dynamicValue, fillAll, fillDynamic } from "./dynamic.ts";

// What each variable must look like. Every name has to appear here, so a new one can't be added without a check.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHAPES: Record<string, RegExp> = {
  $guid: UUID, $randomUUID: UUID, $timestamp: /^\d{10}$/, $isoTimestamp: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  $randomInt: /^(\d|\d\d|\d\d\d|1000)$/, $randomPrice: /^\d{1,4}\.\d\d$/, $randomAlphaNumeric: /^[A-Za-z0-9]$/, $randomBoolean: /^(true|false)$/,
  $randomPassword: /^[A-Za-z0-9]{15}$/, $randomSemver: /^\d+\.\d+\.\d+$/, $randomColor: /^[a-z]+$/, $randomHexColor: /^#[0-9a-f]{6}$/,
  $randomWord: /^[a-z]+$/, $randomWords: /^[a-z]+( [a-z]+){1,3}$/, $randomLoremWord: /^[a-z]+$/, $randomLoremWords: /^[a-z]+( [a-z]+){2,4}$/,
  $randomLoremSentence: /^[A-Z][a-z ]+\.$/, $randomLoremParagraph: /^[A-Z][a-z ]+\.( [A-Z][a-z ]+\.){2}$/,
  $randomIP: /^(\d{1,3}\.){3}\d{1,3}$/, $randomIPV6: /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/, $randomMACAddress: /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/,
  $randomProtocol: /^https?$/, $randomDomainWord: /^[a-z]+$/, $randomDomainSuffix: /^[a-z]+$/, $randomDomainName: /^[a-z]+\.[a-z]+$/,
  $randomUrl: /^https:\/\/[a-z]+\.[a-z]+$/, $randomUserName: /^[A-Za-z]+_[A-Za-z]+\d{1,2}$/,
  $randomEmail: /^[a-z]+_[a-z]+\d{1,2}@[a-z]+\.[a-z]+$/, $randomExampleEmail: /^[a-z]+_[a-z]+\d{1,2}@example\.(com|net|org)$/,
  $randomFirstName: /^[A-Z][a-z]+$/, $randomLastName: /^[A-Z][a-z]+$/, $randomFullName: /^[A-Z][a-z]+ [A-Z][a-z]+$/,
  $randomNamePrefix: /^(Mr|Mrs|Ms|Miss|Dr)$/, $randomNameSuffix: /^(Jr\.|Sr\.|II|III|MD|PhD)$/, $randomJobTitle: /^[A-Za-z ]+$/,
  $randomCompanyName: /^[A-Z][a-z]+ (LLC|Inc|Group|Ltd|& Sons)$/, $randomPhoneNumber: /^\d{3}-\d{3}-\d{4}$/, $randomCurrencyCode: /^[A-Z]{3}$/,
  $randomCity: /^[A-Za-z ]+$/, $randomCountry: /^[A-Za-z ]+$/, $randomCountryCode: /^[A-Z]{2}$/,
  $randomStreetName: /^[A-Z][a-z]+ (Street|Avenue|Road|Lane)$/, $randomStreetAddress: /^\d{1,4} [A-Z][a-z]+ (Street|Avenue|Road|Lane)$/,
  $randomLatitude: /^-?\d{1,2}\.\d{4}$/, $randomLongitude: /^-?\d{1,3}\.\d{4}$/,
  $randomDatePast: /^\d{4}-\d\d-\d\dT/, $randomDateFuture: /^\d{4}-\d\d-\d\dT/, $randomDateRecent: /^\d{4}-\d\d-\d\dT/,
  $randomMonth: /^[A-Z][a-z]+$/, $randomWeekday: /^[A-Z][a-z]+day$/,
};

test("every variable has a checked shape, and every value fits it (many samples each)", () => {
  assert.deepEqual([...DYNAMIC_NAMES].sort(), Object.keys(SHAPES).sort());
  for (const name of DYNAMIC_NAMES) {
    for (let i = 0; i < 300; i++) {
      const v = dynamicValue(name)!;
      assert.match(v, SHAPES[name], `${name} gave ${JSON.stringify(v)}`);
    }
  }
});

test("values are fresh each time, and ranges and times are right", () => {
  assert.notEqual(dynamicValue("$guid"), dynamicValue("$guid"));
  const ints = new Set(Array.from({ length: 2000 }, () => dynamicValue("$randomInt")));
  assert.ok(ints.size > 500); // spread across the range, not stuck on a few values
  assert.ok([...ints].every((v) => Number(v) >= 0 && Number(v) <= 1000));
  assert.ok(Math.abs(Number(dynamicValue("$timestamp")) - Date.now() / 1000) < 2);
  assert.ok(Math.abs(Date.parse(dynamicValue("$isoTimestamp")!) - Date.now()) < 2000);
  assert.ok(Date.parse(dynamicValue("$randomDatePast")!) < Date.now());
  assert.ok(Date.parse(dynamicValue("$randomDateFuture")!) > Date.now());
  assert.ok(Date.now() - Date.parse(dynamicValue("$randomDateRecent")!) < 86_400_000 + 1000);
  const octets = Array.from({ length: 500 }, () => dynamicValue("$randomIP")!.split(".").map(Number)).flat();
  assert.ok(octets.every((o) => o >= 0 && o <= 255));
  const lats = Array.from({ length: 500 }, () => Number(dynamicValue("$randomLatitude")));
  assert.ok(lats.every((l) => l >= -90 && l <= 90));
});

test("fillDynamic replaces known names only, each occurrence separately", () => {
  const out = fillDynamic('{"a":"{{$guid}}","b":"{{$guid}}","n":{{$randomInt}},"keep":"{{$notAThing}} {{name}} {{ $guid }} {$guid} {{$randomInt"}');
  const m = /^\{"a":"(.+?)","b":"(.+?)","n":(\d+),"keep":"\{\{\$notAThing\}\} \{\{name\}\} \{\{ \$guid \}\} \{\$guid\} \{\{\$randomInt"\}$/.exec(out);
  assert.ok(m, out);
  assert.match(m[1], UUID);
  assert.notEqual(m[1], m[2]);
  assert.equal(dynamicValue("constructor"), undefined); // not a way into Object.prototype
  assert.equal(dynamicValue("$toString"), undefined);
  assert.equal(fillDynamic("{{$constructor}}"), "{{$constructor}}");
});

test("fillAll walks requests, arrays and auth objects and leaves other values alone", () => {
  const req = { url: "https://x.io/{{$randomInt}}", n: 5, ok: true, nothing: null, headers: "X-Id: {{$guid}}", auth: { type: "bearer", token: "{{$randomPassword}}" }, list: ["{{$randomWord}}", 1] };
  const out = fillAll(req);
  assert.match(out.url, /^https:\/\/x\.io\/\d+$/);
  assert.match(out.headers, /^X-Id: [0-9a-f-]{36}$/);
  assert.match(out.auth.token, /^[A-Za-z0-9]{15}$/);
  assert.match(out.list[0] as string, /^[a-z]+$/);
  assert.deepEqual([out.n, out.ok, out.nothing, out.list[1], out.auth.type], [5, true, null, 1, "bearer"]);
  assert.ok(req.url.includes("{{$randomInt}}")); // the original is not modified
});
