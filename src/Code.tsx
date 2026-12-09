import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { generate, LANGS, type Lang, type Prepared } from "./snippets";

type Out = { code: string } | { error: string };

/**
 * Code for the request in the editor. `req` is the same object `send` takes; Rust builds it into the request that
 * would go out (variables filled in from the active environment, auth applied), so the snippet matches what Send does.
 */
export function CodePanel({ req }: { req: { url: string } }) {
  const [lang, setLang] = useState<Lang>("curl");
  const [out, setOut] = useState<Out>({ code: "" });
  const [copyMsg, setCopyMsg] = useState("");

  useEffect(() => {
    if (!req.url.trim()) return setOut({ error: "Enter a URL to see code." });
    let stale = false; // ignore an answer that arrives after the request or language already changed
    invoke<Prepared>("prepare_request", { req }).then(
      (p) => !stale && setOut({ code: generate(lang, p) }),
      (err) => !stale && setOut({ error: String(err) }),
    );
    return () => {
      stale = true;
    };
  }, [req, lang]);

  async function copy() {
    if (!("code" in out)) return;
    try {
      await navigator.clipboard.writeText(out.code);
      setCopyMsg("Copied");
      setTimeout(() => setCopyMsg(""), 1500);
    } catch {
      setCopyMsg("Couldn't copy; select the code and press Ctrl+C.");
    }
  }

  return (
    <section className="code">
      <div className="bar">
        <select aria-label="Language" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
          {LANGS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <button type="button" onClick={copy} disabled={!("code" in out && out.code)}>
          Copy
        </button>
        {copyMsg && <span role="status">{copyMsg}</span>}
      </div>
      {"error" in out ? <p className="error">{out.error}</p> : <pre>{out.code}</pre>}
    </section>
  );
}
