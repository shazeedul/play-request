// Secret-looking values of environments and the globals are kept sealed (AES-GCM) in the app's storage. The key is in the
// OS keychain (src-tauri/src/vault.rs): one short entry, so a long token doesn't run into a keychain's size limit.
import { SECRET_NAME } from "./secrets.ts";

const SEALED = "enc:v1:";

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const base64 = (b: Uint8Array) => btoa(Array.from(b, (c) => String.fromCharCode(c)).join(""));

export const valuesKey = (raw: string) => crypto.subtle.importKey("raw", bytes(raw), "AES-GCM", false, ["encrypt", "decrypt"]);

/** `text`'s `name: value` lines, with `change` applied to the values it wants. */
async function eachValue(text: string, change: (name: string, value: string) => Promise<string> | null): Promise<string> {
  const lines = text.split("\n").map(async (line) => {
    const [, start, name, value, end] = /^(\s*([^:]*?)\s*:[ \t]*)(.*?)(\s*)$/.exec(line) ?? [];
    if (!value || name.startsWith("//")) return line;
    const changed = change(name, value);
    return changed ? start + (await changed) + end : line;
  });
  return (await Promise.all(lines)).join("\n");
}

async function seal(value: string, key: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  return SEALED + base64(new Uint8Array([...iv, ...data]));
}

async function open(sealed: string, key: CryptoKey): Promise<string> {
  try {
    const all = bytes(sealed.slice(SEALED.length));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, key, all.slice(12)));
  } catch {
    return sealed; // another key sealed it: keep it, so that key can still open it
  }
}

export const sealVars = (text: string, key: CryptoKey) =>
  eachValue(text, (name, value) => (SECRET_NAME.test(name) && !value.startsWith(SEALED) ? seal(value, key) : null));

export const openVars = (text: string, key: CryptoKey) => eachValue(text, (_, value) => (value.startsWith(SEALED) ? open(value, key) : null));

/** Whether a value in `text` is still sealed. */
export const isLocked = (text: string) => /:[ \t]*enc:v1:/.test(text);

/** Whether `text` holds anything the key is for: a secret-looking value to seal, or a sealed one to open. */
export const hasSecrets = (text: string) =>
  isLocked(text) ||
  text.split("\n").some((line) => {
    const [, name, value] = /^\s*([^:]*?)\s*:\s*(.*?)\s*$/.exec(line) ?? [];
    return !!value && !name.startsWith("//") && SECRET_NAME.test(name);
  });
