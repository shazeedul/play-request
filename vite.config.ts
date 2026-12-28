import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const host = process.env.TAURI_DEV_HOST;

/** The web app installs and works offline: a manifest, and a service worker listing every file of the build. */
const pwa = (): Plugin => ({
  name: "pwa",
  transformIndexHtml: () => [{ tag: "link", attrs: { rel: "manifest", href: "./manifest.webmanifest" }, injectTo: "head" }],
  generateBundle(_options, bundle) {
    const files = ["./", ...Object.keys(bundle), ...readdirSync("public")];
    this.emitFile({ type: "asset", fileName: "sw.js", source: readFileSync("sw.template.js", "utf8").replace("__FILES__", JSON.stringify(files)) });
  },
});

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), mode === "web" && pwa()],

  // `--mode web` builds the web app: src/host.ts re-exports ./hostTauri, and here that import becomes ./hostWeb, so no
  // Tauri code is bundled. Relative asset paths let the static files be hosted under any path.
  base: mode === "web" ? "./" : "/",
  resolve: {
    alias: [
      ...(mode === "web" ? [{ find: /^\.\/hostTauri$/, replacement: fileURLToPath(new URL("./src/hostWeb.ts", import.meta.url)) }] : []),
      // xml2js (for scripts) asks for Node's `events` (the package of that name) and `timers`; this is the part of `timers` it uses.
      ...["timers"].map((name) => ({ find: new RegExp(`^${name}$`), replacement: fileURLToPath(new URL(`./src/shims/${name}.ts`, import.meta.url)) })),
    ],
  },

  // Never inline assets as data: URLs: the desktop app's CSP only allows its own files, so a small font file would be blocked.
  // The CSS targets keep light-dark() as written: rewritten for older browsers it follows only the system, not the
  // app's own light/dark choice (src/theme.ts).
  build: { assetsInlineLimit: 0, cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5"] },

  // The script worker's libraries are only found once a script first runs; pre-bundling them stops the dev server
  // from reloading the page at that moment.
  optimizeDeps: { include: ["chai", "lodash", "crypto-es", "uuid", "ajv", "cheerio", "moment", "xml2js", "events"] },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
