import { useEffect, useState } from "react";
import { linkFrom, serverUrl, useLink } from "./account";

/** Web only: the page an invite or reset link opens. The server that printed the link serves this page, so it is asked. */
export function LinkPanel() {
  const [link, setLink] = useState(() => linkFrom(location.hash));
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // A link pasted into the tab the app is already open in changes only the hash: the page is not loaded again.
  useEffect(() => {
    const read = () => {
      const next = linkFrom(location.hash);
      if (!next) return;
      setLink(next);
      setDone(false);
      setError("");
    };
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);

  if (!link) return null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await useLink(serverUrl(location.origin), link!.token, password);
      history.replaceState(null, "", location.pathname + location.search);
      setPassword("");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setBusy(false);
  }

  if (done)
    return (
      <p className="hint" role="status">
        Password set. Sign in under Account.
      </p>
    );
  return (
    <>
      <form className="bar" onSubmit={submit}>
        <input aria-label="Password" type="password" autoComplete="new-password" placeholder="Password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        <button type="submit" disabled={busy}>
          Set password
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
