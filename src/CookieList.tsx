import { useState } from "react";
import { cookies, setCookies, type Stored } from "./cookieJar";

/** The stored cookies: what later requests send back. Remove one, or all. */
export function CookieList() {
  const [list, setList] = useState<Stored[]>(cookies);
  const [open, setOpen] = useState(false);
  const keep = (next: Stored[]) => (setCookies(next), setList(next));
  return (
    <details className="inherit" onToggle={(e) => (setOpen(e.currentTarget.open), setList(cookies()))}>
      <summary>Stored cookies (sent back to the site that set them)</summary>
      {open &&
        (list.length === 0 ? (
          <p className="hint">None stored.</p>
        ) : (
          <>
            <ul className="examples">
              {list.map((c, i) => (
                <li key={`${c.domain} ${c.path} ${c.name}`}>
                  <code>
                    {c.domain}
                    {c.path} {c.name}
                  </code>{" "}
                  <button type="button" aria-label={`Remove cookie ${c.name} of ${c.domain}`} onClick={() => keep(list.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" onClick={() => keep([])}>
              Remove all
            </button>
          </>
        ))}
    </details>
  );
}
