import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRequest } from "./request.ts";
import { makeJwt, sign } from "./sign.ts";

const base = { method: "GET", headers: "", bodyType: "none", body: "", vars: "secret: wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" };
const aws = { type: "awsv4", accessKey: "AKIDEXAMPLE", secretKey: "{{secret}}", region: "us-east-1", service: "service", sessionToken: "" };
const at = new Date("2015-08-30T12:36:00Z");
const signature = (p: { headers: string }) => /Signature=(\w+)/.exec(p.headers)?.[1];

// The expected values are from AWS's published Signature v4 test suite.
test("AWS Signature v4 matches AWS's test vectors", () => {
  const plain = sign({ ...base, url: "https://example.amazonaws.com/", auth: aws }, at);
  assert.equal(signature(plain), "5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31");
  assert.match(plain.headers, /^X-Amz-Date: 20150830T123600Z\nAuthorization: AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/service\/aws4_request, SignedHeaders=host;x-amz-date,/);
  const query = sign({ ...base, url: "https://example.amazonaws.com/?Param2=value2&Param1=value1", auth: aws }, at);
  assert.equal(signature(query), "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500");
  assert.equal(query.url, "https://example.amazonaws.com/?Param1=value1&Param2=value2");
});

// The token is the well-known example from jwt.io.
test("JWT bearer signs the payload and goes through prepareRequest", () => {
  const payload = '{"sub":"1234567890","name":"John Doe","iat":1516239022}';
  const token = makeJwt("HS256", "your-256-bit-secret", payload);
  assert.ok(token.endsWith(".SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c"), token);
  const p = { ...base, url: "http://x", auth: { type: "jwt", algorithm: "HS256", secret: "your-256-bit-secret", payload, prefix: "Bearer" } };
  assert.deepEqual(prepareRequest(p).headers, [["Authorization", `Bearer ${token}`]]);
  assert.deepEqual(prepareRequest({ ...p, headers: "Authorization: mine" }).headers, [["Authorization", "mine"]]);
  assert.throws(() => sign({ ...p, auth: { ...p.auth, payload: "{" } }), /isn't valid JSON/);
});

// The example from Twitter's "Creating a signature" page.
test("OAuth 1.0 signs the query and the form body", () => {
  const auth = {
    type: "oauth1",
    consumerKey: "xvz1evFS4wEEPTGEFPHBog",
    consumerSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
    token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
    tokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
    algorithm: "HMAC-SHA1",
  };
  const p = sign(
    { ...base, method: "POST", url: "https://api.twitter.com/1.1/statuses/update.json?include_entities=true", bodyType: "urlencoded", body: "status: Hello Ladies + Gentlemen, a signed OAuth request!", auth },
    new Date(1318622958000),
    "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
  );
  assert.match(p.headers, /^Authorization: OAuth .*oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/);
});

test("S3 is sent the path it signed, with every reserved character encoded", () => {
  const out = sign({ method: "GET", url: "http://s3.test/bucket/a b+é (1)=$!.txt?x=1", headers: "", bodyType: "none", body: "", vars: "", auth: { type: "awsv4", accessKey: "a", secretKey: "b", service: "s3" } });
  assert.equal(out.url, "http://s3.test/bucket/a%20b%2B%C3%A9%20%281%29%3D%24%21.txt?x=1");
  const again = sign({ ...out, headers: "", auth: { type: "awsv4", accessKey: "a", secretKey: "b", service: "s3" } });
  assert.equal(again.url, out.url); // already encoded: not encoded twice
});
