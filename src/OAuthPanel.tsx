import { useState } from "react";
import { host } from "./host";
import { acquireToken } from "./oauthFlow";
import { fillVars, tokenStatus, tokenStore, type OAuthConfig } from "./oauth";

type Props = {
  auth: OAuthConfig;
  onChange: (a: OAuthConfig) => void;
  /** The active environment, for {{variables}} in these settings. */
  vars: string;
  /** Called when the saved token changed, so the rest of the app can pick it up. */
  onToken: () => void;
  /** Whether secrets are shown (the Show box lives in the Auth bar). */
  show: boolean;
};

export function OAuthPanel({ auth, onChange, vars, onToken, show }: Props) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [link, setLink] = useState("");
  const code = auth.grant === "authorization_code";
  const page = code ? (host.oauthRedirect?.() ?? null) : null;
  const set = (patch: Partial<OAuthConfig>) => onChange({ ...auth, ...patch });
  const store = tokenStore(localStorage);
  const token = store.get(fillVars(auth, vars));

  async function getToken() {
    setBusy(true);
    setMsg(null);
    try {
      await acquireToken(auth, vars, { interactive: true, force: true, onUrl: setLink });
      setMsg({ text: "Got a new token." });
      onToken();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), bad: true });
    } finally {
      setBusy(false);
      setLink("");
    }
  }

  const text = (label: string, key: keyof OAuthConfig, placeholder: string, secret = false) => (
    <input
      type={secret && !show ? "password" : "text"}
      aria-label={label}
      placeholder={placeholder}
      autoComplete="off"
      spellCheck={false}
      value={String(auth[key])}
      onChange={(e) => set({ [key]: e.target.value } as Partial<OAuthConfig>)}
    />
  );

  return (
    <div className="oauth">
      <div className="bar">
        <select aria-label="Grant type" value={auth.grant} onChange={(e) => set({ grant: e.target.value as OAuthConfig["grant"] })}>
          <option value="client_credentials">Client credentials</option>
          <option value="authorization_code">Authorization code</option>
        </select>
        {text("Token URL", "tokenUrl", "Token URL, https://…/oauth/token")}
      </div>
      {code && <div className="bar">{text("Authorization URL", "authUrl", "Authorization URL, https://…/authorize")}</div>}
      <div className="bar">
        {text("Client ID", "clientId", "Client ID or {{clientId}}")}
        {text("Client secret", "clientSecret", "Client secret or {{clientSecret}}", true)}
      </div>
      <div className="bar">
        {text("Scope", "scope", "Scope (space separated)")}
        <select aria-label="Send client credentials" value={auth.clientAuth} onChange={(e) => set({ clientAuth: e.target.value as OAuthConfig["clientAuth"] })}>
          <option value="basic">As Basic auth header</option>
          <option value="body">In the request body</option>
        </select>
      </div>
      {code && (
        <div className="bar">
          {!page && text("Callback URL", "redirectUri", "Callback URL, http://127.0.0.1:8765/callback")}
          <label>
            <input type="checkbox" checked={auth.pkce} onChange={(e) => set({ pkce: e.target.checked })} /> PKCE
          </label>
        </div>
      )}
      <div className="bar">
        <button type="button" onClick={getToken} disabled={busy}>
          {busy ? "Waiting…" : "Get new token"}
        </button>
        {busy && code && (
          <button type="button" onClick={() => host.oauthCancel()}>
            Cancel
          </button>
        )}
        <button
          type="button"
          disabled={!token || busy}
          onClick={() => {
            store.clear(fillVars(auth, vars));
            setMsg(null);
            onToken();
          }}
        >
          Clear token
        </button>
        <span role="status">{tokenStatus(token, Date.now())}</span>
      </div>
      {link && (
        <p className="hint">
          Complete the sign-in in your browser. If it didn't open, copy this link: <code className="link">{link}</code>
        </p>
      )}
      {msg && (
        <p className={msg.bad ? "error" : "hint"} role="status">
          {msg.text}
        </p>
      )}
      {code && !page && <p className="hint">Register {auth.redirectUri || "the Callback URL"} with your provider. The app listens there only while you sign in.</p>}
      {code && page && <p className="hint">Register <code className="link">{page}</code> with your provider as the callback URL. Allow pop-ups, or open the link shown while signing in.</p>}
      {page && auth.clientSecret && <p className="hint">A client secret typed here is kept in this browser and sent from it. Use a public client with PKCE where your provider allows.</p>}
    </div>
  );
}
