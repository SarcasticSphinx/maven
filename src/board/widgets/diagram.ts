// Diagrams: a flat, exact drawing of a real thing seen from the side or cut
// open (a jet engine, a wing in the airflow, a heart, a lens, a pump, a
// circuit board), with forces as thick arrows, flows as streams of moving
// dots, and callout labels placed outside the drawing on leader lines, the
// way a good textbook figure is drawn. World coordinates, y up; the lesson
// never gives screen positions. Pure functions, no DOM (the text measure is
// injected, so tests run in Node).

export type Pt = [number, number];
export type DiaPart = {
  id?: string;
  shape?: string; // rect | circle | ellipse | poly | line | airfoil | spring | text
  at?: unknown; // centre
  size?: unknown; // [w, h] (rect, ellipse) or a number
  r?: number;
  pts?: unknown;
  smooth?: boolean;
  rot?: number; // degrees, counter-clockwise
  chord?: number;
  thickness?: number;
  camber?: number;
  angle?: number; // airfoil angle of attack, degrees (nose up)
  flip?: boolean;
  coils?: number;
  width?: number; // line width (px)
  arrow?: boolean;
  dashed?: boolean;
  color?: string;
  fill?: string | boolean; // false / "none": outline only
  hatch?: boolean; // a cut surface
  label?: string;
  labelAt?: unknown;
  text?: string;
  state?: string; // hot | active | ok | bad | dim | ghost
  anim?: string; // spin | pulse | bob | shake
};
export type DiaForce = { id?: string; at?: unknown; dir?: unknown; len?: number; label?: string; color?: string };
export type DiaFlow = { id?: string; pts?: unknown; label?: string; color?: string; speed?: number; width?: number; smooth?: boolean };
export type DiaSpec = {
  text?: string;
  view?: unknown; // [x0, y0, x1, y1]
  parts?: DiaPart[];
  forces?: DiaForce[];
  flows?: DiaFlow[];
  focus?: unknown;
  remove?: unknown;
};

export type Box = { x: number; y: number; w: number; h: number };
export type DiaShape = { key: string; d: string; closed: boolean; color: string; fill: string | null; hatch: boolean; width: number; dashed: boolean; arrow: boolean; state?: string; anim?: string; cx: number; cy: number; dim: boolean; order: number };
export type DiaArrow = { key: string; x0: number; y0: number; x1: number; y1: number; color: string; dim: boolean; order: number };
export type DiaStream = { key: string; d: string; color: string; speed: number; width: number; dim: boolean; order: number; end: [number, number, number] };
export type DiaLabel = { key: string; text: string; box: Box; kind: "part" | "force" | "flow" | "text"; color: string; leader: [number, number, number, number] | null; dim: boolean; order: number };
export type DiaLayout = { W: number; H: number; shapes: DiaShape[]; arrows: DiaArrow[]; streams: DiaStream[]; labels: DiaLabel[]; errors: string[] };

export type TextMeasure = (text: string) => number;
/** About right for the label font when nothing better is at hand (tests, Node). */
export const roughMeasure: TextMeasure = (t) => [...t].reduce((s, ch) => s + (/[A-Z]/.test(ch) ? 8.4 : /[ilj.,'|!]/.test(ch) ? 3.8 : /\s/.test(ch) ? 3.6 : 7.1), 0);

const MAX_W = 580;
const MAX_H = 340;
const LABEL_H = 22;
const LABEL_PAD = 9;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const pt = (v: unknown): Pt | null => {
  if (!Array.isArray(v) || v.length < 2) return null;
  const x = num(v[0]);
  const y = num(v[1]);
  return x === null || y === null ? null : [x, y];
};
const pts = (v: unknown, max = 80): Pt[] => (Array.isArray(v) ? v.slice(0, max).map(pt).filter((p): p is Pt => !!p) : []);
const size2 = (v: unknown, r?: number): Pt | null => {
  const n = num(v);
  if (n !== null && n > 0) return [n, n];
  const p = pt(v);
  if (p && p[0] > 0 && p[1] > 0) return p;
  return r && r > 0 ? [2 * r, 2 * r] : null;
};
const rotate = (p: Pt, c: Pt, deg: number): Pt => {
  if (!deg) return p;
  const a = (deg * Math.PI) / 180;
  const dx = p[0] - c[0];
  const dy = p[1] - c[1];
  return [c[0] + dx * Math.cos(a) - dy * Math.sin(a), c[1] + dx * Math.sin(a) + dy * Math.cos(a)];
};

/** A rounded rectangle as points (corner radius in world units). */
function roundRectPts(c: Pt, w: number, h: number, r: number): Pt[] {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  const out: Pt[] = [];
  const corners: [number, number, number][] = [
    [c[0] + w / 2 - rr, c[1] + h / 2 - rr, 0],
    [c[0] - w / 2 + rr, c[1] + h / 2 - rr, 90],
    [c[0] - w / 2 + rr, c[1] - h / 2 + rr, 180],
    [c[0] + w / 2 - rr, c[1] - h / 2 + rr, 270],
  ];
  for (const [x, y, a0] of corners) {
    if (rr <= 0) {
      out.push([x, y]);
      continue;
    }
    for (let k = 0; k <= 4; k++) {
      const a = ((a0 + (k * 90) / 4) * Math.PI) / 180;
      out.push([x + rr * Math.cos(a), y + rr * Math.sin(a)]);
    }
  }
  return out;
}

function ellipsePts(c: Pt, rx: number, ry: number, n = 48): Pt[] {
  const out: Pt[] = [];
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2;
    out.push([c[0] + rx * Math.cos(a), c[1] + ry * Math.sin(a)]);
  }
  return out;
}

/** A NACA four-digit wing section: leading edge on the left, the air coming from there. */
export function airfoilPts(c: Pt, chord: number, t: number, m: number, angle: number, flip: boolean): Pt[] {
  const p = 0.4;
  const n = 36;
  const upper: Pt[] = [];
  const lower: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const beta = (i / n) * Math.PI;
    const x = (1 - Math.cos(beta)) / 2; // denser at the nose
    const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
    const yc = m > 0 ? (x < p ? (m / (p * p)) * (2 * p * x - x * x) : (m / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x)) : 0;
    const dy = m > 0 ? (x < p ? ((2 * m) / (p * p)) * (p - x) : ((2 * m) / ((1 - p) ** 2)) * (p - x)) : 0;
    const th = Math.atan(dy);
    upper.push([x - yt * Math.sin(th), yc + yt * Math.cos(th)]);
    lower.push([x + yt * Math.sin(th), yc - yt * Math.cos(th)]);
  }
  const shape = [...upper, ...lower.reverse().slice(1, -1)].map(([x, y]): Pt => [c[0] + (x - 0.5) * chord, c[1] + y * chord]);
  const out = flip ? shape.map(([x, y]): Pt => [2 * c[0] - x, y]) : shape;
  // nose up: the leading edge rises (it is on the left, or on the right when flipped)
  return out.map((q) => rotate(q, c, flip ? angle : -angle));
}

function springPts(a: Pt, b: Pt, coils: number): Pt[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  const amp = Math.min(len * 0.12, 0.6);
  const n = Math.max(2, Math.min(30, Math.round(coils)));
  const out: Pt[] = [a];
  const lead = 0.12;
  out.push([a[0] + dx * lead, a[1] + dy * lead]);
  for (let i = 0; i < n * 2; i++) {
    const t = lead + ((i + 0.5) / (n * 2)) * (1 - 2 * lead);
    const s = i % 2 ? -1 : 1;
    out.push([a[0] + dx * t + nx * amp * s, a[1] + dy * t + ny * amp * s]);
  }
  out.push([a[0] + dx * (1 - lead), a[1] + dy * (1 - lead)]);
  out.push(b);
  return out;
}

/** Smooth path through points (Catmull-Rom as cubic Béziers). */
export function smoothPath(p: Pt[], closed: boolean): string {
  const n = p.length;
  if (n < 3) return linePath(p, closed);
  const at = (i: number) => (closed ? p[(i + n) % n] : p[Math.max(0, Math.min(n - 1, i))]);
  let d = `M${r1(p[0][0])} ${r1(p[0][1])}`;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${r1(c1[0])} ${r1(c1[1])} ${r1(c2[0])} ${r1(c2[1])} ${r1(p2[0])} ${r1(p2[1])}`;
  }
  return closed ? d + "Z" : d;
}
const r1 = (n: number) => Math.round(n * 10) / 10;
function linePath(p: Pt[], closed: boolean): string {
  if (!p.length) return "";
  return p.map((q, i) => `${i ? "L" : "M"}${r1(q[0])} ${r1(q[1])}`).join("") + (closed ? "Z" : "");
}

const DIRS: Record<string, number> = { right: 0, east: 0, forward: 0, up: 90, north: 90, upward: 90, left: 180, west: 180, back: 180, backward: 180, down: 270, south: 270, downward: 270 };
function dirOf(v: unknown): Pt | null {
  if (typeof v === "string" && v.trim().toLowerCase() in DIRS) {
    const a = (DIRS[v.trim().toLowerCase()] * Math.PI) / 180;
    return [Math.cos(a), Math.sin(a)];
  }
  const a = num(v);
  if (a !== null) return [Math.cos((a * Math.PI) / 180), Math.sin((a * Math.PI) / 180)];
  const p = pt(v);
  if (p) {
    const l = Math.hypot(p[0], p[1]);
    return l > 1e-9 ? [p[0] / l, p[1] / l] : null;
  }
  return null;
}

const area = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
function segHitsBox(a: Pt, b: Pt, r: Box): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const clip = (p: number, q: number) => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return clip(-dx, a[0] - r.x) && clip(dx, r.x + r.w - a[0]) && clip(-dy, a[1] - r.y) && clip(dy, r.y + r.h - a[1]) && t1 - t0 > 1e-6;
}
/** Do two segments properly cross? */
function segCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}
/** Is a point inside a polygon (any shape, even-odd)? */
function inside(p: Pt, poly: Pt[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi + 1e-12) + xi) c = !c;
  }
  return c;
}
/** How much of a box a filled shape covers (sampled; good enough to keep words off drawings). */
function covers(b: Box, poly: Pt[], bb: Box): number {
  if (area(b, bb) <= 0) return 0;
  let hit = 0;
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 3; j++) if (inside([b.x + ((i + 0.5) / 4) * b.w, b.y + ((j + 0.5) / 3) * b.h], poly)) hit++;
  return hit / 12;
}
function bboxOf(p: Pt[]): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of p) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

type Built = { key: string; id?: string; world: Pt[]; closed: boolean; smooth: boolean; part: DiaPart; order: number };

export function layoutDiagram(spec: DiaSpec, measure: TextMeasure = roughMeasure): DiaLayout {
  const errors: string[] = [];
  const parts = (Array.isArray(spec.parts) ? spec.parts : []).filter((p) => p && typeof p === "object").slice(0, 40);
  const forces = (Array.isArray(spec.forces) ? spec.forces : []).filter((p) => p && typeof p === "object").slice(0, 12);
  const flows = (Array.isArray(spec.flows) ? spec.flows : []).filter((p) => p && typeof p === "object").slice(0, 10);
  const focus = new Set((Array.isArray(spec.focus) ? spec.focus : typeof spec.focus === "string" && spec.focus !== "all" ? [spec.focus] : []).map(String));
  const dimmed = (id?: string) => focus.size > 0 && !(id && focus.has(id));

  // ---- shapes in world coordinates
  const built: Built[] = [];
  const centre = new Map<string, Pt>();
  parts.forEach((p, i) => {
    const shape = String(p.shape ?? (p.pts ? "poly" : p.r ? "circle" : p.chord ? "airfoil" : p.text && !p.size ? "text" : "rect")).toLowerCase();
    const c = pt(p.at);
    const key = p.id ? `p:${p.id}` : `p#${i}`;
    let world: Pt[] = [];
    let closed = true;
    let smooth = !!p.smooth;
    const rot = num(p.rot) ?? 0;
    if (shape === "rect" || shape === "box" || shape === "square") {
      const s = size2(p.size, p.r);
      if (c && s) world = roundRectPts(c, s[0], s[1], Math.min(s[0], s[1]) * 0.08).map((q) => rotate(q, c, rot));
    } else if (shape === "circle" || shape === "ellipse" || shape === "oval") {
      const s = shape === "circle" ? size2(p.r ? 2 * p.r : p.size) : size2(p.size, p.r);
      if (c && s) world = ellipsePts(c, s[0] / 2, s[1] / 2).map((q) => rotate(q, c, rot));
    } else if (shape === "poly" || shape === "polygon" || shape === "path" || shape === "blob") {
      world = pts(p.pts);
      if (world.length < 3) world = [];
    } else if (shape === "line" || shape === "polyline" || shape === "curve" || shape === "wire" || shape === "pipe") {
      world = pts(p.pts);
      closed = false;
      if (world.length < 2) world = [];
    } else if (shape === "airfoil" || shape === "wing") {
      const ch = num(p.chord) ?? num(p.size) ?? 4;
      if (c && ch > 0) world = airfoilPts(c, ch, Math.max(0.04, Math.min(0.3, num(p.thickness) ?? 0.12)), Math.max(0, Math.min(0.09, num(p.camber) ?? 0.03)), num(p.angle) ?? 0, !!p.flip);
      smooth = false;
    } else if (shape === "spring" || shape === "coil" || shape === "zigzag") {
      const q = pts(p.pts);
      if (q.length >= 2) world = springPts(q[0], q[1], num(p.coils) ?? 8);
      closed = false;
      smooth = false;
    } else if (shape === "text" || shape === "label") {
      if (c) centre.set(p.id ?? key, c);
      built.push({ key, id: p.id, world: c ? [c] : [], closed: false, smooth: false, part: { ...p, shape: "text" }, order: i });
      return;
    }
    if (!world.length) {
      errors.push(`part ${p.id ?? i}: needs ${shape === "line" ? "2+ pts" : shape === "poly" ? "3+ pts" : "at and size"}`);
      return;
    }
    const b = bboxOf(world);
    const mid: Pt = c ?? [b.x + b.w / 2, b.y + b.h / 2];
    if (p.id) centre.set(p.id, mid);
    built.push({ key, id: p.id, world, closed, smooth, part: { ...p, shape }, order: i });
  });

  const anchorOf = (v: unknown): Pt | null => (typeof v === "string" ? centre.get(v) ?? null : pt(v));

  // ---- world bounds (the drawing, force tips, flows), or the lesson's own view
  const all: Pt[] = built.flatMap((b) => b.world);
  for (const fl of flows) all.push(...pts(fl.pts));
  let wb = all.length ? bboxOf(all) : { x: -1, y: -1, w: 2, h: 2 };
  const fixed = Array.isArray(spec.view) && spec.view.length === 4 && spec.view.every((v) => num(v) !== null) ? (spec.view as unknown[]).map((v) => num(v) as number) : null;
  if (fixed && fixed[2] > fixed[0] && fixed[3] > fixed[1]) wb = { x: fixed[0], y: fixed[1], w: fixed[2] - fixed[0], h: fixed[3] - fixed[1] };
  const span = Math.max(wb.w, wb.h, 1e-6);
  const forceLen = (f: DiaForce) => {
    const l = num(f.len);
    return l !== null && l > 0 ? l : span * 0.22;
  };
  const forceEnds: { f: DiaForce; a: Pt; b: Pt; i: number }[] = [];
  forces.forEach((f, i) => {
    const a = anchorOf(f.at);
    const d = dirOf(f.dir);
    if (!a || !d) {
      errors.push(`force ${f.label ?? i}: needs at and dir`);
      return;
    }
    const l = forceLen(f);
    forceEnds.push({ f, a, b: [a[0] + d[0] * l, a[1] + d[1] * l], i });
  });
  if (!fixed) {
    const ext = [...all, ...forceEnds.flatMap((e) => [e.a, e.b])];
    if (ext.length) wb = bboxOf(ext);
  }
  if (wb.w < 1e-6) wb = { ...wb, x: wb.x - 1, w: 2 };
  if (wb.h < 1e-6) wb = { ...wb, y: wb.y - 1, h: 2 };
  // one scale for both axes: shapes keep their real proportions
  const k = Math.min(MAX_W / wb.w, MAX_H / wb.h, 400);
  const S = (q: Pt): Pt => [(q[0] - wb.x) * k, (wb.y + wb.h - q[1]) * k];

  // ---- screen geometry
  const shapes: DiaShape[] = [];
  const solids: { poly: Pt[]; bb: Box; id?: string }[] = [];
  const lines: Pt[][] = [];
  const textItems: { b: Built; at: Pt }[] = [];
  for (const b of built) {
    const p = b.part;
    if (p.shape === "text") {
      if (b.world.length) textItems.push({ b, at: S(b.world[0]) });
      continue;
    }
    const sp = b.world.map(S);
    const bb = bboxOf(sp);
    const outline = p.fill === false || p.fill === "none";
    const color = typeof p.color === "string" ? p.color : b.closed ? "gray" : "ink";
    shapes.push({
      key: b.key,
      d: b.smooth ? smoothPath(sp, b.closed) : linePath(sp, b.closed),
      closed: b.closed,
      color,
      fill: b.closed && !outline ? (typeof p.fill === "string" ? p.fill : color) : null,
      hatch: !!p.hatch,
      width: Math.max(1, Math.min(14, num(p.width) ?? (b.closed ? 2 : 2.6))),
      dashed: !!p.dashed,
      arrow: !b.closed && !!p.arrow,
      state: typeof p.state === "string" ? p.state : undefined,
      anim: typeof p.anim === "string" ? p.anim.toLowerCase() : undefined,
      cx: bb.x + bb.w / 2,
      cy: bb.y + bb.h / 2,
      dim: dimmed(p.id) || p.state === "dim",
      order: b.order,
    });
    if (b.closed && !outline) solids.push({ poly: sp, bb, id: p.id });
    else lines.push(sp);
  }
  const arrows: DiaArrow[] = forceEnds.map(({ f, a, b, i }) => {
    const A = S(a);
    const B = S(b);
    lines.push([A, B]);
    return { key: f.id ? `f:${f.id}` : `f#${i}`, x0: A[0], y0: A[1], x1: B[0], y1: B[1], color: typeof f.color === "string" ? f.color : "red", dim: dimmed(f.id), order: parts.length + i };
  });
  const streams: DiaStream[] = [];
  flows.forEach((fl, i) => {
    const q = pts(fl.pts).map(S);
    if (q.length < 2) {
      errors.push(`flow ${fl.label ?? i}: needs 2+ pts`);
      return;
    }
    lines.push(q);
    const n = q.length;
    const ang = Math.atan2(q[n - 1][1] - q[n - 2][1], q[n - 1][0] - q[n - 2][0]);
    streams.push({
      key: fl.id ? `w:${fl.id}` : `w#${i}`,
      d: fl.smooth === false ? linePath(q, false) : smoothPath(q, false),
      color: typeof fl.color === "string" ? fl.color : "blue",
      speed: Math.max(0.2, Math.min(4, num(fl.speed) ?? 1)),
      width: Math.max(2, Math.min(24, num(fl.width) ?? 9)),
      dim: dimmed(fl.id),
      order: parts.length + forces.length + i,
      end: [q[n - 1][0], q[n - 1][1], ang],
    });
  });

  // ---- labels: outside the drawing where they'd cover it, on short leader lines
  const drawn: Pt[] = [...solids.flatMap((s) => s.poly), ...lines.flat(), ...textItems.map((t) => t.at)];
  const draw = bboxOf(drawn.length ? drawn : [[0, 0], [1, 1]]);
  const mid: Pt = [draw.x + draw.w / 2, draw.y + draw.h / 2];
  type Req = { key: string; text: string; kind: DiaLabel["kind"]; color: string; anchor: Pt; cands: Pt[]; own?: string; ownLine?: number; dim: boolean; order: number; leader: boolean };
  const reqs: Req[] = [];
  const wOf = (t: string) => Math.ceil(measure(t)) + 2 * LABEL_PAD;
  const ring = (a: Pt, w: number, h: number, gap: number): Pt[] => {
    const out: Pt[] = [];
    for (const r of [gap, gap * 2.2, gap * 3.6])
      for (let k2 = 0; k2 < 12; k2++) {
        const t = (k2 / 12) * Math.PI * 2;
        out.push([a[0] + Math.cos(t) * (w / 2 + r), a[1] + Math.sin(t) * (h / 2 + r)]);
      }
    return out;
  };
  /** Callout spots for a part: beside it, then in columns above, below and to the sides of the whole drawing. */
  const callouts = (a: Pt, bb: Box, w: number): Pt[] => {
    const out: Pt[] = [
      [bb.x + bb.w + 14 + w / 2, bb.y + bb.h / 2],
      [bb.x - 14 - w / 2, bb.y + bb.h / 2],
      [bb.x + bb.w / 2, bb.y - 10 - LABEL_H / 2],
      [bb.x + bb.w / 2, bb.y + bb.h + 10 + LABEL_H / 2],
    ];
    // the side of the drawing this part is on comes first
    const above = a[1] <= mid[1];
    for (let row = 0; row < 4; row++) {
      const up: Pt = [a[0], draw.y - 16 - LABEL_H / 2 - row * (LABEL_H + 6)];
      const dn: Pt = [a[0], draw.y + draw.h + 16 + LABEL_H / 2 + row * (LABEL_H + 6)];
      out.push(...(above ? [up, dn] : [dn, up]));
      for (const dx of [-0.6, 0.6, -1.2, 1.2]) {
        out.push([a[0] + dx * w, (above ? up : dn)[1]]);
      }
    }
    const left = a[0] <= mid[0];
    for (let row = -2; row <= 2; row++) {
      const l: Pt = [draw.x - 18 - w / 2, a[1] + row * (LABEL_H + 6)];
      const r: Pt = [draw.x + draw.w + 18 + w / 2, a[1] + row * (LABEL_H + 6)];
      out.push(...(left ? [l, r] : [r, l]));
    }
    return out;
  };
  for (const b of built) {
    const p = b.part;
    if (p.shape === "text") continue;
    const label = typeof p.label === "string" ? p.label.trim() : "";
    if (!label) continue;
    const sp = b.world.map(S);
    const bb = bboxOf(sp);
    const at = pt(p.labelAt);
    const hollow = p.fill === false || p.fill === "none";
    // a filled shape is named at its middle; an outline you see into (a casing), on its edge
    const anchor: Pt = at
      ? S(at)
      : b.closed && !hollow
        ? [bb.x + bb.w / 2, bb.y + bb.h / 2]
        : b.closed
          ? sp.reduce((best, q) => (q[1] - Math.abs(q[0] - (bb.x + bb.w / 2)) * 0.3 < best[1] - Math.abs(best[0] - (bb.x + bb.w / 2)) * 0.3 ? q : best), sp[0])
          : sp[Math.floor((sp.length - 1) / 2)];
    const w = wOf(label);
    reqs.push({ key: `l:${b.key}`, text: label, kind: "part", color: typeof p.color === "string" ? p.color : "ink", anchor, cands: callouts(anchor, bb, w), own: p.id, dim: dimmed(p.id) || p.state === "dim", order: b.order, leader: true });
  }
  for (const t of textItems) {
    const text = String(t.b.part.text ?? t.b.part.label ?? "").trim();
    if (!text) continue;
    reqs.push({ key: `l:${t.b.key}`, text, kind: "text", color: typeof t.b.part.color === "string" ? t.b.part.color : "ink", anchor: t.at, cands: [t.at, ...ring(t.at, wOf(text), LABEL_H, 6)], dim: dimmed(t.b.id), order: t.b.order, leader: false });
  }
  arrows.forEach((a, i) => {
    const f = forceEnds[i].f;
    const label = typeof f.label === "string" ? f.label.trim() : "";
    if (!label) return;
    const w = wOf(label);
    const len = Math.hypot(a.x1 - a.x0, a.y1 - a.y0) || 1;
    const ux = (a.x1 - a.x0) / len;
    const uy = (a.y1 - a.y0) / len;
    // past the arrow's tip first, then beside its shaft
    const reach = Math.abs(ux) * (w / 2) + Math.abs(uy) * (LABEL_H / 2) + 8;
    const tip: Pt = [a.x1 + ux * reach, a.y1 + uy * reach];
    const side = (s: number, t: number): Pt => [a.x0 + ux * len * t - uy * s * (Math.abs(uy) * w / 2 + Math.abs(ux) * LABEL_H / 2 + 8), a.y0 + uy * len * t + ux * s * (Math.abs(uy) * w / 2 + Math.abs(ux) * LABEL_H / 2 + 8)];
    reqs.push({ key: `l:${a.key}`, text: label, kind: "force", color: a.color, anchor: [a.x1, a.y1], cands: [tip, side(1, 0.75), side(-1, 0.75), side(1, 0.45), side(-1, 0.45), ...ring(tip, w, LABEL_H, 8)], ownLine: lines.length - streams.length - arrows.length + i, dim: a.dim, order: a.order, leader: false });
  });
  streams.forEach((s, i) => {
    const fl = flows.filter((x) => pts(x.pts).length >= 2)[i];
    const label = typeof fl?.label === "string" ? fl.label.trim() : "";
    if (!label) return;
    const q = pts(fl.pts).map(S);
    const w = wOf(label);
    const cands: Pt[] = [];
    // along the stream, just off it
    for (const t of [0.5, 0.3, 0.7, 0.15, 0.85, 0]) {
      const j = Math.min(q.length - 2, Math.floor(t * (q.length - 1)));
      const u = t * (q.length - 1) - j;
      const p0 = q[j];
      const p1 = q[j + 1];
      const x = p0[0] + (p1[0] - p0[0]) * u;
      const y = p0[1] + (p1[1] - p0[1]) * u;
      const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
      const nx = -(p1[1] - p0[1]) / l;
      const ny = (p1[0] - p0[0]) / l;
      const off = Math.abs(nx) * (w / 2) + Math.abs(ny) * (LABEL_H / 2) + s.width / 2 + 5;
      cands.push([x + nx * off, y + ny * off], [x - nx * off, y - ny * off]);
    }
    reqs.push({ key: `l:${s.key}`, text: label, kind: "flow", color: s.color, anchor: q[0], cands, ownLine: lines.length - streams.length + i, dim: s.dim, order: s.order, leader: false });
  });

  // greedy placement: forces and flows sit by their arrows, part names go where they cover nothing
  const placed: Box[] = [];
  const labels: DiaLabel[] = [];
  const prio = (r: Req) => (r.kind === "force" ? 0 : r.kind === "flow" ? 1 : r.kind === "text" ? 2 : 3);
  for (const r of reqs.slice().sort((a, b) => prio(a) - prio(b) || a.order - b.order)) {
    const w = wOf(r.text);
    let best: { b: Box; cost: number } | null = null;
    r.cands.forEach((c, ci) => {
      if (best && best.cost === 0) return;
      const b: Box = { x: c[0] - w / 2, y: c[1] - LABEL_H / 2, w, h: LABEL_H };
      const pad: Box = { x: b.x - 3, y: b.y - 3, w: b.w + 6, h: b.h + 6 };
      let cost = ci * 0.6 + Math.hypot(c[0] - r.anchor[0], c[1] - r.anchor[1]) * (r.kind === "part" ? 0.08 : 0.2);
      for (const t of placed) if (area(pad, t) > 0) cost += 1000 + area(pad, t);
      for (const s of solids) {
        const cv = covers(pad, s.poly, s.bb);
        if (cv > 0) cost += (s.id && s.id === r.own ? 120 : 260) * cv + 40;
      }
      lines.forEach((ln, li) => {
        if (li === r.ownLine) return;
        for (let k2 = 0; k2 + 1 < ln.length; k2++)
          if (segHitsBox(ln[k2], ln[k2 + 1], pad)) {
            cost += 70;
            break;
          }
      });
      // a leader line shouldn't cut through a force arrow
      if (r.leader)
        for (const a of arrows) {
          const ex = Math.max(b.x, Math.min(b.x + b.w, r.anchor[0]));
          const ey = Math.max(b.y, Math.min(b.y + b.h, r.anchor[1]));
          if (segCross(r.anchor, [ex, ey], [a.x0, a.y0], [a.x1, a.y1])) cost += 90;
        }
      if (!best || cost < best.cost) best = { b, cost };
    });
    const b = (best as { b: Box; cost: number } | null)?.b ?? { x: r.anchor[0] - w / 2, y: r.anchor[1] - LABEL_H / 2, w, h: LABEL_H };
    placed.push(b);
    let leader: DiaLabel["leader"] = null;
    if (r.leader) {
      // from a dot on the part to the nearest edge of the label
      const ex = Math.max(b.x, Math.min(b.x + b.w, r.anchor[0]));
      const ey = Math.max(b.y, Math.min(b.y + b.h, r.anchor[1]));
      if (Math.hypot(ex - r.anchor[0], ey - r.anchor[1]) > 8) leader = [r.anchor[0], r.anchor[1], ex, ey];
    }
    labels.push({ key: r.key, text: r.text, box: b, kind: r.kind, color: r.color, leader, dim: r.dim, order: r.order });
  }

  // ---- final size: everything in view, nothing cut off at the edge
  const ext: Pt[] = [...solids.flatMap((s) => s.poly), ...lines.flat(), ...labels.flatMap((l) => [[l.box.x, l.box.y], [l.box.x + l.box.w, l.box.y + l.box.h]] as Pt[])];
  const fb = ext.length ? bboxOf(ext) : { x: 0, y: 0, w: 100, h: 60 };
  const M = 12;
  const ox = M - fb.x;
  const oy = M - fb.y;
  const shift = (d: string) => d.replace(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g, (_, x, y) => `${r1(Number(x) + ox)} ${r1(Number(y) + oy)}`);
  for (const s of shapes) {
    s.d = shift(s.d);
    s.cx += ox;
    s.cy += oy;
  }
  for (const a of arrows) {
    a.x0 += ox;
    a.x1 += ox;
    a.y0 += oy;
    a.y1 += oy;
  }
  for (const s of streams) {
    s.d = shift(s.d);
    s.end = [s.end[0] + ox, s.end[1] + oy, s.end[2]];
  }
  for (const l of labels) {
    l.box = { ...l.box, x: l.box.x + ox, y: l.box.y + oy };
    if (l.leader) l.leader = [l.leader[0] + ox, l.leader[1] + oy, l.leader[2] + ox, l.leader[3] + oy];
  }
  if (!shapes.length && !arrows.length && !streams.length && !labels.length && !errors.length) errors.push("nothing to draw");
  return { W: Math.ceil(fb.w + 2 * M), H: Math.ceil(fb.h + 2 * M), shapes, arrows, streams, labels, errors };
}

/** The same diagram sent again: parts, forces and flows with a known id change, new ones join, "remove" takes them away. */
export function mergeDiagram(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const gone = new Set((Array.isArray(b.remove) ? b.remove : []).map(String));
  const join = (k: string) => {
    const old = (Array.isArray(a[k]) ? (a[k] as Record<string, unknown>[]) : []).filter((x) => !(x && typeof x.id === "string" && gone.has(x.id)));
    const add = Array.isArray(b[k]) ? (b[k] as Record<string, unknown>[]) : [];
    const out = old.slice();
    const seen = new Set(old.map((x) => JSON.stringify(x)));
    for (const x of add) {
      if (!x || typeof x !== "object") continue;
      const at = typeof x.id === "string" ? out.findIndex((o) => o && o.id === x.id) : -1;
      if (at >= 0) out[at] = { ...out[at], ...x };
      else if (!seen.has(JSON.stringify(x))) out.push(x);
    }
    return out;
  };
  return { ...a, ...b, parts: join("parts"), forces: join("forces"), flows: join("flows"), remove: undefined };
}
