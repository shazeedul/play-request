export type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  /** Max-Age wins over Expires, as it does in a browser. */
  expires: string;
  /** Secure, HttpOnly, SameSite=…, Partitioned. */
  flags: string[];
};

/** The cookies a response sets, one per Set-Cookie header, as the server sent them (nothing is stored or sent back). */
export function cookiesOf(headers: [string, string][]): Cookie[] {
  return headers
    .filter(([k]) => k.toLowerCase() === "set-cookie")
    .map(([, line]) => {
      const [pair, ...attributes] = line.split(";");
      const eq = pair.indexOf("=");
      const cookie: Cookie = {
        name: eq < 0 ? "" : pair.slice(0, eq).trim(), // "flag" with no "=" is a value with no name, as browsers read it
        value: (eq < 0 ? pair : pair.slice(eq + 1)).trim(),
        domain: "",
        path: "",
        expires: "",
        flags: [],
      };
      let maxAge = "";
      for (const attribute of attributes) {
        const i = attribute.indexOf("=");
        const key = (i < 0 ? attribute : attribute.slice(0, i)).trim().toLowerCase();
        const value = i < 0 ? "" : attribute.slice(i + 1).trim();
        if (key === "domain") cookie.domain = value;
        else if (key === "path") cookie.path = value;
        else if (key === "expires") cookie.expires = value;
        else if (key === "max-age") maxAge = value;
        else if (key === "secure") cookie.flags.push("Secure");
        else if (key === "httponly") cookie.flags.push("HttpOnly");
        else if (key === "partitioned") cookie.flags.push("Partitioned");
        else if (key === "samesite") cookie.flags.push(`SameSite=${value}`);
      }
      if (maxAge) cookie.expires = `in ${maxAge} s`;
      return cookie;
    });
}
