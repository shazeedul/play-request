import { useState, type ReactNode } from "react";
import { SHORTCUTS } from "./keys";
import { savedTheme, setTheme, type Theme } from "./theme";

/** What is set for the app as a whole: the theme, what the caller adds (network, local agent) and the keyboard shortcuts. */
export function SettingsPanel({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const [theme, chooseTheme] = useState(savedTheme);
  return (
    <section className="runner settings-page" aria-label="Settings">
      <div className="row">
        <h2>Settings</h2>
        <button type="button" onClick={onClose}>
          Close
        </button>
      </div>
      <select
        aria-label="Theme"
        value={theme}
        onChange={(e) => {
          setTheme(e.target.value as Theme);
          chooseTheme(e.target.value as Theme);
        }}
      >
        <option value="system">Theme: system</option>
        <option value="light">Theme: light</option>
        <option value="dark">Theme: dark</option>
      </select>
      {children}
      <h2>Keyboard shortcuts</h2>
      <table>
        <tbody>
          {SHORTCUTS.map(([keys, what]) => (
            <tr key={keys}>
              <th scope="row">{keys}</th>
              <td>{what}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
