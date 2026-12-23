#!/usr/bin/env node
// The whole test suite in one command (`pnpm test`):
//   1. the Node tests in src/dev/*.test.ts (pace, shapes, scenes, plots, widgets),
//      each bundled with esbuild and run;
//   2. the visual check (scripts/visual-check.mjs): every sample lesson drawn
//      in headless Chromium and looked over for cut-off, overlapping or
//      missing parts.
//   3. the conversation check (scripts/talk-check.mjs): whole exchanges through
//      the real board; every question must get an answer or a visible error.
//   pnpm test --no-visual    only the Node tests
//   pnpm test --full         the Node tests' full fuzz counts (slow: minutes)
// Exits 1 if anything fails.

import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(new URL("..", import.meta.url).pathname);
const args = process.argv.slice(2);
// esbuild comes with vite
const esbuild = createRequire(createRequire(join(root, "package.json")).resolve("vite/package.json"))("esbuild");
const out = mkdtempSync(join(tmpdir(), "maven-test-"));
let failed = 0;

for (const f of readdirSync(join(root, "src/dev")).filter((f) => f.endsWith(".test.ts")).sort()) {
  const file = join(out, f.replace(/\.ts$/, ".mjs"));
  await esbuild.build({ entryPoints: [join(root, "src/dev", f)], bundle: true, platform: "node", format: "esm", outfile: file, logLevel: "error" });
  const t0 = Date.now();
  // a quick fuzz by default (each test's own count with --full)
  const r = spawnSync(process.execPath, [file, ...(args.includes("--full") ? [] : ["200"])], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
  const ok = r.status === 0;
  if (!ok) failed++;
  const last = (r.stdout + r.stderr).trim().split("\n").slice(ok ? -1 : -25).join("\n");
  console.log(`${ok ? "✓" : "✗"} ${f}  (${((Date.now() - t0) / 1000).toFixed(1)} s)  ${ok ? last : `\n${last}`}`);
}

if (!args.includes("--no-visual")) {
  console.log("\nvisual check:");
  const r = spawnSync(process.execPath, [join(root, "scripts/visual-check.mjs")], { stdio: "inherit" });
  if (r.status !== 0) failed++;
  console.log("\nconversation check:");
  const t = spawnSync(process.execPath, [join(root, "scripts/talk-check.mjs")], { stdio: "inherit" });
  if (t.status !== 0) failed++;
}
process.exit(failed ? 1 : 0);
