import { useState, type ReactNode } from "react";
import { OAuthPanel } from "./OAuthPanel";
import { DEFAULT_REDIRECT, type OAuthConfig } from "./oauth";

/** Mirrors `Auth` in src-tauri/src/http.rs; this is also the shape saved in `.req.json` files. */
export type Auth =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  // Sent without credentials first; the server's 401 challenge is then answered with them (see digest.ts).
  | { type: "digest"; username: string; password: string }
  // Two sends on one connection (see ntlm.ts).
  | { type: "ntlm"; username: string; password: string; domain: string; workstation: string }
  | { type: "apiKey"; key: string; value: string; in: "header" | "query" }
  // Signed just before sending (see sign.ts).
  | { type: "awsv4"; accessKey: string; secretKey: string; region: string; service: string; sessionToken: string }
  | { type: "oauth1"; consumerKey: string; consumerSecret: string; token: string; tokenSecret: string; algorithm: "HMAC-SHA1" | "HMAC-SHA256" | "PLAINTEXT" }
  | { type: "jwt"; algorithm: "HS256" | "HS384" | "HS512"; secret: string; payload: string; prefix: string }
  // The settings are saved; the token never is (see oauth.ts).
  | ({ type: "oauth2" } & OAuthConfig)
  // Whatever the request's folder, or else the collection, says (see inherit.ts). Only a folder or collection can be asked to inherit too.
  | { type: "inherit" };

export const NO_AUTH: Auth = { type: "none" };

// Switching type starts from blank fields, so a secret typed under one type is never carried into another or saved.
const BLANK: Record<Auth["type"], Auth> = {
  none: NO_AUTH,
  inherit: { type: "inherit" },
  bearer: { type: "bearer", token: "" },
  basic: { type: "basic", username: "", password: "" },
  digest: { type: "digest", username: "", password: "" },
  ntlm: { type: "ntlm", username: "", password: "", domain: "", workstation: "" },
  apiKey: { type: "apiKey", key: "", value: "", in: "header" },
  awsv4: { type: "awsv4", accessKey: "", secretKey: "", region: "us-east-1", service: "execute-api", sessionToken: "" },
  oauth1: { type: "oauth1", consumerKey: "", consumerSecret: "", token: "", tokenSecret: "", algorithm: "HMAC-SHA1" },
  jwt: { type: "jwt", algorithm: "HS256", secret: "", payload: "{}", prefix: "Bearer" },
  oauth2: {
    type: "oauth2", grant: "client_credentials", tokenUrl: "", authUrl: "", clientId: "", clientSecret: "", scope: "",
    clientAuth: "basic", pkce: true, redirectUri: DEFAULT_REDIRECT,
  },
};

type Props = {
  auth: Auth;
  onChange: (a: Auth) => void;
  /** The active environment, for {{variables}} in OAuth 2.0 settings. */
  vars: string;
  /** The saved OAuth 2.0 token changed. */
  onToken: () => void;
  /** Whether "Inherit from parent" is offered: for a request or a folder, not for the collection itself. */
  inheritable?: boolean;
  /** Shown under the settings (what an inheriting request inherits). */
  children?: ReactNode;
  /** Where these settings are saved, for the hint. */
  savedIn?: string;
};

export function AuthEditor({ auth, onChange, vars, onToken, inheritable = true, children, savedIn = "the request file" }: Props) {
  const [show, setShow] = useState(false);
  const secret = show ? "text" : "password";

  return (
    <>
      <div className="bar">
        <select aria-label="Auth type" value={auth.type} onChange={(e) => onChange(BLANK[e.target.value as Auth["type"]])}>
          {inheritable && <option value="inherit">Inherit from parent</option>}
          <option value="none">No auth</option>
          <option value="bearer">Bearer token</option>
          <option value="basic">Basic auth</option>
          <option value="digest">Digest auth</option>
          <option value="ntlm">NTLM auth</option>
          <option value="apiKey">API key</option>
          <option value="oauth2">OAuth 2.0</option>
          <option value="awsv4">AWS Signature v4</option>
          <option value="jwt">JWT bearer</option>
          <option value="oauth1">OAuth 1.0</option>
        </select>

        {auth.type === "bearer" && (
          <input
            type={secret}
            aria-label="Token"
            placeholder="Token or {{token}}"
            autoComplete="off"
            value={auth.token}
            onChange={(e) => onChange({ ...auth, token: e.target.value })}
          />
        )}

        {(auth.type === "basic" || auth.type === "digest" || auth.type === "ntlm") && (
          <>
            <input
              aria-label="Username"
              placeholder="Username"
              autoComplete="off"
              spellCheck={false}
              value={auth.username}
              onChange={(e) => onChange({ ...auth, username: e.target.value })}
            />
            <input
              type={secret}
              aria-label="Password"
              placeholder="Password"
              autoComplete="off"
              value={auth.password}
              onChange={(e) => onChange({ ...auth, password: e.target.value })}
            />
          </>
        )}

        {auth.type === "ntlm" &&
          (
            [
              ["domain", "Domain (optional)"],
              ["workstation", "Workstation (optional)"],
            ] as const
          ).map(([field, label]) => (
            <input
              key={field}
              aria-label={label}
              placeholder={label}
              autoComplete="off"
              spellCheck={false}
              value={auth[field]}
              onChange={(e) => onChange({ ...auth, [field]: e.target.value })}
            />
          ))}

        {auth.type === "apiKey" && (
          <>
            <input
              aria-label="Key name"
              placeholder="X-Api-Key"
              autoComplete="off"
              spellCheck={false}
              value={auth.key}
              onChange={(e) => onChange({ ...auth, key: e.target.value })}
            />
            <input
              type={secret}
              aria-label="Key value"
              placeholder="Value or {{apiKey}}"
              autoComplete="off"
              value={auth.value}
              onChange={(e) => onChange({ ...auth, value: e.target.value })}
            />
            <select
              aria-label="Add key to"
              value={auth.in}
              onChange={(e) => onChange({ ...auth, in: e.target.value as "header" | "query" })}
            >
              <option value="header">Header</option>
              <option value="query">Query param</option>
            </select>
          </>
        )}

        {auth.type === "awsv4" &&
          (
            [
              ["accessKey", "Access key", "text"],
              ["secretKey", "Secret key", secret],
              ["region", "Region", "text"],
              ["service", "Service", "text"],
              ["sessionToken", "Session token (optional)", secret],
            ] as const
          ).map(([field, label, type]) => (
            <input
              key={field}
              type={type}
              aria-label={label}
              placeholder={label}
              autoComplete="off"
              spellCheck={false}
              value={auth[field]}
              onChange={(e) => onChange({ ...auth, [field]: e.target.value })}
            />
          ))}

        {auth.type === "oauth1" && (
          <>
            {(
              [
                ["consumerKey", "Consumer key", "text"],
                ["consumerSecret", "Consumer secret", secret],
                ["token", "Access token", secret],
                ["tokenSecret", "Token secret", secret],
              ] as const
            ).map(([field, label, type]) => (
              <input
                key={field}
                type={type}
                aria-label={label}
                placeholder={label}
                autoComplete="off"
                spellCheck={false}
                value={auth[field]}
                onChange={(e) => onChange({ ...auth, [field]: e.target.value })}
              />
            ))}
            <select aria-label="Signature method" value={auth.algorithm} onChange={(e) => onChange({ ...auth, algorithm: e.target.value as "HMAC-SHA1" })}>
              <option>HMAC-SHA1</option>
              <option>HMAC-SHA256</option>
              <option>PLAINTEXT</option>
            </select>
          </>
        )}

        {auth.type === "jwt" && (
          <>
            <select aria-label="JWT algorithm" value={auth.algorithm} onChange={(e) => onChange({ ...auth, algorithm: e.target.value as "HS256" })}>
              <option>HS256</option>
              <option>HS384</option>
              <option>HS512</option>
            </select>
            <input type={secret} aria-label="JWT secret" placeholder="Secret or {{secret}}" autoComplete="off" value={auth.secret} onChange={(e) => onChange({ ...auth, secret: e.target.value })} />
            <input aria-label="Header prefix" placeholder="Header prefix" spellCheck={false} value={auth.prefix} onChange={(e) => onChange({ ...auth, prefix: e.target.value })} />
          </>
        )}

        {auth.type !== "none" && auth.type !== "inherit" && (
          <label>
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show
          </label>
        )}
      </div>

      {auth.type === "oauth2" && (
        <OAuthPanel
          auth={auth}
          onChange={(a) => onChange({ type: "oauth2", ...a })}
          vars={vars}
          onToken={onToken}
          show={show}
        />
      )}

      {auth.type === "jwt" && (
        <textarea
          className="script"
          aria-label="JWT payload"
          placeholder='{"sub": "{{userId}}"}'
          spellCheck={false}
          value={auth.payload}
          onChange={(e) => onChange({ ...auth, payload: e.target.value })}
        />
      )}

      {auth.type === "digest" && (
        <p className="hint">
          The request is sent once without credentials; when the server answers 401 with a Digest challenge, it is sent again with the
          answer to it (MD5 and SHA-256, qop auth).
        </p>
      )}

      {auth.type === "ntlm" && (
        <p className="hint">
          NTLMv2: the request is sent twice over one connection, answering the server's challenge. The web app needs the local agent for this.
        </p>
      )}

      {auth.type !== "none" && auth.type !== "inherit" && (
        <p className="hint">
          {auth.type === "oauth2" ? `These settings are saved in ${savedIn}; the token is not.` : `Saved in ${savedIn}.`} To keep a
          secret out of it, put it in an environment variable and use <code>{"{{name}}"}</code> here. An Authorization header typed under
          Headers takes priority over this tab.
        </p>
      )}

      {children}
    </>
  );
}
