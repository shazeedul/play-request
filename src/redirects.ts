// Redirects are followed here, one send per hop, so that the cookie jar sees what every hop sets and each hop sends the
// cookies that belong to its own address. The engines (Rust, Node's fetch) would only show the last answer.
import { store, withCookies } from "./cookieJar.ts";
import type { Payload } from "./request.ts";
import type { ScriptResponseData } from "./scriptCore.ts";
import { sign } from "./sign.ts";
import { resolveVars } from "./vars.ts";

const MAX_HOPS = 10;
const lines = (headers: string, drop: RegExp) => headers.split("\n").filter((l) => !drop.test(l)).join("\n");
const absolute = (text: string) => (/^https?:\/\//i.test(text) ? text : `http://${text}`);

/**
 * Sends with the jar's cookies (and any signature) added, and follows redirects as `payload.settings` says.
 * `visible` is false where a redirect can't be seen (a browser on its own): it follows and keeps cookies itself.
 */
export async function sendFollowing<P extends Payload>(send: (p: P) => Promise<ScriptResponseData>, payload: P, visible: boolean): Promise<ScriptResponseData> {
  if (!visible) return send(sign(withCookies(payload)));
  const follow = payload.settings?.followRedirects ?? true;
  let hop = payload;
  let ms = 0;
  for (let n = 0; n <= MAX_HOPS; n++) {
    const res = await send(sign(withCookies({ ...hop, settings: { ...hop.settings, followRedirects: false } })));
    store(hop.url, hop.vars, res.headers);
    ms += res.ms;
    const location = res.headers.find(([k]) => k.toLowerCase() === "location")?.[1];
    if (!follow || !location || ![301, 302, 303, 307, 308].includes(res.status)) return n ? { ...res, ms } : res;

    const from = new URL(absolute(resolveVars(hop.url, hop.vars).trim()));
    const to = new URL(location, from);
    const method = hop.method.toUpperCase();
    // As browsers and the engines do: 303, and a POST answered 301 or 302, go on as a GET without the body.
    if ((res.status === 303 && method !== "HEAD") || (method === "POST" && (res.status === 301 || res.status === 302))) {
      hop = { ...hop, method: "GET", bodyType: "none", body: "", headers: lines(hop.headers, /^\s*content-(type|length)\s*:/i) };
    }
    // Credentials meant for one site are not handed to another.
    if (to.origin !== from.origin) hop = { ...hop, auth: { type: "none" }, headers: lines(hop.headers, /^\s*(authorization|cookie|proxy-authorization|host)\s*:/i) };
    hop = { ...hop, url: to.href };
  }
  throw new Error(`The server redirected more than ${MAX_HOPS} times. Turn off Follow redirects in the request's settings to see where it goes.`);
}
