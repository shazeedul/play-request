// What the web app does with the address its OAuth callback page (public/oauth-callback.html) reports.

/** Calls `on` with every address the callback page sends; returns how to stop. */
export type Listen = (on: (url: string) => void) => () => void;

/** The code from the redirect that carries our `state`. Others are ignored: we didn't ask for them. */
export function waitForCallback(listen: Listen, state: string, timeoutSecs: number, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    let close = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (settle: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      close();
      settle();
    };
    const cancel = () => end(() => reject("Sign-in cancelled."));
    if (signal.aborted) return cancel();
    timer = setTimeout(() => end(() => reject("No answer from the sign-in page in time.")), timeoutSecs * 1000);
    signal.addEventListener("abort", cancel);
    close = listen((url) => {
      const q = new URL(url).searchParams;
      if (q.get("state") !== state) return;
      const code = q.get("code");
      const why = [q.get("error"), q.get("error_description")].filter(Boolean).join(": ");
      end(() => (code ? resolve(code) : reject(`The provider refused the sign-in: ${why || "no code came back"}`)));
    });
  });
}
