#!/usr/bin/env node
// Conversation check: plays whole exchanges (what the learner says, what the
// Rust side answers) through the real board in headless Chromium and checks
// that every question gets an answer or an error they can see. The notch must
// never be left "thinking" with nothing on its way.
//
//   node scripts/talk-check.mjs            every conversation
//   node scripts/talk-check.mjs small      only those whose name has this word
//
// Part of `pnpm test`. Needs Playwright with Chromium, like the visual check.

import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createServer } from "vite";

const root = resolve(new URL("..", import.meta.url).pathname);
const filters = process.argv.slice(2);

function loadPlaywright() {
  const tries = [root, process.cwd(), "/opt/node-tools/", ...(process.env.NODE_PATH ?? "").split(":").filter(Boolean).map((p) => join(p, ".."))];
  for (const from of tries) {
    try {
      return createRequire(join(from, "noop.js"))("playwright");
    } catch {}
  }
  console.error("talk check: Playwright isn't installed. Run `npm i -g playwright && npx playwright install chromium`.");
  process.exit(2);
}

/** Runs in the page before the app: a stand-in for the Rust side (src-tauri/src/lib.rs, lesson.rs). */
function core() {
  window.__noAutoLesson = true;
  window.__noAutoTalk = true;
  const t = (window.__t = { calls: [], spoken: [], state: {}, states: 0, session: false, fail: "", n: 0, listening: null });
  const later = (f, ms) => setTimeout(f, ms);
  const id = (aside) => `${aside ? "A" : "L"}${1000 + ++t.n}`;
  // A lesson's events, as run_lesson sends them.
  const teach = (emit, lid, extra, says) => {
    later(() => emit("lesson:start", { id: lid, selection: "", model: "m", source: "none", title: "", ...extra }), 20);
    says.forEach((say, i) => later(() => emit("lesson:step", { id: lid, aside: extra.aside, index: i, step: { say } }), 60 + i * 30));
    later(() => emit("lesson:done", { id: lid, aside: extra.aside, cost: 0 }), 90 + says.length * 30);
  };
  const smallTalk = (q) => /^(hey|hi|thanks|i'm good)/i.test(q);
  // ask_flow: small talk goes to the small model and reads nothing; the rest is a lesson.
  t.askFlow = (emit, q) => {
    const lid = id(false);
    emit("board:open", { phase: "context", selection: "", app: "Safari", method: "voice", question: q });
    if (t.fail) later(() => emit("lesson:done", { id: lid, aside: false, error: t.fail }), 10);
    else if (smallTalk(q)) teach(emit, lid, { mode: "chat", chat: true }, ["Doing great, thanks! What shall we learn?"]);
    else {
      t.session = true;
      teach(emit, lid, { mode: "ask" }, [`LESSON about: ${q}`, "And that is how it works."]);
    }
  };
  window.__core = async (cmd, args, emit) => {
    t.calls.push(cmd === "ask_anew" ? { cmd, q: args.question } : { cmd, mode: args.args.mode, aside: !!args.args.aside, q: args.args.question ?? args.args.focus });
    if (cmd === "ask_anew") return void t.askFlow(emit, args.question);
    const a = args.args;
    const lid = id(a.aside);
    // It fails at once, before the board has been told the answer's id.
    const error = t.fail || (t.session ? "" : "Select some text and press the hotkey first.");
    if (error) {
      emit("lesson:done", { id: lid, aside: !!a.aside, error });
      await new Promise((r) => later(r, 30));
      return lid;
    }
    teach(emit, lid, { mode: a.mode, aside: !!a.aside }, [`BESIDE: ${a.question}`]);
    return lid;
  };
}

const { chromium } = loadPlaywright();
const server = await createServer({
  root,
  logLevel: "error",
  cacheDir: "node_modules/.vite-talk-check",
  optimizeDeps: { entries: ["preview.html"], include: ["three"] },
  server: { port: 0, strictPort: false, hmr: false, watch: null },
});
await server.listen();
const base = server.resolvedUrls.local[0].replace(/\/$/, "");
const browser = await chromium.launch();

async function open() {
  const page = await browser.newPage({ viewport: { width: 700, height: 620 } });
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message.split("\n")[0]));
  await page.addInitScript(core);
  await page.goto(`${base}/preview.html?speech=120`);
  await page.waitForFunction(() => window.__TAURI_INTERNALS__ && document.querySelector(".card"), null, { timeout: 30000 });
  await page.evaluate(() => {
    const t = window.__t;
    const inner = window.__TAURI_INTERNALS__;
    const invoke = inner.invoke.bind(inner);
    inner.invoke = (cmd, args) => {
      if (cmd === "plugin:event|emit" && args.event === "board:state") {
        t.state = args.payload;
        t.states++;
      }
      if (cmd === "native_call" && args.cmd === "speak") t.spoken.push(args.args.text);
      if (cmd === "native_call" && args.cmd === "listen") t.listening = args.args.sid;
      if (cmd === "native_call" && args.cmd === "stopListen") t.listening = null;
      return invoke(cmd, args);
    };
  });
  await page.waitForTimeout(300);
  return page;
}
/** Control + Option, then something said out loud (assist_task in lib.rs). */
const askFirst = (page, q) =>
  page.evaluate((q) => {
    window.__mavenEmitEvent("board:open", { phase: "assist", app: "Safari", from: [0, 0] });
    setTimeout(() => window.__t.askFlow(window.__mavenEmitEvent, q), 30);
  }, q);
/** Maven listens on its own after an answer; this is what it hears. */
async function sayNext(page, q) {
  await page.waitForFunction(() => window.__t.listening, null, { timeout: 5000 });
  await page.evaluate((q) => {
    const sid = window.__t.listening;
    window.__t.listening = null;
    window.__mavenEmitEvent("native", { event: "listen_partial", text: q, sid });
    window.__mavenEmitEvent("native", { event: "listen_end", text: q, reason: "pause", sid });
  }, q);
}
const spoken = (page, part) => page.waitForFunction((p) => window.__t.spoken.some((s) => s.includes(p)), part, { timeout: 4000 }).then(() => true, () => false);
const look = (page) => page.evaluate(() => ({ ...window.__t, body: document.body.innerText }));
const settle = (page) => page.waitForTimeout(900);

const LESSON = "teach me periodic motion in detail with proper visualizations";
const cases = {
  "a question asked first is taught": async (page, ok) => {
    await askFirst(page, LESSON);
    ok(await spoken(page, `LESSON about: ${LESSON}`), "the lesson is spoken");
  },
  "a question after small talk is taught": async (page, ok) => {
    await askFirst(page, "hey, how's it going?");
    ok(await spoken(page, "Doing great"), "the small talk is answered");
    await sayNext(page, LESSON);
    ok(await spoken(page, `LESSON about: ${LESSON}`), "the lesson is spoken");
    await settle(page);
    ok(!(await look(page)).state.thinking, "not left thinking");
  },
  "small talk after small talk is answered": async (page, ok) => {
    await askFirst(page, "hey, how's it going?");
    await spoken(page, "Doing great");
    await sayNext(page, "I'm good, how are you?");
    await page.waitForTimeout(600);
    const s = await look(page);
    ok(s.spoken.filter((x) => x.includes("Doing great")).length === 2, "answered again");
    await settle(page);
    ok(!(await look(page)).state.thinking, "not left thinking");
  },
  "cutting into small talk with the hotkey is taught too": async (page, ok) => {
    await askFirst(page, "hey, how's it going?");
    await spoken(page, "Doing great");
    await page.evaluate(() => window.__mavenEmitEvent("board:interrupt", { held: false }));
    await sayNext(page, LESSON);
    ok(await spoken(page, `LESSON about: ${LESSON}`), "the lesson is spoken");
  },
  "a question after a lesson is answered beside it": async (page, ok) => {
    await askFirst(page, LESSON);
    await spoken(page, "And that is how it works.");
    await sayNext(page, "why does the period not depend on the mass?");
    ok(await spoken(page, "BESIDE:"), "the answer is spoken");
    const last = (await look(page)).calls.at(-1);
    ok(last?.cmd === "start_lesson" && last.aside, "beside the lesson, which is kept");
  },
  "a follow-up that fails at once says why": async (page, ok) => {
    await askFirst(page, LESSON);
    await spoken(page, "And that is how it works.");
    await page.evaluate(() => (window.__t.fail = "Monthly cap reached."));
    await sayNext(page, "and what about damping?");
    await page.waitForTimeout(400);
    const s = await look(page);
    ok(s.state.notice === "Monthly cap reached.", `the notch says why (${JSON.stringify(s.state.notice)})`);
    ok(!s.state.thinking, "not left thinking");
  },
  "a first question that fails at once says why": async (page, ok) => {
    await page.evaluate(() => (window.__t.fail = "No API key yet."));
    await askFirst(page, LESSON);
    await page.waitForTimeout(600);
    const s = await look(page);
    ok(!s.state.thinking, "not left thinking");
    ok(s.body.includes("No API key yet."), "the board says why");
  },
  "an older lesson's late error changes nothing": async (page, ok) => {
    await askFirst(page, LESSON);
    await spoken(page, "LESSON about");
    await page.evaluate(() => window.__mavenEmitEvent("lesson:done", { id: "L5", aside: false, error: "old news" }));
    await page.waitForTimeout(200);
    ok(!(await look(page)).body.includes("old news"), "it is not shown");
  },
};

let failed = 0;
const names = Object.keys(cases).filter((n) => !filters.length || filters.some((f) => n.includes(f)));
await Promise.all(
  [0, 1].map(async (lane) => {
    for (const name of names.filter((_, i) => i % 2 === lane)) {
      const page = await open();
      const bad = [];
      try {
        await cases[name](page, (good, what) => good || bad.push(what));
      } catch (e) {
        bad.push(String(e).split("\n")[0]);
      }
      bad.push(...page.errors.map((e) => `script error: ${e}`));
      if (bad.length) failed++;
      console.log(bad.length ? `✗ ${name}\n    failed: ${bad.join("; ")}` : `✓ ${name}`);
      await page.close();
    }
  }),
);
await browser.close();
await server.close();
console.log(failed ? `${failed} of ${names.length} conversations broken` : `all ${names.length} conversations answered`);
process.exit(failed ? 1 : 0);
