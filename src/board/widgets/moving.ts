// Diagrams that move. The lesson writes numbers as formulas of the played
// value ("at": ["x", "y"], "vars": {"x": "3*sin(a)"}); this module works out
// the whole drawing at any moment, and the drawings in between when a step
// changes a part. Pure functions, no DOM: the board (Widgets.tsx) draws them.

import { compileVars, namesIn, niceStep } from "../plot";
import type { Play } from "../motion";
import { centresOf, linePath, planDiagram, poseDiagram, type DiaFlow, type DiaForce, type DiaLayout, type DiaPart, type DiaPlan, type DiaSpec, type Pt, type TextMeasure } from "./diagram";

type Vals = number[];
type Num = (v: Vals) => number;

const plain = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const DIR_WORDS = new Set(["right", "east", "forward", "up", "north", "upward", "left", "west", "back", "backward", "down", "south", "downward"]);
const PART_NUMS = ["at", "size", "r", "pts", "rot", "about", "move", "chord", "camber", "angle", "labelAt"] as const;

export type Readout = { name: string; unit: string; digits: number; at: (v: number) => number };
export type Moving = {
  /** Something here changes with the played value. */
  moves: boolean;
  at: (v: number) => DiaSpec;
  /** Ends where it began, so runs join up without a seam. */
  closed: boolean;
  readouts: Readout[];
  errors: string[];
};

/** Is anything in the drawing a formula of time? (Then it moves even if "play" was forgotten.) */
export function hasFormulas(spec: DiaSpec): boolean {
  const timed = (v: unknown): boolean => (Array.isArray(v) ? v.some(timed) : typeof v === "string" && plain(v) === null && namesIn(v).has("t"));
  return (
    Object.values(spec.vars && typeof spec.vars === "object" ? spec.vars : {}).some(timed) ||
    list(spec.parts).some((p) => p.along !== undefined || PART_NUMS.some((k) => timed(p[k]))) ||
    list(spec.forces).some((f) => timed(f.len) || (Array.isArray(f.at) && timed(f.at)) || (Array.isArray(f.dir) && timed(f.dir)))
  );
}
const list = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);

/** Points along a path at even distances, following the same curve the board draws. */
export function evenPath(p: Pt[], loops = false): (u: number) => { at: Pt; deg: number } {
  const fine: Pt[] = [];
  const n = p.length;
  const q = (i: number) => p[Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i + 1 < n; i++) {
    const [a, b, c, d] = [q(i - 1), q(i), q(i + 1), q(i + 2)];
    const c1: Pt = [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6];
    const c2: Pt = [c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6];
    for (let j = 0; j < 16; j++) {
      const t = j / 16;
      const m = 1 - t;
      const f = (k: 0 | 1) => m * m * m * b[k] + 3 * m * m * t * c1[k] + 3 * m * t * t * c2[k] + t * t * t * c[k];
      fine.push([f(0), f(1)]);
    }
  }
  fine.push(p[n - 1]);
  const run = [0];
  for (let i = 1; i < fine.length; i++) run.push(run[i - 1] + Math.hypot(fine[i][0] - fine[i - 1][0], fine[i][1] - fine[i - 1][1]));
  const total = run[run.length - 1];
  const heading = (i: number) => (Math.atan2(fine[i + 1][1] - fine[i][1], fine[i + 1][0] - fine[i][0]) * 180) / Math.PI;
  // round a loop, the heading at the end runs into the one at the start
  const kink = loops ? ((((heading(0) - heading(fine.length - 2)) % 360) + 540) % 360) - 180 : 0;
  return (u) => {
    const s = Math.max(0, Math.min(1, u)) * total;
    let lo = 0;
    let hi = run.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (run[mid] <= s) lo = mid;
      else hi = mid;
    }
    const k = run[hi] > run[lo] ? (s - run[lo]) / (run[hi] - run[lo]) : 0;
    const [a, b] = [fine[lo], fine[hi]];
    return { at: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], deg: heading(lo) + (u < 0.05 ? -kink / 2 * (1 - u / 0.05) : u > 0.95 ? (kink / 2) * ((u - 0.95) / 0.05) : 0) };
  };
}

/** Read a diagram's formulas once; `at(v)` is then the plain drawing at that moment. */
export function readMotion(spec: DiaSpec, play: Play | null, params: Record<string, number>): Moving {
  const errors: string[] = [];
  const name = play?.name ?? "t";
  const known: Record<string, number> = {};
  for (const [k, v] of Object.entries(params)) if (plain(v) !== null && k !== name) known[k] = plain(v) as number;

  // the named steps of the calculation, each able to use the ones before it
  const names = [name];
  const steps: Num[] = [];
  let used = false; // set when a formula is read at all
  const read = (src: unknown): Num | null => {
    try {
      const f = compileVars(String(src), names, known);
      // a value that can't be worked out at some moment (1/0) keeps the last one that could
      let good = 0;
      return (v) => {
        const x = f(...v);
        return Number.isFinite(x) ? (good = x) : good;
      };
    } catch (e) {
      errors.push(`"${String(src).slice(0, 40)}": ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  };
  for (const [k, src] of Object.entries(spec.vars && typeof spec.vars === "object" ? spec.vars : {}).slice(0, 24)) {
    const f = read(src);
    if (!f || k === name) continue;
    names.push(k);
    steps.push(f);
  }
  const values = (x: number): Vals => {
    const v = [x];
    for (const f of steps) v.push(f(v));
    return v;
  };

  /** A field as sent: plain numbers stay as they are, formulas become functions. */
  const field = (raw: unknown): ((v: Vals) => unknown) => {
    if (Array.isArray(raw)) {
      const kids = raw.map(field);
      return (v) => kids.map((f) => f(v));
    }
    if (typeof raw !== "string" || plain(raw) !== null) return () => raw;
    used = true;
    const f = read(raw);
    return f ?? (() => undefined);
  };

  const flows = list(spec.flows).map((f) => {
    const pts = field(f.pts);
    return (v: Vals): DiaFlow => ({ ...f, pts: pts(v) });
  });
  const parts = list(spec.parts).map((p) => {
    const fs = PART_NUMS.filter((k) => p[k] !== undefined && p[k] !== null).map((k) => [k, field(p[k])] as const);
    const route = p.along === undefined ? null : typeof p.along === "string" ? list(spec.flows).find((f) => f.id === p.along)?.pts : p.along;
    const way = Array.isArray(route) ? (route as unknown[]).map((q) => (Array.isArray(q) && plain(q[0]) !== null && plain(q[1]) !== null ? ([plain(q[0]), plain(q[1])] as Pt) : null)).filter((q): q is Pt => !!q) : [];
    const loops = way.length > 2 && Math.hypot(way[0][0] - way[way.length - 1][0], way[0][1] - way[way.length - 1][1]) < 1e-6;
    const go = way.length >= 2 ? evenPath(way, loops) : null;
    if (p.along !== undefined && !go) errors.push(`part ${p.id ?? ""}: "along" needs a flow's id or 2+ points`);
    if (go) used = true;
    return (v: Vals): DiaPart => {
      const out = { ...p } as Record<string, unknown>;
      for (const [k, f] of fs) out[k] = f(v);
      if (go && play) {
        const g = go((v[0] - play.from) / (play.to - play.from));
        out.at = g.at;
        if (p.turn) out.rot = (plain(out.rot) ?? 0) + g.deg;
      } else if (go && !out.at) out.at = way[0];
      delete out.along;
      return out as DiaPart;
    };
  });
  const forces = list(spec.forces).map((f) => {
    const at = Array.isArray(f.at) ? field(f.at) : () => f.at;
    const dir = typeof f.dir === "string" && DIR_WORDS.has(f.dir.trim().toLowerCase()) ? () => f.dir : field(f.dir);
    const signed = typeof f.len === "string" && plain(f.len) === null;
    const len = field(f.len);
    return (v: Vals): DiaForce => {
      const out: DiaForce = { ...f, at: at(v), dir: dir(v), len: len(v) as number };
      if (!signed) return out;
      // a force whose formula goes negative points the other way; at nothing it all but vanishes
      const l = plain(out.len) ?? 0;
      if (l < 0) out.dir = flip(out.dir);
      out.len = Math.max(1e-4, Math.abs(l));
      return out;
    };
  });

  const at = (x: number): DiaSpec => {
    const v = values(x);
    return { ...spec, parts: parts.map((f) => f(v)), forces: forces.map((f) => f(v)), flows: flows.map((f) => f(v)) };
  };

  const readouts: Readout[] = [];
  const raw = Array.isArray(spec.show) ? (Array.isArray(spec.show[0]) ? (spec.show as unknown[][]) : [spec.show as unknown[]]) : [];
  for (const r of raw.slice(0, 4)) {
    const f = Array.isArray(r) && r.length >= 2 ? read(r[1]) : null;
    if (!f) continue;
    const g = (x: number) => f(values(x));
    // enough decimals to see it change, and always the same number of them
    const xs = play ? Array.from({ length: 33 }, (_, i) => g(play.from + ((play.to - play.from) * i) / 32)) : [g(0)];
    const spread = Math.max(...xs) - Math.min(...xs) || Math.abs(xs[0]) || 1;
    readouts.push({ name: String(r[0]), unit: r[2] === undefined ? "" : String(r[2]), digits: Math.max(0, Math.min(4, -Math.floor(Math.log10(niceStep(spread, 40)) + 1e-9))), at: g });
  }

  const moves = used && !!play;
  let closed = false;
  if (moves && play) {
    // closed when the last moment is the first again, to within what an eye would notice
    const a = flat(at(play.from));
    const b = flat(at(play.to));
    const size = Math.max(1e-9, ...flat(at(play.from + (play.to - play.from) * 0.37)).map(Math.abs), ...a.map(Math.abs));
    closed = a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < size * 0.012);
  }
  return { moves, at, closed, readouts, errors };
}

const flip = (d: unknown): unknown => {
  if (Array.isArray(d)) return d.map((x) => -(plain(x) ?? 0));
  const n = plain(d);
  if (n !== null) return n + 180;
  const w = String(d).trim().toLowerCase();
  const opposite: Record<string, string> = { up: "down", north: "down", upward: "down", down: "up", south: "up", downward: "up", left: "right", west: "right", back: "right", backward: "right" };
  return opposite[w] ?? "left";
};

/** Every number that places something, in order; a turn counts by where it points, so 360° is 0°. */
function flat(s: DiaSpec): number[] {
  const out: number[] = [];
  const push = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(push);
    else if (plain(v) !== null) out.push(plain(v) as number);
  };
  for (const p of s.parts ?? []) {
    for (const k of PART_NUMS) if (k !== "rot" && k !== "angle") push(p[k]);
    for (const a of [p.rot, p.angle]) if (plain(a) !== null) out.push(Math.cos(((plain(a) as number) * Math.PI) / 180), Math.sin(((plain(a) as number) * Math.PI) / 180));
  }
  for (const f of s.forces ?? []) (push(f.at), push(f.len), push(f.dir));
  return out;
}

/** The moments a movement is laid out for (its size and its labels hold for all of them). */
export const momentsOf = (m: Moving, play: Play | null, n = 28): DiaSpec[] =>
  m.moves && play ? Array.from({ length: n + 1 }, (_, i) => m.at(play.from + ((play.to - play.from) * i) / n)) : [m.at(play?.from ?? 0)];

export type Trail = { key: string; color: string; upTo: (u: number) => string };
/** The paths left behind by parts with "trail": the way a point has come so far. */
export function trailsOf(spec: DiaSpec, m: Moving, play: Play | null, plan: DiaPlan): Trail[] {
  const want = list(spec.parts).filter((p) => p.trail && p.id);
  if (!want.length || !m.moves || !play) return [];
  const N = 180;
  const ways = new Map<string, Pt[]>(want.map((p) => [p.id!, []]));
  for (let i = 0; i <= N; i++) {
    const c = centresOf(m.at(play.from + ((play.to - play.from) * i) / N));
    for (const [id, w] of ways) {
      const q = c.get(id);
      if (q) w.push([q[0] * plan.frame.k + plan.frame.x, plan.frame.y - q[1] * plan.frame.k]);
    }
  }
  return want
    .filter((p) => ways.get(p.id!)!.length === N + 1)
    .map((p) => {
      const w = ways.get(p.id!)!;
      return {
        key: p.id!,
        color: typeof p.color === "string" ? p.color : "gray",
        upTo: (u) => {
          const x = Math.max(0, Math.min(1, u)) * N;
          const i = Math.floor(x);
          const pts = w.slice(0, i + 1);
          if (i < N) pts.push([w[i][0] + (w[i + 1][0] - w[i][0]) * (x - i), w[i][1] + (w[i + 1][1] - w[i][1]) * (x - i)]);
          return pts.length > 1 ? linePath(pts, false, 100) : "";
        },
      };
    });
}

// ---------------------------------------------------------------- changes between two steps

const mix = (a: unknown, b: unknown, k: number): unknown => {
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return b.map((x, i) => mix(a[i], x, k));
  const x = plain(a);
  const y = plain(b);
  return x !== null && y !== null ? x + (y - x) * k : b;
};
/** Angles turn the short way round. */
const turnMix = (a: unknown, b: unknown, k: number): unknown => {
  const x = plain(a);
  const y = plain(b);
  return x === null || y === null ? b : y - ((((y - x) % 360) + 540) % 360 - 180) * (1 - k);
};

/** The drawing `k` of the way from one state to the next: parts, forces and flows with the same id move over, new ones are simply there. */
export function between(a: DiaSpec, b: DiaSpec, k: number): DiaSpec {
  if (k >= 1) return b;
  const pair = <T extends { id?: string }>(from: T[] | undefined, to: T[] | undefined, f: (x: T, y: T) => T): T[] => list(to).map((y) => {
    const x = y.id ? list(from).find((o) => o.id === y.id) : undefined;
    return x ? f(x, y) : y;
  });
  return {
    ...b,
    parts: pair(a.parts, b.parts, (x, y) => {
      if (x.shape !== y.shape) return y;
      const out = { ...y } as Record<string, unknown>;
      for (const key of PART_NUMS) if (y[key] !== undefined) out[key] = key === "rot" || key === "angle" ? turnMix(x[key] ?? 0, y[key], k) : mix(x[key], y[key], k);
      return out as DiaPart;
    }),
    forces: pair(a.forces, b.forces, (x, y) => ({ ...y, at: mix(x.at, y.at, k), dir: Array.isArray(y.dir) ? mix(x.dir, y.dir, k) : plain(y.dir) !== null ? turnMix(x.dir, y.dir, k) : y.dir, len: mix(x.len, y.len, k) as number })),
    flows: pair(a.flows, b.flows, (x, y) => ({ ...y, pts: mix(x.pts, y.pts, k) })),
  };
}

export const planBetween = (a: DiaPlan, b: DiaPlan, k: number): DiaPlan =>
  k >= 1 ? b : { ...b, frame: { k: a.frame.k + (b.frame.k - a.frame.k) * k, x: a.frame.x + (b.frame.x - a.frame.x) * k, y: a.frame.y + (b.frame.y - a.frame.y) * k } };

/** Is there anything to see between these two? (Otherwise the change needs no frames.) */
export function differs(a: DiaLayout, b: DiaLayout): boolean {
  const old = new Map<string, string>([...a.shapes, ...a.streams].map((s) => [s.key, s.d]));
  for (const s of [...b.shapes, ...b.streams]) if (old.has(s.key) && old.get(s.key) !== s.d) return true;
  const arrows = new Map(a.arrows.map((x) => [x.key, x]));
  for (const x of b.arrows) {
    const y = arrows.get(x.key);
    if (y && Math.hypot(x.x0 - y.x0, x.y0 - y.y0) + Math.hypot(x.x1 - y.x1, x.y1 - y.y1) > 0.5) return true;
  }
  const labels = new Map(a.labels.map((x) => [x.key, x]));
  for (const x of b.labels) {
    const y = labels.get(x.key);
    if (y && Math.hypot(x.box.x - y.box.x, x.box.y - y.box.y) > 0.5) return true;
  }
  return false;
}

export function planMotion(m: Moving, play: Play | null, measure: TextMeasure): { plan: DiaPlan; first: DiaLayout } {
  const moments = momentsOf(m, play);
  const plan = planDiagram(moments, measure);
  return { plan, first: poseDiagram(moments[0], plan, measure, m.moves) };
}
