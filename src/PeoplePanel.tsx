import { useEffect, useState } from "react";
import { invitePerson, listPeople, resetPerson, setPersonDisabled, type Person } from "./teams";
import { NameForm, type Run } from "./TeamsPanel";

/** Every account on the server, for admins. */
export function PeoplePanel({ run }: { run: Run }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  // The last invite or reset link. The server gives it once and keeps only its fingerprint.
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = async (server: string, token: string) => setPeople(await listPeople(server, token));

  useEffect(() => {
    void run(load);
  }, []);

  const show = (email: string, url: string) => (setLink({ email, url }), setCopied(false));

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      // The link stays on the page, selected by a click, to copy by hand.
    }
  }

  return (
    <>
      <h3>People</h3>
      <NameForm
        label="Email"
        type="email"
        submit="Invite person"
        onSubmit={(email) => run(async (server, token) => show(email, await invitePerson(server, token, email)), load)}
      />
      {link && (
        <div className="invite-link" role="status">
          <p>
            Link for {link.email}: <span className="link">{link.url}</span>{" "}
            <button type="button" onClick={() => void copy(link.url)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </p>
          <p className="hint">Send this link yourself. It works once, for 7 days.</p>
        </div>
      )}
      <ul className="people">
        {people?.map((p) => (
          <li key={p.id}>
            <span className="who">{p.email}</span>
            <span className="role">{[p.isAdmin && "Admin", p.invited && "Invited", p.disabled && "Disabled"].filter(Boolean).join(", ")}</span>
            <button
              type="button"
              aria-label={`Reset password of ${p.email}`}
              onClick={() => void run(async (server, token) => show(p.email, await resetPerson(server, token, p.id)), load)}
            >
              Reset password
            </button>
            <button
              type="button"
              aria-label={`${p.disabled ? "Enable" : "Disable"} ${p.email}`}
              onClick={() => void run((server, token) => setPersonDisabled(server, token, p.id, !p.disabled), load)}
            >
              {p.disabled ? "Enable" : "Disable"}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}
