// The command line as one script (and its script worker), for the desktop installers (src-tauri/tauri.conf.json copies
// dist-cli/ into the app as cli/) and for the npm registry (`pnpm publish dist-cli`). Every library is bundled, so it runs
// with nothing but Node.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

const read = (file: string) => readFileSync(file, "utf8");
const app = JSON.parse(read("package.json"));

/** The package.json and licence of the published package, and the licences of the libraries bundled into it. */
const npmPackage = (): Plugin => ({
  name: "npm-package",
  generateBundle(_options, bundle) {
    const emit = (fileName: string, source: string) => this.emitFile({ type: "asset", fileName, source });
    emit("package.json", JSON.stringify({
      name: app.name,
      version: app.version,
      description: "Run API collections (play-request and Postman) from the command line and in CI.",
      license: "MIT",
      type: "module",
      bin: { "play-request": "play-request.mjs" },
      engines: { node: ">=22" },
      repository: { type: "git", url: "git+https://github.com/shazeedul/play-request.git" },
      keywords: ["api", "postman", "collection-runner", "testing", "ci"],
    }, null, 2) + "\n");
    emit("LICENSE", read("LICENSE"));

    // The folder of each bundled module's package: what follows the last node_modules/ in its path.
    const folders = new Set<string>();
    for (const chunk of Object.values(bundle)) {
      for (const id of chunk.type === "chunk" ? chunk.moduleIds : []) {
        const found = /^\0*(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id);
        if (found && existsSync(join(found[1], "package.json"))) folders.add(found[1]);
      }
    }
    const notices = [...folders].map((folder) => {
      const pkg = JSON.parse(read(join(folder, "package.json")));
      const file = readdirSync(folder).find((name) => /^(licen[cs]e|copying)/i.test(name));
      return `${pkg.name}@${pkg.version} (${pkg.license})\n\n${file ? read(join(folder, file)).trim() : `No licence file in the package. Author: ${typeof pkg.author === "string" ? pkg.author : (pkg.author?.name ?? "not named")}.`}`;
    });
    emit("THIRD-PARTY-LICENSES.txt", [...new Set(notices)].sort().join(`\n\n${"-".repeat(72)}\n\n`) + "\n");
  },
});

export default defineConfig({
  plugins: [npmPackage()],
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
