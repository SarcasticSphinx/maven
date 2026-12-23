#!/usr/bin/env node
// Visual check: plays every sample lesson through the real board in headless
// Chromium, the way the app shows it (a 480×470 board that grows up to a
// laptop screen), then looks for what a learner would see as broken:
// words cut off (by the board's edge, a widget's box or a too-short line),
// words or parts drawn on top of each other, blank boards and parts that drew
// nothing. Screenshots and a report go to .visual-check/.
//
//   pnpm check:visual                 every case
//   pnpm check:visual diagram iso     only cases whose name has one of these words
//   pnpm check:visual --list          list the cases
//
// Needs Playwright with Chromium (`npm i -g playwright && npx playwright install chromium`
// on a fresh machine; the cloud container has it). Exits 1 when anything is broken.

import { createRequire } from "node:module";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const root = resolve(new URL("..", import.meta.url).pathname);
const args = process.argv.slice(2);
const listOnly = args.includes("--list");
const filters = args.filter((a) => !a.startsWith("--"));
const OUT = join(root, ".visual-check");
const BOARD = { width: 480, height: 470 }; // src-tauri/src/lib.rs BOARD_W/BOARD_H
const SCREEN = { width: 1440 - 24, height: 860 - 24 }; // a 13" laptop's visible area, less the app's margin
const PARALLEL = Number(process.env.VC_PARALLEL ?? 3);

function loadPlaywright() {
  const tries = [root, process.cwd(), "/opt/node-tools/", ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean).map((p) => join(p, ".."))];
  for (const from of tries) {
    try {
      return createRequire(join(from, "noop.js"))("playwright");
    } catch {}
  }
  console.error("visual check: Playwright isn't installed. Run `npm i -g playwright && npx playwright install chromium`.");
  process.exit(2);
}

const { chromium } = loadPlaywright();
// Its own dependency cache, with the lazily loaded 3D library bundled up front,
// so a page never meets a half-rebuilt cache (and a dev server can run beside it).
const server = await createServer({
  root,
  logLevel: "error",
  cacheDir: "node_modules/.vite-visual-check",
  optimizeDeps: { entries: ["visual-check.html"], include: ["three"] },
  server: { port: 0, strictPort: false, hmr: false, watch: null },
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, "");
// WebGL through SwiftShader, so 3D models draw without a GPU
const browser = await chromium.launch({
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  ...(process.env.VC_CHROMIUM ? { executablePath: process.env.VC_CHROMIUM } : {}),
});

async function caseNames() {
  const page = await browser.newPage();
  await page.goto(`${base}/visual-check.html`);
  await page.waitForFunction(() => window.__vc?.state.names.length > 0, null, { timeout: 30000 });
  const names = await page.evaluate(() => window.__vc.state.names);
  await page.close();
  return names;
}

/** How much of an element's picture is ink: share of pixels unlike its background. */
async function inkShare(page, handle) {
  const png = await handle.screenshot({ animations: "disabled" }).catch(() => null);
  if (!png) return 1;
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const counts = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const bg = Math.max(...counts.values());
    return 1 - bg / (d.length / 4);
  }, png.toString("base64"));
}

async function runCase(name) {
  const page = await browser.newPage({ viewport: BOARD, deviceScaleFactor: 1 });
  const issues = [];
  page.on("pageerror", (e) => issues.push({ kind: "error", what: `script error: ${e.message.split("\n")[0]}` }));
  page.on("console", (m) => {
    if (m.type() === "error" && !/favicon/.test(m.text())) issues.push({ kind: "error", what: `console error: ${m.text().split("\n")[0].slice(0, 160)}` });
  });
  // The app grows the board window when the drawing doesn't fit, up to the screen.
  await page.exposeFunction("__onGrowBoard", async (w, h) => {
    const cur = page.viewportSize();
    await page.setViewportSize({ width: Math.round(Math.min(SCREEN.width, Math.max(cur.width, w))), height: Math.round(Math.min(SCREEN.height, Math.max(cur.height, h))) });
    return null;
  });
  try {
    await page.goto(`${base}/visual-check.html?case=${encodeURIComponent(name)}&speech=250`);
    await page.waitForFunction(() => window.__vc?.state.played, null, { timeout: 30000 });
    // settle: the drawing stops changing for 1.5 s (the pen has finished, the board stopped growing)
    let last = "";
    let still = 0;
    const t0 = Date.now();
    while (still < 6 && Date.now() - t0 < 40000) {
      await page.waitForTimeout(250);
      const fp = await page.evaluate(() => window.__vc.fingerprint() + "|" + innerWidth + "x" + innerHeight);
      still = fp === last ? still + 1 : 0;
      last = fp;
    }
    if (still < 6) issues.push({ kind: "error", what: "the drawing never settled (still moving after 40 s)" });
    const vp = page.viewportSize();
    const atMax = { w: vp.width >= SCREEN.width, h: vp.height >= SCREEN.height };
    const res = await page.evaluate((m) => window.__vc.audit(m), atMax);
    issues.push(...res.issues);
    for (const n of res.nodes) {
      const h = await page.$(n.sel);
      if (!h) continue;
      const ink = await inkShare(page, h);
      if (ink < 0.004) {
        const what = await h.evaluate((e) => Array.from(e.classList).join(".") + ` "${(e.textContent ?? "").trim().slice(0, 30)}"`);
        issues.push({ kind: "empty", what: `a part drew nothing visible: .${what}`, detail: `${(ink * 100).toFixed(2)}% ink` });
      }
    }
    // a drawing that moves must be readable all the way through, not only at the start
    if (await page.evaluate(() => !!document.querySelector(".w-play"))) {
      for (const u of [0.13, 0.25, 0.4, 0.5, 0.63, 0.75, 0.9, 1]) {
        await page.evaluate((x) => window.__vc.freeze(x), u);
        const at = await page.evaluate((m) => window.__vc.audit(m), atMax);
        for (const i of at.issues) if (i.kind !== "note" && !issues.some((o) => o.what === i.what)) issues.push({ ...i, detail: `${i.detail ?? ""} at ${Math.round(u * 100)}% of the movement` });
      }
      await page.evaluate(() => window.__vc.freeze(0.4));
    }
    const file = `${name.replace(/[^a-z0-9]+/gi, "-")}.png`;
    await page.screenshot({ path: join(OUT, file) });
    return { name, issues, size: page.viewportSize(), file, stats: res.stats };
  } catch (e) {
    issues.push({ kind: "error", what: `could not run: ${String(e.message ?? e).split("\n")[0]}` });
    await page.screenshot({ path: join(OUT, `${name.replace(/[^a-z0-9]+/gi, "-")}.png`) }).catch(() => {});
    return { name, issues, size: page.viewportSize() };
  } finally {
    await page.close();
  }
}

/** The check checks itself: a board with planted faults must be caught, or the check has gone blind. */
async function selfTest() {
  const page = await browser.newPage({ viewport: BOARD });
  await page.goto(`${base}/visual-check.html`);
  await page.waitForFunction(() => window.__vc?.state.names.length > 0, null, { timeout: 30000 });
  const found = await page.evaluate(() => {
    document.body.innerHTML = `
      <div class="card" style="position:fixed;inset:0"><div class="board" style="position:absolute;inset:8px"><div class="canvas" style="position:absolute;inset:0;overflow:hidden"><div class="world">
        <div class="node" data-placed="1" style="position:absolute;left:20px;top:20px;width:120px;height:22px;overflow:hidden;font:14px/10px sans-serif"><span>Backward airflow at the far edge</span></div>
        <div class="node" data-placed="1" style="position:absolute;left:20px;top:80px;width:200px;height:40px"><svg width="200" height="40"><g><rect x="0" y="5" width="40" height="20" fill="#eee"/><text x="4" y="20" font-size="14">lift force</text></g><text x="30" y="22" font-size="14">weight</text></svg></div>
        <div class="node" data-placed="1" style="position:absolute;left:400px;top:200px;width:200px;height:30px;font:14px sans-serif">runs off the board</div>
        <div class="node" data-placed="1" style="position:absolute;left:20px;top:300px;width:100px;height:100px"></div>
      </div></div></div></div>`;
    return window.__vc.audit().issues.map((i) => i.what);
  });
  await page.close();
  const want = [/Backward airflow.*cut off/, /"lift force".*"weight"|"weight".*"lift force"/, /lift force.*spills out/, /runs off the board.*edge/];
  const missed = want.filter((re) => !found.some((w) => re.test(w)));
  if (missed.length) {
    console.log(`visual check self-test FAILED: it no longer notices ${missed.join(", ")}\nIt found: ${JSON.stringify(found, null, 1)}`);
    return false;
  }
  return true;
}

let code = 0;
try {
  if (!(await selfTest())) throw Object.assign(new Error("self-test"), { code: 3 });
  const names = (await caseNames()).filter((n) => !filters.length || filters.some((f) => n.includes(f)));
  if (listOnly) {
    console.log(names.join("\n"));
  } else {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    const results = [];
    const queue = [...names];
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        for (let n = queue.shift(); n; n = queue.shift()) {
          const r = await runCase(n);
          results.push(r);
          const fails = r.issues.filter((i) => i.kind !== "note");
          const mark = fails.length ? `✗ ${fails.length} problem${fails.length > 1 ? "s" : ""}` : "✓";
          console.log(`${mark.padEnd(14)} ${n}  (${r.size?.width}×${r.size?.height})`);
          for (const i of r.issues) console.log(`    ${i.kind.padEnd(8)} ${i.what}${i.detail ? `  [${i.detail}]` : ""}`);
        }
      }),
    );
    results.sort((a, b) => a.name.localeCompare(b.name));
    const failing = (r) => r.issues.some((i) => i.kind !== "note");
    const bad = results.filter(failing);
    writeFileSync(join(OUT, "report.json"), JSON.stringify(results, null, 2));
    const md = [`# Visual check`, ``, `${results.length} lessons, ${bad.length} with problems.`, ``];
    for (const r of results) {
      md.push(`## ${failing(r) ? "✗" : "✓"} ${r.name}`, ``, `![${r.name}](${r.file})`, ``);
      for (const i of r.issues) md.push(`- **${i.kind}**: ${i.what}${i.detail ? ` _(${i.detail})_` : ""}`);
      md.push(``);
    }
    writeFileSync(join(OUT, "report.md"), md.join("\n"));
    console.log(`\n${results.length} lessons checked, ${bad.length} with problems. Screenshots and report: .visual-check/report.md`);
    code = bad.length ? 1 : 0;
  }
} catch (e) {
  if (e.code !== 3) throw e;
  code = 3;
} finally {
  await browser.close();
  await server.close();
}
process.exit(code);
