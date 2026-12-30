// AWS Signature v4, OAuth 1.0 and JWT bearer auth. All are worked out here, above `send`, and put on the request as ordinary
// headers, so the desktop app, the web app, the command line and code snippets all sign the same way.
import * as C from "crypto-es";
import { prepareRequest, type Payload } from "./request.ts";
import { resolveVars } from "./vars.ts";
import { graphqlToJson } from "./graphql.ts";

type Fields = Record<string, string | undefined>;

export const isSigned = (auth: unknown) => {
  const type = (auth as { type?: unknown } | null)?.type;
  return type === "awsv4" || type === "jwt" || type === "oauth1";
};

const base64url = (s: unknown) => String(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const hex = (v: unknown) => String(v);
/** RFC 3986 encoding, as AWS wants it: encodeURIComponent leaves !'()* alone. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export function makeJwt(algorithm: string, secret: string, payload: string): string {
  const hmac = { HS256: C.HmacSHA256, HS384: C.HmacSHA384, HS512: C.HmacSHA512 }[algorithm];
  if (!hmac) throw new Error(`Unsupported JWT algorithm "${algorithm}".`);
  let claims: unknown;
  try {
    claims = JSON.parse(payload.trim() || "{}");
  } catch {
    throw new Error("The JWT payload isn't valid JSON.");
  }
  const part = (v: unknown) => base64url(C.Base64.stringify(C.Utf8.parse(JSON.stringify(v))));
  const head = `${part({ alg: algorithm, typ: "JWT" })}.${part(claims)}`;
  return `${head}.${base64url(C.Base64.stringify(hmac(head, secret)))}`;
}

const newNonce = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** The request with `awsv4`, `oauth1` or `jwt` auth turned into headers (and `auth: none`); any other request as it is. */
export function sign<T extends Payload>(request: T, now = new Date(), nonce = newNonce()): T {
  const p = graphqlToJson(request); // what is signed is what is sent
  if (!isSigned(p.auth)) return p;
  const auth = p.auth as Fields;
  const fill = (s: string | undefined) => resolveVars(s ?? "", p.vars);
  const plain = { ...p, auth: { type: "none" } };
  const ready = prepareRequest(plain);
  const typed = (name: string) => ready.headers.some(([k]) => k.toLowerCase() === name);
  // A header typed by hand wins over the Auth tab, as with every other kind of auth.
  if (typed("authorization")) return plain;
  const add = (url: string, headers: [string, string][]) => ({ ...plain, url, headers: [p.headers, ...headers.map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join("\n") });

  if (auth.type === "jwt") {
    const token = makeJwt(auth.algorithm ?? "HS256", fill(auth.secret), fill(auth.payload));
    const prefix = fill(auth.prefix).trim();
    return add(p.url, [["Authorization", prefix ? `${prefix} ${token}` : token]]);
  }

  if (auth.type === "oauth1") {
    const method = auth.algorithm || "HMAC-SHA1";
    const [consumerKey, consumerSecret, token, tokenSecret] = [auth.consumerKey, auth.consumerSecret, auth.token, auth.tokenSecret].map((v) => fill(v).trim());
    if (!consumerKey) throw new Error("OAuth 1.0 needs a consumer key.");
    const oauth: [string, string][] = [
      ["oauth_consumer_key", consumerKey],
      ["oauth_nonce", nonce],
      ["oauth_signature_method", method],
      ["oauth_timestamp", String(Math.floor(now.getTime() / 1000))],
      ...(token ? [["oauth_token", token] as [string, string]] : []),
      ["oauth_version", "1.0"],
    ];
    const key = `${enc(consumerSecret)}&${enc(tokenSecret)}`;
    let signature = key; // PLAINTEXT
    if (method !== "PLAINTEXT") {
      const hmac = { "HMAC-SHA1": C.HmacSHA1, "HMAC-SHA256": C.HmacSHA256 }[method];
      if (!hmac) throw new Error(`Unsupported OAuth 1.0 signature method "${method}".`);
      const url = new URL(ready.url);
      const form = p.bodyType === "urlencoded" ? [...new URLSearchParams(ready.body ?? "")] : [];
      const all = [...url.searchParams, ...form, ...oauth]
        .map(([k, v]) => [enc(k), enc(v)])
        .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
      const base = [p.method.toUpperCase(), enc(url.origin + url.pathname), enc(all)].join("&");
      signature = C.Base64.stringify(hmac(base, key)) as string;
    }
    const header = [...oauth, ["oauth_signature", signature]].map(([k, v]) => `${k}="${enc(v)}"`).join(", ");
    return add(p.url, [["Authorization", `OAuth ${header}`]]);
  }

  const [accessKey, secretKey, region, service, sessionToken] = [auth.accessKey, auth.secretKey, auth.region, auth.service, auth.sessionToken].map((v) => fill(v).trim());
  if (!accessKey || !secretKey) throw new Error("AWS Signature needs an access key and a secret key.");
  const url = new URL(ready.url);
  const s3 = (service || "execute-api") === "s3";
  // What is signed is exactly what is sent: the query is rewritten in the form AWS signs.
  const query = url.search
    .slice(1)
    .split("&")
    .filter(Boolean)
    .map((pair) => {
      const at = pair.indexOf("=");
      return [enc(dec(at < 0 ? pair : pair.slice(0, at))), enc(dec(at < 0 ? "" : pair.slice(at + 1)))];
    })
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : 1) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  url.search = query;

  // A body made of files isn't read here, so its hash isn't known; only S3 takes a request without one.
  const files = p.bodyType === "binary" || p.bodyType === "formdata";
  if (files && !s3) throw new Error("AWS Signature can't sign a file or multipart body, except for S3.");
  const bodyHash = files ? "UNSIGNED-PAYLOAD" : hex(C.SHA256(ready.body ?? ""));
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = time.slice(0, 8);

  const added: [string, string][] = [["X-Amz-Date", time]];
  if (sessionToken) added.push(["X-Amz-Security-Token", sessionToken]);
  if (s3) added.push(["X-Amz-Content-Sha256", bodyHash]);
  // Only the host and the x-amz headers are signed, so headers the engine adds or rewrites can't break the signature.
  const signed = [["host", url.host], ...added, ...ready.headers.filter(([k]) => /^x-amz-/i.test(k))]
    .map(([k, v]) => [k.toLowerCase(), v.trim().replace(/\s+/g, " ")])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const names = signed.map(([k]) => k).join(";");
  // S3 signs the path as it is sent, and its servers encode every reserved character before comparing, so the path is
  // sent that way too. Every other service signs the sent path encoded once more.
  if (s3) url.pathname = url.pathname.split("/").map((part) => enc(dec(part))).join("/");
  const path = s3 ? url.pathname : url.pathname.split("/").map(enc).join("/");
  const canonical = [p.method.toUpperCase(), path, query, ...signed.map(([k, v]) => `${k}:${v}`), "", names, bodyHash].join("\n");
  const scope = `${day}/${region || "us-east-1"}/${service || "execute-api"}/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", time, scope, hex(C.SHA256(canonical))].join("\n");
  const key = scope.split("/").reduce<Parameters<typeof C.HmacSHA256>[1]>((k, part) => C.HmacSHA256(part, k), `AWS4${secretKey}`);
  added.push(["Authorization", `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${names}, Signature=${hex(C.HmacSHA256(toSign, key))}`]);
  return add(url.href, added);
}
