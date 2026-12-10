import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";
import { fileURLToPath } from "node:url";
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react()],

  // `--mode web` builds the web app: src/host.ts re-exports ./hostTauri, and here that import becomes ./hostWeb, so no
  // Tauri code is bundled. Relative asset paths let the static files be hosted under any path.
  base: mode === "web" ? "./" : "/",
  resolve: {
    alias: mode === "web" ? [{ find: /^\.\/hostTauri$/, replacement: fileURLToPath(new URL("./src/hostWeb.ts", import.meta.url)) }] : [],
  },

  // Never inline assets as data: URLs: the desktop app's CSP only allows its own files, so a small font file would be blocked.
  build: { assetsInlineLimit: 0 },

  // The script worker's libraries are only found once a script first runs; pre-bundling them stops the dev server
  // from reloading the page at that moment.
  optimizeDeps: { include: ["chai", "lodash", "crypto-es", "uuid"] },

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
