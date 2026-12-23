// Dev-only page for the visual check (visual-check.html?case=NAME): plays one
// sample lesson through the real board, then scripts/visual-check.mjs audits
// what is on screen (src/dev/visual-audit.ts). With no case it only lists them.

import "./mock";
import "../board/main.tsx";
import { audit, fingerprint } from "./visual-audit";
import { freezeMotion } from "../board/motion";
import { DIAGRAM, MATH, MOTION, VISUAL } from "./lessons";
import { EXTRA } from "./visual-cases";
import { SAMPLES } from "./iso-samples";

type Step = Record<string, unknown>;

/** Lessons kept as JSON in the other preview pages, so they stay in one place. */
async function fromPage(page: string, prefix: string): Promise<Record<string, Step[]>> {
  const html = await (await fetch(page)).text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const out: Record<string, Step[]> = {};
  for (const s of Array.from(doc.querySelectorAll('script[type="application/json"]'))) out[`${prefix}:${s.id}`] = JSON.parse(s.textContent ?? "[]");
  return out;
}

async function cases(): Promise<Record<string, Step[]>> {
  const all: Record<string, Step[]> = {};
  for (const [k, v] of Object.entries(MATH)) all[`math:${k}`] = v;
  for (const [k, v] of Object.entries(MOTION)) all[`motion:${k}`] = v;
  all["visual:csrf"] = VISUAL.filter((s) => !("plan" in s));
  all["diagram:wing"] = DIAGRAM.slice(0, -2);
  all["diagram:engine"] = DIAGRAM.slice(-2);
  for (const [k, v] of Object.entries(SAMPLES)) all[`iso:${k}`] = v.map((item) => ({ say: "…", board: [item] }));
  Object.assign(all, await fromPage("/scene-preview.html", "scene"), await fromPage("/three-preview.html", "three"));
  for (const [k, v] of Object.entries(EXTRA)) all[`extra:${k}`] = v;
  return all;
}

const w = window as unknown as Record<string, unknown> & { __mavenEmitEvent: (e: string, p: unknown) => void };
const state = { names: [] as string[], played: false, steps: 0 };
// everything that plays stands still, and the check looks at it moment by moment
freezeMotion(0);
w.__vc = { state, audit, fingerprint, freeze: freezeMotion };

const ready = (go: () => void) => (document.querySelector(".card") ? setTimeout(go, 300) : setTimeout(() => ready(go), 50));

cases().then((all) => {
  state.names = Object.keys(all);
  const name = new URLSearchParams(location.search).get("case");
  if (!name) return;
  const lesson = all[name];
  if (!lesson) throw new Error(`no case ${name}`);
  ready(() => {
    const emit = w.__mavenEmitEvent;
    emit("board:open", { phase: "capturing", app: "Safari", from: [40, 40] });
    emit("board:open", { phase: "context", selection: name, app: "Safari" });
    emit("lesson:start", { id: "VC", mode: "visualize", selection: name, model: "check", title: name });
    emit("lesson:title", { id: "VC", title: name });
    lesson.forEach((step, index) => setTimeout(() => emit("lesson:step", { id: "VC", index, step }), 100 + index * 60));
    setTimeout(() => {
      emit("lesson:done", { id: "VC", cost: 0, ttft_ms: 1, spend: 0, cap: 1 });
      state.played = true;
      state.steps = lesson.length;
    }, 200 + lesson.length * 60);
  });
});
