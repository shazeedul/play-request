// Server-Sent Events read from a fetch stream, so headers can be sent and every event name is seen.

export type ServerEvent = { event: string; data: string };

/** Feed it the stream's text as it arrives; it calls `on` for each complete event. */
export function sseParser(on: (e: ServerEvent) => void): (chunk: string) => void {
  let rest = "";
  let event = "";
  let data: string[] = [];
  return (chunk) => {
    const lines = (rest + chunk).split(/\r\n|\r(?!$)|\n/); // a trailing \r waits: it may be half of \r\n
    rest = lines.pop()!;
    for (const line of lines) {
      if (line === "") {
        if (data.length) on({ event: event || "message", data: data.join("\n") });
        event = "";
        data = [];
        continue;
      }
      const at = line.indexOf(":");
      const field = at < 0 ? line : line.slice(0, at);
      const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
      if (field === "data") data.push(value);
      else if (field === "event") event = value;
    }
  };
}
