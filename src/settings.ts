// A request's settings: how it is sent, apart from what is sent. Saved in the request file under `settings`.

export type RequestSettings = {
  /** Seconds to wait for the whole response; 0 waits for ever. */
  timeoutSecs: number;
  /** Follow 3xx redirects (up to 10). Off, the 3xx response itself is shown. */
  followRedirects: boolean;
  /** Reject servers whose certificate can't be verified. Off is for local and test servers. The browser can't turn it off. */
  verifySsl: boolean;
};

export const DEFAULT_SETTINGS: RequestSettings = { timeoutSecs: 30, followRedirects: true, verifySsl: true };

/** What a file's `settings` hold, with anything missing or odd replaced by the default, so a hand-edited file can't break a send. */
export function cleanSettings(v: unknown): RequestSettings {
  const s = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const secs = typeof s.timeoutSecs === "number" && Number.isFinite(s.timeoutSecs) && s.timeoutSecs >= 0 ? Math.floor(s.timeoutSecs) : DEFAULT_SETTINGS.timeoutSecs;
  return {
    timeoutSecs: secs,
    followRedirects: typeof s.followRedirects === "boolean" ? s.followRedirects : DEFAULT_SETTINGS.followRedirects,
    verifySsl: typeof s.verifySsl === "boolean" ? s.verifySsl : DEFAULT_SETTINGS.verifySsl,
  };
}
