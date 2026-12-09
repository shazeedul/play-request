const rawJSON = (JSON as unknown as { rawJSON?: (text: string) => unknown }).rawJSON;

/**
 * Pretty-prints JSON and returns anything else unchanged. Numbers keep their exact text
 * (plain JSON.parse rounds big integers) wherever JSON.rawJSON exists, as it does in WebView2.
 */
export function pretty(text: string): string {
  const keep = (_key: string, value: unknown, ctx?: { source?: string }) =>
    typeof value === "number" && rawJSON && ctx?.source ? rawJSON(ctx.source) : value;
  try {
    return JSON.stringify(JSON.parse(text, keep), null, 2);
  } catch {
    return text;
  }
}
