// Dev-only preview of the isometric scenes: pnpm dev → /iso-preview.html
//   ?mode=demo&s=request   step through a sample lesson
//   ?mode=catalog&yaw=90   every object in the library
//   ?mode=fuzz&n=300       random scenes, checked for overlaps

import "@fontsource-variable/fredoka";
import "@fontsource-variable/recursive/full.css";
import "../board/iso/iso.css";
import { makeView } from "../board/iso/geom";
import { buildFrame, monoMeasure } from "../board/iso/frame";
import { LIBRARY } from "../board/iso/library";
import { iconMarkup } from "../board/iso/lucide";
import { mountScene, type SceneHandle } from "../board/iso/render";
import { modelFrom, solve, YAWS } from "../board/iso/solve";
import type { SceneIn } from "../board/iso/spec";
import { SAMPLES } from "./iso-samples";
import { randomLesson, randomScene } from "./iso-fuzz";

const q = new URLSearchParams(location.search);
const mode = q.get("mode") ?? "demo";
const root = document.getElementById("app")!;
const icon = (n: string) => iconMarkup(n);

function demo() {
  const name = q.get("s") ?? "request";
  const steps = SAMPLES[name] ?? SAMPLES.request;
  const bar = document.createElement("div");
  bar.className = "bar";
  root.appendChild(bar);
  const host = document.createElement("div");
  root.appendChild(host);
  const info = document.createElement("pre");
  info.className = "info";
  root.appendChild(info);
  let k = Math.max(1, Math.min(steps.length, Number(q.get("step") ?? 1) || 1));
  let h: SceneHandle | null = null;
  const show = (instant = false) => {
    const upto = steps.slice(0, Math.max(1, Math.min(steps.length, k)));
    if (!h) {
      h = mountScene(host, upto, { icon, onPick: (l) => (info.textContent = `clicked: ${l}`) });
      h.start(instant);
    } else h.update(upto);
    info.textContent = `step ${k}/${steps.length}\n` + (JSON.stringify(steps[k - 1] ?? {}, null, 1) ?? "").slice(0, 900);
    (window as any).__frame = () => h?.frame();
  };
  const btn = (t: string, fn: () => void) => {
    const b = document.createElement("button");
    b.textContent = t;
    b.onclick = fn;
    bar.appendChild(b);
  };
  for (const s of Object.keys(SAMPLES)) btn(s, () => (location.search = `?mode=demo&s=${s}`));
  btn("◀ step", () => {
    k = Math.max(1, k - 1);
    h?.dispose();
    h = null;
    show(true);
  });
  btn("step ▶", () => {
    k = Math.min(steps.length, k + 1);
    show();
  });
  btn("all", () => {
    k = steps.length;
    show();
  });
  btn("focus 2nd", () => h?.focus(modelFrom(steps).nodes[1]?.id));
  btn("unfocus", () => h?.focus(null));
  btn("turn", () => h?.turn(90));
  show(q.has("instant"));
  (window as any).__h = () => h;
}

function catalog() {
  const yaw = Number(q.get("yaw") ?? 0);
  const only = q.get("only")?.split(",");
  root.className = "grid";
  const per = Number(q.get("per") ?? 999);
  const page = Number(q.get("page") ?? 0);
  const names = Object.keys(LIBRARY)
    .filter((n) => !only || only.includes(n))
    .slice(page * per, page * per + per);
  (window as any).__count = Object.keys(LIBRARY).length;
  for (const name of names) {
    const host = document.createElement("div");
    root.appendChild(host);
    const def = LIBRARY[name];
    const h = mountScene(host, [{ type: "scene", id: name, text: name, nodes: [{ id: "x", obj: name, label: def.face === "label" ? name : name }] }], { icon, minW: 230, minH: 210, maxW: 230, maxH: 210 });
    h.start(true);
    if (yaw) h.turn(yaw);
  }
}

// ---------------------------------------------------------------- fuzz

function fuzz() {
  const N = Number(q.get("n") ?? 200);
  const out = document.createElement("pre");
  out.className = "info";
  root.appendChild(out);
  let bad = 0;
  let badNodes = 0;
  let worst: { seed: number; o: number }[] = [];
  const t0 = performance.now();
  for (let s = 0; s < N; s++) {
    const m = modelFrom(randomScene(s));
    const sol = solve(m, monoMeasure);
    let o = 0;
    for (const yaw of YAWS) {
      const fr = buildFrame(m, sol.layout, makeView(yaw), monoMeasure, new Map());
      o += fr.overlaps + fr.nodeOverlaps;
      if (yaw === 0) {
        bad += fr.overlaps ? 1 : 0;
        badNodes += fr.nodeOverlaps ? 1 : 0;
      }
    }
    if (o) worst.push({ seed: s, o });
  }
  worst = worst.sort((a, b) => b.o - a.o).slice(0, 12);
  out.textContent = `${N} scenes in ${(performance.now() - t0).toFixed(0)} ms\nlabel overlaps (front view): ${bad}\nobject overlaps (front view): ${badNodes}\nworst (all 4 views): ${worst.map((w) => `${w.seed}:${w.o}`).join(" ")}`;
  (window as any).__fuzz = { bad, badNodes, worst };
  for (const w of worst.slice(0, 4)) {
    const host = document.createElement("div");
    root.appendChild(host);
    const h = mountScene(host, randomScene(w.seed), { icon });
    h.start(true);
  }
}

function one() {
  const seed = Number(q.get("seed") ?? 0);
  const steps = q.get("kind") === "lesson" ? randomLesson(seed) : randomScene(seed);
  const host = document.createElement("div");
  root.appendChild(host);
  const h = mountScene(host, steps, { icon });
  h.start(true);
  if (q.get("yaw")) h.turn(Number(q.get("yaw")));
  (window as any).__h = () => h;
}

/** Real-DOM checks in the real engine: no clipped label text, no touching pills, words fit on blocks. */
async function domtest() {
  // the label fonts, loaded before anything is measured (as the board does at start)
  await Promise.all(['600 12px "Fredoka Variable"', '500 12px "Recursive Variable"'].map((f) => document.fonts.load(f).catch(() => [])));
  await document.fonts.ready;
  const n = Number(q.get("n") ?? 100);
  const from = Number(q.get("from") ?? 0);
  const out = { scenes: 0, pills: 0, clipped: 0, overlaps: 0, faceTooWide: 0, errors: 0, notes: [] as string[] };
  const onErr = () => out.errors++;
  window.addEventListener("error", onErr);
  for (let i = from; i < from + n; i++) {
    const host = document.createElement("div");
    root.appendChild(host);
    let h: SceneHandle | null = null;
    try {
      h = mountScene(host, i % 4 === 3 ? randomLesson(i) : randomScene(i), { icon });
      h.start(true);
      for (const yaw of [0, 90]) {
        if (yaw) h.turn(90);
        const pills = [...host.querySelectorAll<HTMLElement>(".iso-pill")].filter((p) => p.style.opacity !== "0");
        out.pills += pills.length;
        for (const p of pills) {
          const span = p.querySelector<HTMLElement>("span:last-child");
          if (span && span.scrollWidth > span.clientWidth + 1) {
            out.clipped++;
            if (out.notes.length < 12) out.notes.push(`clip ${i}@${yaw}: "${span.textContent}" ${span.scrollWidth}>${span.clientWidth}`);
          }
        }
        const rs = pills.map((p) => p.getBoundingClientRect());
        for (let a = 0; a < rs.length; a++)
          for (let b = a + 1; b < rs.length; b++) {
            const A = rs[a], B = rs[b];
            if (A.left < B.right - 1 && B.left < A.right - 1 && A.top < B.bottom - 1 && B.top < A.bottom - 1) {
              out.overlaps++;
              if (out.notes.length < 12) out.notes.push(`overlap ${i}@${yaw}: ${pills[a].textContent} / ${pills[b].textContent}`);
            }
          }
        const fr = h.frame();
        for (const f of host.querySelectorAll<HTMLElement>(".iso-face")) {
          const node = fr?.nodes.find((x) => x.face && Math.abs(x.face.x - parseFloat(f.style.transform.split("(")[1])) < 1);
          if (!node) continue;
          const z = parseFloat(host.querySelector<HTMLElement>(".iso-labels")!.style.transform.split("scale(")[1]) || 1;
          const wReal = f.getBoundingClientRect().width / z;
          if (wReal > (node.bb.x1 - node.bb.x0) * 0.86) {
            out.faceTooWide++;
            if (out.notes.length < 12) out.notes.push(`face ${i}: "${f.textContent}" ${wReal.toFixed(0)} > ${((node.bb.x1 - node.bb.x0) * 0.86).toFixed(0)}`);
          }
        }
      }
      out.scenes++;
    } catch (e) {
      out.errors++;
      if (out.notes.length < 12) out.notes.push(`threw ${i}: ${e}`);
    }
    h?.dispose();
    host.remove();
  }
  window.removeEventListener("error", onErr);
  (window as any).__domtest = out;
}

if (mode === "catalog") catalog();
else if (mode === "one") one();
else if (mode === "domtest") void domtest();
else if (mode === "fuzz") fuzz();
else demo();
