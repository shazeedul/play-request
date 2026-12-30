import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, cpSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

// The one script the desktop installers carry (vite.cli.config.ts). It is run from a folder with no node_modules and no
// package.json, as it is when installed.
test("the bundled command line runs on its own, scripts and their libraries included", () => {
  const out = mkdtempSync(join(tmpdir(), "pr-bundle-"));
  const away = mkdtempSync(join(tmpdir(), "pr-installed-"));
  try {
    execFileSync(process.execPath, [join(root, "node_modules/vite/bin/vite.js"), "build", "-c", "vite.cli.config.ts", "--outDir", out, "--logLevel", "error"], { cwd: root });
    cpSync(out, away, { recursive: true });
    // What `pnpm publish dist-cli` sends: a package with nothing to install, its licence and those of what is bundled.
    const pkg = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
    assert.deepEqual([pkg.name, pkg.version, pkg.license, pkg.bin, pkg.dependencies], ["play-request", JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, "MIT", { "play-request": "play-request.mjs" }, undefined]);
    assert.match(readFileSync(join(out, "LICENSE"), "utf8"), /MIT License/);
    assert.match(readFileSync(join(out, "THIRD-PARTY-LICENSES.txt"), "utf8"), /^lodash@[\d.]+ \(MIT\)$/m);
    assert.match(readFileSync(join(out, "README.md"), "utf8"), /pnpm dlx play-request/);
    const run = (...args: string[]) => execFileSync(process.execPath, [join(away, "play-request.mjs"), ...args], { cwd: away }).toString();
    assert.match(run("--version"), /^\d+\.\d+\.\d+/);
    writeFileSync(join(away, "a.req.json"), JSON.stringify({ method: "GET", url: "http://127.0.0.1:1/", headers: "", bodyType: "none", body: "", preScript: `const _ = require("lodash"); const Ajv = require("ajv"); pm.environment.set("x", _.upperFirst("ok") + typeof Ajv);` }));
    assert.match(run("lint", "."), /1 request\(s\), 0 problem\(s\)/);
    // Port 1 refuses: the request fails, but only after its script (and the libraries) ran in the bundled worker.
    assert.throws(() => run("run", ".", "--no-color"), (e: { stdout: Buffer }) => /ECONNREFUSED|fetch failed|bad port/.test(String(e.stdout)) && !/Pre-request script/.test(String(e.stdout)));
  } finally {
    rmSync(out, { recursive: true, force: true });
    rmSync(away, { recursive: true, force: true });
  }
});
