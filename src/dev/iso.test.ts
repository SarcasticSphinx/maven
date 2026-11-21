// Stress test for the isometric engine (runs in Node, no DOM):
//   esbuild src/dev/iso.test.ts --bundle --platform=node --outfile=/tmp/iso-test.mjs && node /tmp/iso-test.mjs [count]
// Builds thousands of random and hostile scenes, looks at every one from all
// four corners, and fails on crashes, NaN geometry, labels covering things,
// objects covering each other, lost nodes or links, or nondeterminism.

import { makeView, type Op } from "../board/iso/geom";
import { buildFrame, monoMeasure, type Frame } from "../board/iso/frame";
import { layoutScene } from "../board/iso/layout";
import { LIBRARY } from "../board/iso/library";
import { cardSize, labelRoomFor, modelFrom, solve, YAWS } from "../board/iso/solve";
import type { SceneIn } from "../board/iso/spec";
import { HOSTILE, randomLesson, randomScene } from "./iso-fuzz";

// Node globals without pulling Node typings into the app's tsconfig
const proc = (globalThis as unknown as { process: { argv: string[]; exit: (c: number) => never } }).process;
const N = Number(proc.argv[2] ?? 2000);
const fails: string[] = [];
const fail = (what: string) => {
  if (fails.length < 60) fails.push(what);
};

function finiteOps(ops: Op[]): boolean {
  const ok = (n: unknown) => typeof n === "number" && Number.isFinite(n);
  for (const o of ops) {
    if ("pts" in o && o.pts) for (const p of o.pts) if (!ok(p[0]) || !ok(p[1])) return false;
    if (o.t === "circle" && (!ok(o.cx) || !ok(o.cy) || !ok(o.r))) return false;
    if (o.t === "rgrad" && (!ok(o.cx) || !ok(o.cy) || !ok(o.r))) return false;
    if (o.t === "hgrad" && o.stops.some((s) => !ok(s.x))) return false;
    if (o.t === "path" && /NaN|Infinity/.test(o.d)) return false;
  }
  return true;
}

function checkFrame(f: Frame, tag: string): { label: number; node: number } {
  for (const n of f.nodes) if (!finiteOps(n.ops)) fail(`${tag}: NaN in object ${n.id}`);
  for (const p of f.pills) if (![p.rect.x, p.rect.y, p.rect.w, p.rect.h].every(Number.isFinite)) fail(`${tag}: NaN pill ${p.key}`);
  for (const l of f.links) if (l.pts.some((p) => !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) fail(`${tag}: NaN link ${l.key}`);
  for (const z of f.zones) if (z.text && !z.text.matrix.every(Number.isFinite)) fail(`${tag}: NaN zone text`);
  if (![f.bounds.x0, f.bounds.y0, f.bounds.x1, f.bounds.y1].every(Number.isFinite)) fail(`${tag}: NaN bounds`);
  return { label: f.overlaps, node: f.nodeOverlaps };
}

type Stat = { scenes: number; views: number; labelViews: number; nodeViews: number; frontLabel: number; frontNode: number; ms: number[] };
const stat: Stat = { scenes: 0, views: 0, labelViews: 0, nodeViews: 0, frontLabel: 0, frontNode: 0, ms: [] };
const bad: { name: string; o: number }[] = [];

function run(name: string, steps: SceneIn[]) {
  let m;
  try {
    m = modelFrom(steps);
  } catch (e) {
    fail(`${name}: merge threw ${e}`);
    return;
  }
  const t0 = performance.now();
  let s;
  try {
    s = solve(m, monoMeasure);
  } catch (e) {
    fail(`${name}: solve threw ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
    return;
  }
  stat.ms.push(performance.now() - t0);
  stat.scenes++;
  // nothing lost
  for (const n of m.nodes) if (!s.layout.cells.has(n.id)) fail(`${name}: node ${n.id} not placed`);
  const ids = new Set(m.nodes.map((n) => n.id));
  for (const l of m.links) if (ids.has(l.from) && ids.has(l.to) && !s.layout.routes.some((r) => r.key === l.key)) fail(`${name}: link ${l.key} not routed`);
  // same input, same picture
  const again = layoutScene(m, { gap: s.gap, labelRoom: labelRoomFor(m) });
  const pos = (lay: typeof again) => JSON.stringify([...lay.cells.values()].map((c) => [c.id, +c.x.toFixed(4), +c.y.toFixed(4), +c.z.toFixed(4)]));
  if (pos(again) !== pos(s.layout)) fail(`${name}: layout not deterministic`);
  // card size sane
  const cs = cardSize(s);
  if (!(cs.w >= 300 && cs.w <= 900 && cs.h >= 200 && cs.h <= 700)) fail(`${name}: odd card size ${cs.w}x${cs.h}`);
  let total = 0;
  for (const yaw of YAWS) {
    let f: Frame;
    try {
      f = buildFrame(m, s.layout, makeView(yaw), monoMeasure, new Map());
    } catch (e) {
      fail(`${name}@${yaw}: frame threw ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`);
      continue;
    }
    const r = checkFrame(f, `${name}@${yaw}`);
    stat.views++;
    if (r.label) stat.labelViews++;
    if (r.node) stat.nodeViews++;
    if (yaw === 0 && r.label) stat.frontLabel++;
    if (yaw === 0 && r.node) stat.frontNode++;
    total += r.label + r.node;
    // half-turned views (while dragging) must not crash or NaN either
    const mid = buildFrame(m, s.layout, makeView(yaw + 45), monoMeasure, new Map());
    checkFrame(mid, `${name}@${yaw + 45}`);
  }
  if (total) bad.push({ name, o: total });
}

const t0 = performance.now();
// 1. every object, alone, from every side
let objOk = 0;
for (const name of Object.keys(LIBRARY)) {
  const m = modelFrom([{ type: "scene", id: "o", nodes: [{ id: "x", obj: name, label: name }] } as SceneIn]);
  const s = solve(m);
  let good = true;
  for (const yaw of [0, 45, 90, 135, 180, 225, 270, 315]) {
    const f = buildFrame(m, s.layout, makeView(yaw), monoMeasure, new Map());
    const n = f.nodes[0];
    if (!n || !n.ops.length || n.hull.length < 3 || !finiteOps(n.ops)) {
      fail(`object ${name}@${yaw}: empty or NaN`);
      good = false;
    }
  }
  if (good) objOk++;
}
// 2. hostile inputs
for (const h of HOSTILE) run(`hostile:${h.name}`, h.steps as SceneIn[]);
// 3. random scenes and growing lessons
for (let i = 0; i < N; i++) run(`random:${i}`, randomScene(i));
for (let i = 0; i < Math.floor(N / 4); i++) run(`lesson:${i}`, randomLesson(i));

stat.ms.sort((a, b) => a - b);
const p = (q: number) => stat.ms[Math.min(stat.ms.length - 1, Math.floor(stat.ms.length * q))]?.toFixed(1);
bad.sort((a, b) => b.o - a.o);
console.log(JSON.stringify({
  objects: `${objOk}/${Object.keys(LIBRARY).length} clean from 8 angles`,
  scenes: stat.scenes,
  views: stat.views,
  frontViewLabelOverlapScenes: stat.frontLabel,
  frontViewObjectOverlapScenes: stat.frontNode,
  anyViewLabelOverlap: stat.labelViews,
  anyViewObjectOverlap: stat.nodeViews,
  solveMs: { p50: p(0.5), p95: p(0.95), max: stat.ms[stat.ms.length - 1]?.toFixed(1) },
  seconds: ((performance.now() - t0) / 1000).toFixed(1),
  worst: bad.slice(0, 15).map((b) => `${b.name}:${b.o}`),
  failures: fails,
}, null, 1));
proc.exit(fails.length ? 1 : 0);
