import { useState } from "react";
import { host } from "./host";
import { DEFAULT_SETTINGS, type RequestSettings } from "./settings";

/** The request's Settings tab: how it is sent (timeout, redirects, certificate check). Saved with the request. */
export function SettingsTab({ value, onChange }: { value: RequestSettings; onChange: (s: RequestSettings) => void }) {
  const web = !host.platform.engine; // a browser alone: read while drawing, since the local agent can connect
  // What is typed, which may be empty or half a number for a moment; the setting only changes when it is a whole number.
  const [typed, setTyped] = useState(String(value.timeoutSecs));
  return (
    <div className="settings">
      <label>
        Timeout (seconds){" "}
        <input
          aria-label="Timeout (seconds)"
          type="number"
          min={0}
          step={1}
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            if (/^\d+$/.test(e.target.value)) onChange({ ...value, timeoutSecs: Number(e.target.value) });
          }}
          onBlur={() => setTyped(String(value.timeoutSecs))}
        />
      </label>
      <p className="hint">How long to wait for the whole answer. 0 waits for ever. The default is {DEFAULT_SETTINGS.timeoutSecs}.</p>
      <label>
        <input aria-label="Follow redirects" type="checkbox" checked={value.followRedirects} onChange={(e) => onChange({ ...value, followRedirects: e.target.checked })} /> Follow
        redirects
      </label>
      <p className="hint">
        {web
          ? "Off, a browser hides what a redirect says, so a redirect shows as an error here. The desktop app and the local agent show the redirect itself (its status and Location)."
          : "Off, the redirect itself is shown (its status and Location header) instead of the page it points to."}
      </p>
      <label>
        <input
          aria-label="Check the server's certificate"
          type="checkbox"
          checked={value.verifySsl}
          disabled={web}
          onChange={(e) => onChange({ ...value, verifySsl: e.target.checked })}
        />{" "}
        Check the server's certificate
      </label>
      <p className="hint">
        {web
          ? "A browser always checks it and can't be told not to. The desktop app and the local agent can."
          : "Turn it off only for servers you trust, such as a local one with a self-signed certificate."}
      </p>
    </div>
  );
}
