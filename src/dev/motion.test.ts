// Tests for motion on the board (runs in Node, no DOM):
// * the clock: continuous at every frame, whatever way a run ends;
// * formulas, paths and pivots put parts where the physics says;
// * a moving drawing keeps its size, its labels and everything inside it;
// * a step's change glides from the old place to the new one;
// * graphs: a dot rides its curve, axes stand still, a wave moves;
// * bad input is reported, never thrown and never NaN.

import { momentAt, playOf } from "../board/motion";
import { buildPlot, namesIn } from "../board/plot";
import { mergeDiagram, poseDiagram, roughMeasure, type DiaSpec } from "../board/widgets/diagram";
import { layoutGeometry } from "../board/widgets/geometry";
import { between, evenPath, hasFormulas, momentsOf, planMotion, readMotion, trailsOf } from "../board/widgets/moving";
import { MOTION } from "./lessons";

const proc = (globalThis as unknown as { process: { exit: (c: number) => never } }).process;
let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  }
}
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

// ---- what to play
check("no play, no motion", playOf({}) === null && playOf({ play: false }) === null);
check("seconds are real by default", playOf({ play: { to: 4 } })!.secs === 4);
check("a param takes 4 s", playOf({ play: { name: "h", from: 1, to: 0 } })!.secs === 4);
check("the short form", playOf({ play: 3 })!.to === 3 && playOf({ play: true })!.to === 6);
check("silly times are kept watchable", playOf({ play: { to: 1e6 } })!.secs === 6 && playOf({ play: { to: 1, secs: 9999 } })!.secs === 60 && playOf({ play: { from: 2, to: 2 } })!.to === 3);

// ---- the clock never jumps
for (const then of ["loop", "bounce", "stop"])
  for (const closed of [true, false]) {
    const p = playOf({ play: { to: 2, then } })!;
    let worst = 0;
    let last = momentAt(p, 0, closed).v;
    for (let ms = 16; ms < 14000; ms += 16) {
      const v = momentAt(p, ms, closed).v;
      // a closed loop goes from its end to its start: the same picture
      const step = closed && then === "loop" ? Math.min(Math.abs(v - last), 2 - Math.abs(v - last)) : Math.abs(v - last);
      worst = Math.max(worst, step);
      last = v;
    }
    check(`${then}${closed ? " (closed)" : ""} is continuous`, worst < 0.1, worst);
  }

// ---- a pendulum, a crank, a path
const dia = (name: string, step = 0) => (MOTION[name][step].board as unknown as DiaSpec[])[0];
const read = (s: DiaSpec) => {
  const play = playOf(s, hasFormulas(s));
  return { play, m: readMotion(s, play, s.params ?? {}) };
};
{
  const { m, play } = read(dia("pendulum"));
  check("pendulum moves, and closes on itself", m.moves && m.closed, m.errors);
  const plan = planMotion(m, play, roughMeasure).plan;
  const bob = (t: number) => poseDiagram(m.at(t), plan).shapes.find((s) => s.key === "p:bob")!;
  const pivot = [plan.frame.x, plan.frame.y];
  const len = (t: number) => Math.hypot(bob(t).cx - pivot[0], bob(t).cy - pivot[1]) / plan.frame.k;
  check("the string keeps its length", [0, 0.3, 0.5, 1].every((t) => near(len(t), 1, 0.01)), [len(0), len(0.5)]);
  check("it hangs straight down in the middle of the swing", near(bob(0.5).cx, pivot[0], 0.2));
  check("and swings to both sides", bob(0).cx > pivot[0] + 20 && bob(1).cx < pivot[0] - 20);
  check("live numbers", m.readouts.length === 2 && near(m.readouts[0].at(0), 20) && near(m.readouts[1].at(0.5), 1.1, 1e-9));
  const [trail] = trailsOf(dia("pendulum"), m, play, plan);
  check("a trail grows", trail.upTo(0) === "" || trail.upTo(0).length < trail.upTo(0.5).length);
}
{
  const { m } = read(dia("piston"));
  const at = (t: number) => Object.fromEntries(m.at(t).parts!.map((p) => [p.id, p]));
  for (const t of [0, 1, 2.5, 4]) {
    const [a, b] = at(t).rod.pts as [number, number][];
    check(`the rod never stretches (${t})`, near(Math.hypot(a[0] - b[0], a[1] - b[1]), 2.5, 1e-9));
  }
}
{
  const { m } = read(dia("projectile"));
  check("a throw doesn't close: it is held and glides back", m.moves && !m.closed);
  const up = m.at(0.2).forces!.find((f) => f.id === "vy")!;
  const down = m.at(1.8).forces!.find((f) => f.id === "vy")!;
  check("a negative force points the other way", up.dir === "up" && down.dir === "down" && (down.len as number) > 0, [up, down]);
}
{
  const p = evenPath([[0, 0], [1, 0], [10, 0]]);
  check("along a path: even speed however its points are spaced", near(p(0.5).at[0], 5, 0.15) && near(p(1).at[0], 10, 1e-9), p(0.5));
  const { m } = read(dia("along"));
  check("a round trip closes", m.closed);
}
check("ramp eases between its ends", (() => {
  const s = readMotion({ parts: [{ id: "a", shape: "circle", r: 1, at: ["5*ramp(t,1,2)", 0] }] }, playOf({ play: 3 }), {});
  const x = (t: number) => (s.at(t).parts![0].at as number[])[0];
  return x(0.5) === 0 && near(x(1.5), 2.5) && x(2.5) === 5;
})());
check("sliders reach the formulas", (() => {
  const s = readMotion({ parts: [{ id: "a", shape: "circle", r: 1, at: ["g*t", 0] }] }, playOf({ play: 2 }), { g: 3 });
  return near((s.at(2).parts![0].at as number[])[0], 6);
})());

// ---- the whole way through: inside the picture, finite, labels apart
for (const [name, steps] of Object.entries(MOTION)) {
  let cur: Record<string, unknown> | null = null;
  for (const st of steps)
    for (const it of st.board as Record<string, unknown>[]) {
      if (it.type !== "diagram") continue;
      cur = cur && cur.id === it.id ? mergeDiagram(cur, it) : it;
      const { m, play } = read(cur as DiaSpec);
      const { plan } = planMotion(m, play, roughMeasure);
      let out = 0;
      let bad = 0;
      let on = 0;
      for (const s of momentsOf(m, play, 97)) {
        const L = poseDiagram(s, plan);
        const nums = L.shapes.flatMap((x) => (x.d.match(/-?\d+(\.\d+)?(e[+-]?\d+)?|NaN|Infinity/g) ?? []).map(Number));
        if (!nums.every(Number.isFinite)) bad++;
        for (const l of L.labels) if (l.box.x < -1 || l.box.y < -1 || l.box.x + l.box.w > L.W + 1 || l.box.y + l.box.h > L.H + 1) out++;
        L.labels.forEach((a, i) => L.labels.slice(i + 1).forEach((b) => {
          if (Math.min(a.box.x + a.box.w, b.box.x + b.box.w) - Math.max(a.box.x, b.box.x) > 3 && Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y) > 3) on++;
        }));
      }
      check(`${name}: finite all the way`, bad === 0, bad);
      check(`${name}: labels stay in the picture`, out === 0, out);
      check(`${name}: labels stay apart`, on === 0, on);
    }
}

// ---- a step's change glides
{
  const a = dia("step-moves");
  const b = mergeDiagram(a as Record<string, unknown>, dia("step-moves", 1) as Record<string, unknown>) as DiaSpec;
  const rot = (k: number) => between(a, b, k).parts!.find((p) => p.id === "beam")!.rot ?? 0;
  check("a beam tips by degrees", near(rot(0) as number, 0) && near(rot(0.5) as number, -7) && rot(1) === -14, [rot(0), rot(0.5), rot(1)]);
  const turn = between({ parts: [{ id: "x", shape: "rect", rot: 350 }] }, { parts: [{ id: "x", shape: "rect", rot: 10 }] }, 0.5).parts![0].rot as number;
  check("turns go the short way round", near(((turn % 360) + 360) % 360, 0), turn);
}

// ---- graphs
{
  const axes = { x: { from: 0, to: 4 }, y: { from: -4, to: 4 } };
  const wave = (v: number) => buildPlot({ axes, series: [{ name: "w", expr: "3*sin(pi*(x-t))" }], follow: [{ on: "w", x: 1.5 }], live: { name: "t", v } });
  check("a wave moves with t", wave(0).series[0].d !== wave(0.4).series[0].d && !wave(0).errors.length, wave(0).errors);
  check("a point of it only goes up and down", wave(0).follow[0].x === wave(0.4).follow[0].x && wave(0).follow[0].y !== wave(0.4).follow[0].y);
  const time = (v: number) => buildPlot({ axes, series: [{ name: "c", expr: "cos(pi*t)" }], follow: [{ on: "c" }], live: { name: "t", v } });
  check("over a time axis the curve stands still and the dot moves", time(0).series[0].d === time(1).series[0].d && time(0).follow[0].x < time(1).follow[0].x);
  check("the dot is on the curve", near(time(1).follow[0].y, time(1).box.y1 - (3 / 8) * (time(1).box.y1 - time(1).box.y0), 0.01));
  const line = buildPlot({ axes: { x: { from: 0, to: 3 }, y: { from: 0, to: 9 } }, series: [{ name: "l", expr: "4*x-3" }] });
  const ys = [...line.series[0].d.matchAll(/ (-?[\d.]+)/g)].map((m) => Number(m[1]));
  check("a line that leaves the plot stops at its edge", ys.filter((y) => y >= line.box.y1 + 1.9).length <= 2, ys.slice(0, 5));
  check("names in a formula", [...namesIn("a*sin(2*pi*t)")].sort().join() === "a,t" && namesIn("((").size === 0);
}

// ---- geometry keeps its view while it turns
{
  const at = (t: number) => ({ points: { O: [0, 0], P: ["cos(t)", "sin(t)"] }, shapes: [{ seg: ["O", "P"] }], params: { t } });
  const all = [0, 1, 2, 3, 4, 5, 6].map(at) as Parameters<typeof layoutGeometry>[1];
  const [a, b] = [layoutGeometry(at(0) as never, all), layoutGeometry(at(2) as never, all)];
  check("geometry: same size at every moment", a.W === b.W && a.H === b.H);
}

// ---- junk
for (const j of [
  { play: 3, parts: [{ id: "a", shape: "circle", r: 1, at: ["nope(t)", 0] }] },
  { play: 3, vars: { x: "1/t" }, parts: [{ id: "a", shape: "circle", r: 1, at: ["x", 0] }] },
  { play: { to: "x", secs: -1 }, vars: "x", parts: [{ id: "a", shape: "line", pts: [["t", 0], ["t", "y"]] }] },
  { play: {}, parts: [{ id: "a", shape: "rect", size: ["t", 1], at: [0, 0], along: "missing" }], show: [["n"], 3] },
  { play: 1, vars: { a: "b", b: "a" }, forces: [{ at: "zz", dir: "t", len: "a" }] },
  { play: 2, parts: [{ id: "a", shape: "circle", r: 1, at: ["exp(500*t)", 0] }] },
]) {
  const name = `junk ${JSON.stringify(j).slice(0, 60)}`;
  try {
    const { m, play } = read(j as unknown as DiaSpec);
    const { plan } = planMotion(m, play, roughMeasure);
    const L = poseDiagram(m.at(1), plan);
    check(name, [L.W, L.H, ...L.shapes.flatMap((s) => [s.cx, s.cy])].every(Number.isFinite) && L.W < 5000, [L.W, L.H]);
  } catch (e) {
    check(`${name} threw`, false, String(e));
  }
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
