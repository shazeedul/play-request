// The command line as one script (and its script worker), for the desktop installers: src-tauri/tauri.conf.json copies
// dist-cli/ into the app as cli/. Every library is bundled, so it runs with nothing but Node.
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "cli/launchers",
  build: {
    ssr: true,
    outDir: "dist-cli",
    emptyOutDir: true,
    copyPublicDir: true,
    target: "node22",
    rolldownOptions: {
      input: { "play-request": "cli/main.ts", "script.worker": "cli/script.worker.ts" },
      output: { format: "es", entryFileNames: "[name].mjs", chunkFileNames: "[name]-[hash].mjs" },
    },
  },
  ssr: { noExternal: true },
});
