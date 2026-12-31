import { useEffect, useRef, useState } from "react";
import { checkSession, keepSession, keptSession, serverUrl, signIn, signOut, startServer, type Session } from "./account";
import { host } from "./host";

const SERVER = "server";

const words = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Signing in to the company server. Optional: nothing else in the app depends on it. */
export function AccountPanel({ expired, onManage, onLeave }: { expired: number; onManage: () => void; onLeave: () => void }) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [server, setServer] = useState(() => startServer(localStorage.getItem(SERVER), host.platform.web, location.origin));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [session, setSession] = useState<Session | null>(null); // null until the first answer
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0); // an answer that a later question or action overtook is ignored

  async function check() {
    const ask = ++latest.current;
    const next = await checkSession(server, localStorage, host);
    if (ask === latest.current) setSession(next);
  }

  useEffect(() => {
    void check();
  }, []);

  // Another page found the session over: open here and ask again, which drops the token and shows the sign-in form.
  useEffect(() => {
    if (!expired) return;
    if (panel.current) panel.current.open = true;
    void check();
  }, [expired]);

  // Signed out, or another account than before (signed in from another tab): pages kept from the old session must go.
  const who = session?.kind === "in" ? session.me.user.email : session?.kind === "out" ? "" : null; // null: not known
  const was = useRef<string | null>(null);
  useEffect(() => {
    if (who === null) return;
    if (who === "" || (was.current !== null && was.current !== who)) onLeave();
    was.current = who;
  }, [who]);

  // The drop-down covers the page, so Escape and a press anywhere else close it. What was typed stays.
  useEffect(() => {
    const close = (e: Event) => {
      const d = panel.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key !== "Escape" : d.contains(e.target as Node)) return;
      if (e instanceof KeyboardEvent && d.contains(document.activeElement)) d.querySelector("summary")?.focus();
      d.open = false;
    };
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", close);
    };
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    latest.current++;
    setBusy(true);
    setError("");
    try {
      const url = serverUrl(server);
      await keepSession(localStorage, host, url, await signIn(url, email, password));
      setServer(url);
      setPassword("");
      const ask = ++latest.current;
      const next = await checkSession(url, localStorage, host);
      if (ask === latest.current) setSession(next);
    } catch (err) {
      setError(words(err));
    }
    setBusy(false);
  }

  async function leave() {
    latest.current++;
    onLeave();
    setBusy(true);
    setError("");
    let told = true;
    try {
      const kept = await keptSession(server, localStorage, host);
      if (kept) told = await signOut(kept.server, kept.token);
    } catch (err) {
      // A server that refuses, or an address that is gone, must not keep this computer signed in.
      setError(words(err));
    }
    try {
      await host.saveSessionToken(null);
      setSession({ kind: "out" });
      if (!told) setError("Signed out here. The server could not be told.");
    } catch (err) {
      setError(words(err));
    }
    setBusy(false);
  }

  return (
    <details ref={panel} className="agent account" onToggle={(e) => {
        const d = e.currentTarget;
        if (!d.open) return;
        // The drop-down starts under its button, and no lower than leaves room to use it (App.css).
        d.style.setProperty("--top", `${Math.max(8, Math.min(d.getBoundingClientRect().bottom + 4, innerHeight - 200))}px`);
        if (!busy) void check();
      }}
    >
      <summary>Account</summary>
      <div className="account-box">
        {!session && (
          <p className="hint" role="status">
            Checking…
          </p>
        )}
        {session?.kind === "out" && (
          <form onSubmit={submit}>
            <label>
              Server
              <input value={server} spellCheck={false} autoCapitalize="off" onChange={(e) => setServer(e.target.value)} />
            </label>
            <label>
              Email
              <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label>
              Password
              <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </label>
            <button type="submit" disabled={busy}>
              Sign in
            </button>
          </form>
        )}
        {session?.kind === "in" && (
          <>
            <p className="hint" role="status">
              {session.me.user.email}
            </p>
            <ul>
              {session.me.teams.map((t) => (
                <li key={t.id}>
                  {t.name}: {t.role}
                </li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => {
                panel.current!.open = false; // or the drop-down would cover the page it opens
                onManage();
              }}
            >
              Manage teams
            </button>{" "}
          </>
        )}
        {session?.kind === "offline" && (
          <p className="warn" role="status">
            Offline. You are still signed in.
          </p>
        )}
        {session?.kind === "error" && (
          <p className="error" role="alert">
            {session.message}
          </p>
        )}
        {session && session.kind !== "out" && (
          <button type="button" disabled={busy} onClick={leave}>
            Sign out
          </button>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </details>
  );
}
