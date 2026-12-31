import { useEffect, useRef, useState } from "react";
import { keptSession, startServer, whoAmI, type Me } from "./account";
import { host } from "./host";
import { PeoplePanel } from "./PeoplePanel";
import {
  changeThenRead,
  confirmClick,
  createTeam,
  createWorkspace,
  deleteTeam,
  deleteWorkspace,
  getTeam,
  Gone,
  problem,
  removeTeamMember,
  removeWorkspaceMember,
  renameTeam,
  renameWorkspace,
  setTeamMember,
  setWorkspaceMember,
  shownRole,
  type TeamDetail,
  type TeamRole,
  type WorkspaceRole,
} from "./teams";

type Action = (server: string, token: string) => Promise<unknown>;

/**
 * Runs a call with the kept session, then reads again what is shown (also after a refusal: it may have changed elsewhere).
 * False when the call failed, not when only the reading did. One runs at a time.
 */
export type Run = (action: Action, reload?: Action) => Promise<boolean>;

const ROLE = { owner: "Owner", member: "Member" };

/** A field and its button. It empties when the change was made, and keeps what was typed when it was not. */
export function NameForm(props: {
  label: string;
  submit: string;
  type?: string;
  initial?: string;
  onSubmit: (value: string) => Promise<boolean>;
  onCancel?: () => void;
  children?: React.ReactNode;
}) {
  const [value, setValue] = useState(props.initial ?? "");
  return (
    <form
      className="name-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await props.onSubmit(value)) setValue("");
      }}
    >
      <label>
        {props.label}
        <input
          type={props.type ?? "text"}
          required
          maxLength={props.type === "email" ? undefined : 100}
          autoFocus={props.initial !== undefined}
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </label>
      {props.children}
      <button type="submit">{props.submit}</button>
      {props.onCancel && (
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      )}
    </form>
  );
}

/**
 * Asks again in the button itself: window.confirm is a silent "yes" in Tauri's webview. A double click or a held Enter
 * does not answer. It stops asking after a while too, as WebKit does not focus a clicked button, so none blurs.
 */
export function ConfirmButton({ text, again, of, onConfirm }: { text: string; again: string; of: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      type="button"
      aria-label={`${armed ? again : text}: ${of}`}
      onBlur={() => setArmed(false)}
      // A finger "leaves" as it lifts, before its click: only the mouse counts.
      onPointerLeave={(e) => e.pointerType === "mouse" && setArmed(false)}
      onKeyDown={(e) => e.repeat && e.key === "Enter" && e.preventDefault()}
      onClick={(e) => {
        const step = confirmClick(armed, e.detail);
        if (step === "ignore") return;
        setArmed(step === "arm");
        if (step === "confirm") onConfirm();
      }}
    >
      {armed ? again : text}
    </button>
  );
}

/** Your teams on the company server, their members and workspaces, and (for admins) the accounts. */
export function TeamsPanel({ visible, onClose, onSignedOut }: { visible: boolean; onClose: () => void; onSignedOut: () => void }) {
  const [me, setMe] = useState<Me | null>(null);
  const [shown, setShown] = useState<number | "people" | null>(null);
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const run: Run = async (action, reload) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    let ok = false;
    // Says what went wrong, and gives false when the page has to close.
    const failed = (e: unknown) => {
      const p = problem(e);
      if (p.signedOut) onSignedOut();
      else setError((said) => said || p.message);
      return !p.signedOut;
    };
    try {
      const kept = await keptSession(startServer(localStorage.getItem("server"), host.platform.web, location.origin), localStorage, host);
      if (!kept) onSignedOut();
      else {
        const { server, token } = kept;
        ok = await changeThenRead(
          () => action(server, token),
          reload && (() => reload(server, token)),
          // Gone: the teams are read again with none chosen, so no other team is shown under the message.
          () => load(null)(server, token),
          failed,
        );
      }
    } catch (e) {
      failed(e);
    }
    running.current = false;
    setBusy(false);
    return ok;
  };

  /** Reads your teams, and the one to show when you are still in it. False when you are not. */
  const load =
    (want: number | null = typeof shown === "number" ? shown : null) =>
    async (server: string, token: string): Promise<boolean> => {
      const next = await whoAmI(server, token);
      setMe(next);
      const found = next.teams.find((t) => t.id === want && !t.personal);
      if (!found) {
        setTeam(null);
        setShown((s) => (s === "people" ? s : null));
        return false;
      }
      setShown(found.id);
      try {
        setTeam(await getTeam(server, token, found.id));
        return true;
      } catch (e) {
        setTeam(null);
        throw e;
      }
    };

  // The page stays mounted while another is shown, so it reads again each time it comes back: others may have changed
  // things. The list of people reads after this has finished, as only one call runs at a time.
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (visible) void run(load()).then(() => setReads((n) => n + 1));
  }, [visible]);

  const change = (action: Action) => run(action, load());

  function open(id: number) {
    setShown(id);
    setTeam(null);
    void run(async (server, token) => {
      // It was in the list a moment ago, so it was deleted, or you were removed from it.
      if (!(await load(id)(server, token))) throw new Gone("Not found.");
    });
  }

  const teams = me?.teams.filter((t) => !t.personal) ?? [];

  return (
    <section className="runner teams" aria-label="Manage teams">
      <div className="row">
        <h2>Manage teams</h2>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="teams-notice">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {busy && (
          <p className="hint" role="status">
            Working…
          </p>
        )}
      </div>
      <fieldset disabled={busy}>
        <div className="teams-list">
          <h3>Your teams</h3>
          {me && teams.length === 0 && <p className="hint">You are not in a team yet.</p>}
          <ul>
            {teams.map((t) => (
              <li key={t.id}>
                <button type="button" aria-current={shown === t.id} onClick={() => open(t.id)}>
                  <span className="who">{t.name}</span>
                  <span className="role">{ROLE[t.role]}</span>
                </button>
              </li>
            ))}
          </ul>
          <NameForm
            label="Team name"
            submit="New team"
            onSubmit={(name) => {
              let made: number | null = null;
              return run(
                async (server, token) => {
                  made = await createTeam(server, token, name);
                  setShown(made);
                  setTeam(null);
                },
                (server, token) => load(made ?? undefined)(server, token),
              );
            }}
          />
          {me?.user.isAdmin && (
            <button type="button" aria-current={shown === "people"} onClick={() => (setShown("people"), setTeam(null), setError(""))}>
              People
            </button>
          )}
        </div>
        <div className="teams-detail">
          {shown === "people" ? (
            <PeoplePanel run={run} reads={reads} />
          ) : team && me ? (
            <Team key={team.id} team={team} me={me.user.id} change={change} />
          ) : (
            me && <p className="hint">Choose a team, or make a new one.</p>
          )}
        </div>
      </fieldset>
    </section>
  );
}

function Team({ team, me, change }: { team: TeamDetail; me: number; change: (action: Action) => Promise<boolean> }) {
  const owner = team.role === "owner";
  const [renaming, setRenaming] = useState(false);
  const [memberRole, setMemberRole] = useState<TeamRole>("member");

  return (
    <>
      <div className="title">
        {renaming ? (
          <NameForm
            label="New team name"
            submit="Save"
            initial={team.name}
            onCancel={() => setRenaming(false)}
            onSubmit={async (name) => {
              const ok = await change((server, token) => renameTeam(server, token, team.id, name));
              if (ok) setRenaming(false);
              return ok;
            }}
          />
        ) : (
          <>
            <h3>{team.name}</h3>
            {owner ? (
              <>
                <button type="button" aria-label={`Rename team ${team.name}`} onClick={() => setRenaming(true)}>
                  Rename
                </button>
                <ConfirmButton
                  text="Delete"
                  again="Click again to delete"
                  of={`team ${team.name}`}
                  onConfirm={() => void change((server, token) => deleteTeam(server, token, team.id))}
                />
              </>
            ) : (
              <ConfirmButton
                text="Leave team"
                again="Click again to leave"
                of={team.name}
                onConfirm={() => void change((server, token) => removeTeamMember(server, token, team.id, me))}
              />
            )}
          </>
        )}
      </div>

      <h4>Members</h4>
      <ul className="people">
        {team.members.map((m) => (
          <li key={m.userId}>
            <span className="who">{m.email}</span>
            <span className="role">{ROLE[m.role]}</span>
            {owner && (
              <ConfirmButton
                text="Remove"
                again="Click again to remove"
                of={`${m.email} from the team`}
                onConfirm={() => void change((server, token) => removeTeamMember(server, token, team.id, m.userId))}
              />
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <NameForm
          label="Email"
          type="email"
          // The list shows roles but cannot change them: this form does, also for someone already in it.
          submit="Add or change role"
          onSubmit={(email) => change((server, token) => setTeamMember(server, token, team.id, email, memberRole))}
        >
          <label>
            Role
            <select value={memberRole} onChange={(e) => setMemberRole(e.target.value as TeamRole)}>
              <option value="member">Member</option>
              <option value="owner">Owner</option>
            </select>
          </label>
        </NameForm>
      )}

      <h4>Workspaces</h4>
      {team.workspaces.length === 0 && <p className="hint">{owner ? "No workspaces yet." : "You are not in a workspace of this team."}</p>}
      {team.workspaces.map((w) => (
        <Workspace key={w.id} workspace={w} team={team} change={change} />
      ))}
      {owner && (
        <NameForm
          label="Workspace name"
          submit="New workspace"
          onSubmit={(name) => change((server, token) => createWorkspace(server, token, team.id, name))}
        />
      )}
    </>
  );
}

function Workspace(props: { workspace: TeamDetail["workspaces"][number]; team: TeamDetail; change: (action: Action) => Promise<boolean> }) {
  const { workspace: w, team, change } = props;
  const owner = team.role === "owner";
  const [renaming, setRenaming] = useState(false);
  const [role, setRole] = useState<WorkspaceRole>("editor");

  return (
    <section className="workspace" aria-label={w.name}>
      <div className="title">
        {renaming ? (
          <NameForm
            label="New workspace name"
            submit="Save"
            initial={w.name}
            onCancel={() => setRenaming(false)}
            onSubmit={async (name) => {
              const ok = await change((server, token) => renameWorkspace(server, token, w.id, name));
              if (ok) setRenaming(false);
              return ok;
            }}
          />
        ) : (
          <>
            <h5>{w.name}</h5>
            <span className="role">Your role: {owner ? "Owner" : w.role === "editor" ? "Editor" : "Viewer"}</span>
            {owner && (
              <>
                <button type="button" aria-label={`Rename workspace ${w.name}`} onClick={() => setRenaming(true)}>
                  Rename
                </button>
                <ConfirmButton
                  text="Delete"
                  again="Click again to delete"
                  of={`workspace ${w.name}`}
                  onConfirm={() => void change((server, token) => deleteWorkspace(server, token, w.id))}
                />
              </>
            )}
          </>
        )}
      </div>
      <ul className="people">
        {w.members.map((m) => (
          <li key={m.userId}>
            <span className="who">{m.email}</span>
            <span className="role">{shownRole(m, team.members)}</span>
            {owner && (
              <ConfirmButton
                text="Remove"
                again="Click again to remove"
                of={`${m.email} from ${w.name}`}
                onConfirm={() => void change((server, token) => removeWorkspaceMember(server, token, w.id, m.userId))}
              />
            )}
          </li>
        ))}
      </ul>
      {owner && (
        <NameForm label="Email" type="email" submit="Invite" onSubmit={(email) => change((server, token) => setWorkspaceMember(server, token, w.id, email, role))}>
          <label>
            Role
            <select value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
              <option value="editor">Editor</option>
              <option value="viewer">Viewer</option>
            </select>
          </label>
        </NameForm>
      )}
    </section>
  );
}
