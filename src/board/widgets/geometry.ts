// Exact geometry constructions: points from real coordinates, then segments,
// rays, lines, circles, polygons, angle marks and labels, in the order the
// lesson gives them (like ruler and compass). Pure functions, no DOM.

import { compile, compileVars } from "../plot";

export type GeoShape = {
  seg?: string[];
  ray?: string[];
  line?: string[];
  vector?: string[];
  poly?: string[];
  circle?: string;
  r?: number;
  through?: string;
  angle?: string[];
  right?: boolean;
  text?: string;
  at?: string;
  axes?: boolean;
  fn?: string;
  label?: string;
  color?: string;
  dashed?: boolean;
  fill?: boolean | string;
};
export type GeoSpec = { text?: string; points?: Record<string, unknown>; shapes?: GeoShape[]; params?: Record<string, number>; sliders?: unknown[] };

export type GeoPart = {
  key: string;
  d?: string; // a path to draw
  fill?: boolean;
  dot?: [number, number];
  label?: { x: number; y: number; text: string; anchor: "start" | "middle" | "end" };
  color: string;
  dashed?: boolean;
  arrow?: boolean;
  cls?: string;
};
export type GeoLayout = { W: number; H: number; parts: GeoPart[]; errors: string[] };

const MAX_W = 380;
const MAX_H = 300;
const PAD = 28;

/** Points; coordinates may be formulas of the params ("C": ["4", "t"]). */
export function pointsOf(spec: GeoSpec): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  for (const [name, v] of Object.entries(spec.points ?? {}).slice(0, 30)) {
    if (!Array.isArray(v) || v.length < 2) continue;
    const xy = v.slice(0, 2).map((c) => {
      if (typeof c === "number") return c;
      try {
        return compileVars(String(c), [], spec.params ?? {})();
      } catch {
        return NaN;
      }
    });
    if (xy.every(Number.isFinite)) out.set(name, [xy[0], xy[1]]);
  }
  return out;
}

/** `moments`: every state it passes through while it plays; the view then holds them all and stands still. */
export function layoutGeometry(spec: GeoSpec, moments?: GeoSpec[]): GeoLayout {
  const pts = pointsOf(spec);
  const shapes = (Array.isArray(spec.shapes) ? spec.shapes : []).filter((s) => s && typeof s === "object").slice(0, 40);
  const errors: string[] = [];
  const get = (n: unknown) => (typeof n === "string" ? pts.get(n) : undefined);

  // world bounds: every point, circles' extents, axes include the origin
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of pts.values()) {
    xs.push(x);
    ys.push(y);
  }
  const radius = (s: GeoShape): number | null => {
    const c = get(s.circle);
    if (!c) return null;
    if (typeof s.r === "number" && s.r > 0) return s.r;
    const t = get(s.through);
    return t ? Math.hypot(t[0] - c[0], t[1] - c[1]) : null;
  };
  for (const m of moments ?? []) {
    const q = pointsOf(m);
    for (const [x, y] of q.values()) {
      xs.push(x);
      ys.push(y);
    }
    for (const s of shapes) {
      const c = typeof s.circle === "string" ? q.get(s.circle) : undefined;
      const t = typeof s.through === "string" ? q.get(s.through) : undefined;
      const r = typeof s.r === "number" ? s.r : c && t ? Math.hypot(t[0] - c[0], t[1] - c[1]) : 0;
      if (c && r > 0) {
        xs.push(c[0] - r, c[0] + r);
        ys.push(c[1] - r, c[1] + r);
      }
    }
  }
  for (const s of shapes) {
    const c = get(s.circle);
    const r = radius(s);
    if (c && r) {
      xs.push(c[0] - r, c[0] + r);
      ys.push(c[1] - r, c[1] + r);
    }
    if (s.axes) {
      xs.push(0);
      ys.push(0);
    }
  }
  if (!xs.length) {
    xs.push(-1, 1);
    ys.push(-1, 1);
  }
  let [wx0, wx1] = [Math.min(...xs), Math.max(...xs)];
  let [wy0, wy1] = [Math.min(...ys), Math.max(...ys)];
  if (wx1 - wx0 < 1e-9) [wx0, wx1] = [wx0 - 1, wx1 + 1];
  if (wy1 - wy0 < 1e-9) [wy0, wy1] = [wy0 - 1, wy1 + 1];
  const mx = (wx1 - wx0) * 0.08;
  const my = (wy1 - wy0) * 0.08;
  wx0 -= mx;
  wx1 += mx;
  wy0 -= my;
  wy1 += my;
  // one scale for both axes, so angles and circles stay true
  const k = Math.min((MAX_W - 2 * PAD) / (wx1 - wx0), (MAX_H - 2 * PAD) / (wy1 - wy0));
  const W = Math.round((wx1 - wx0) * k + 2 * PAD);
  const H = Math.round((wy1 - wy0) * k + 2 * PAD);
  const X = (x: number) => +(PAD + (x - wx0) * k).toFixed(1);
  const Y = (y: number) => +(H - PAD - (y - wy0) * k).toFixed(1);
  const P = (p: [number, number]): [number, number] => [X(p[0]), Y(p[1])];

  const parts: GeoPart[] = [];
  const colour = (s: GeoShape, dflt = "ink") => (typeof s.color === "string" ? s.color : dflt);
  const midLabel = (a: [number, number], b: [number, number], text: string): GeoPart["label"] => {
    const [x0, y0] = P(a);
    const [x1, y1] = P(b);
    const len = Math.hypot(x1 - x0, y1 - y0) || 1;
    // outward normal, away from the centroid of all points
    let nx = -(y1 - y0) / len;
    let ny = (x1 - x0) / len;
    const cx = [...pts.values()].reduce((s, p) => s + X(p[0]), 0) / Math.max(1, pts.size);
    const cy = [...pts.values()].reduce((s, p) => s + Y(p[1]), 0) / Math.max(1, pts.size);
    const mxp = (x0 + x1) / 2;
    const myp = (y0 + y1) / 2;
    if ((mxp - cx) * nx + (myp - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    if (moments) return { x: mxp + nx * (12 + text.length * 3.7), y: myp + ny * 14 + 4, text, anchor: "middle" };
    return { x: mxp + nx * 14, y: myp + ny * 14 + 4, text, anchor: Math.abs(nx) > 0.5 ? (nx > 0 ? "start" : "end") : "middle" };
  };
  /** Extend the line through a and b to the edges of the view. */
  const extend = (a: [number, number], b: [number, number], both: boolean): string => {
    const [x0, y0] = P(a);
    const [x1, y1] = P(b);
    const dx = x1 - x0;
    const dy = y1 - y0;
    const far = 2 * (W + H);
    const len = Math.hypot(dx, dy) || 1;
    const ex = x0 + (dx / len) * far;
    const ey = y0 + (dy / len) * far;
    const sx = both ? x0 - (dx / len) * far : x0;
    const sy = both ? y0 - (dy / len) * far : y0;
    return `M${sx.toFixed(1)} ${sy.toFixed(1)}L${ex.toFixed(1)} ${ey.toFixed(1)}`;
  };

  shapes.forEach((s, i) => {
    const key = `s${i}`;
    if (s.axes) {
      const ox = Math.min(Math.max(0, wx0), wx1);
      const oy = Math.min(Math.max(0, wy0), wy1);
      parts.push({ key: `${key}x`, d: `M${X(wx0)} ${Y(oy)}H${X(wx1)}`, color: "gray", arrow: true, cls: "geo-axis" });
      parts.push({ key: `${key}y`, d: `M${X(ox)} ${Y(wy0)}V${Y(wy1)}`, color: "gray", arrow: true, cls: "geo-axis" });
      const step = niceUnit(Math.max(wx1 - wx0, wy1 - wy0));
      for (let t = Math.ceil(wx0 / step) * step; t <= wx1; t += step)
        if (Math.abs(t) > 1e-9) parts.push({ key: `${key}tx${t}`, d: `M${X(t)} ${Y(oy) - 3}v6`, color: "gray", label: { x: X(t), y: Y(oy) + 15, text: fmt(t), anchor: "middle" }, cls: "geo-tick" });
      for (let t = Math.ceil(wy0 / step) * step; t <= wy1; t += step)
        if (Math.abs(t) > 1e-9) parts.push({ key: `${key}ty${t}`, d: `M${X(ox) - 3} ${Y(t)}h6`, color: "gray", label: { x: X(ox) - 7, y: Y(t) + 4, text: fmt(t), anchor: "end" }, cls: "geo-tick" });
      return;
    }
    if (typeof s.fn === "string") {
      try {
        const f = compile(s.fn, s && spec.params ? spec.params : {}, "x");
        let d = "";
        let pen = false;
        for (let j = 0; j <= 200; j++) {
          const x = wx0 + ((wx1 - wx0) * j) / 200;
          const y = f(x);
          if (!Number.isFinite(y) || y < wy0 - (wy1 - wy0) || y > wy1 + (wy1 - wy0)) {
            pen = false;
            continue;
          }
          d += `${pen ? "L" : "M"}${X(x)} ${Y(y)}`;
          pen = true;
        }
        if (d) parts.push({ key, d, color: colour(s, "blue"), dashed: s.dashed, label: s.label ? { x: W - PAD, y: PAD, text: s.label, anchor: "end" } : undefined });
      } catch (e) {
        errors.push(`fn: ${(e as Error).message}`);
      }
      return;
    }
    const pair = (arr: unknown): [[number, number], [number, number]] | null => {
      if (!Array.isArray(arr) || arr.length < 2) return null;
      const a = get(arr[0]);
      const b = get(arr[1]);
      return a && b ? [a, b] : null;
    };
    if (s.seg || s.vector) {
      const p = pair(s.seg ?? s.vector);
      if (!p) return void errors.push(`unknown point in ${JSON.stringify(s.seg ?? s.vector)}`);
      const [a, b] = p.map(P);
      parts.push({ key, d: `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, color: colour(s), dashed: s.dashed, arrow: !!s.vector, label: s.label ? midLabel(p[0], p[1], s.label) : undefined });
      return;
    }
    if (s.ray || s.line) {
      const p = pair(s.ray ?? s.line);
      if (!p) return void errors.push(`unknown point in ${JSON.stringify(s.ray ?? s.line)}`);
      parts.push({ key, d: extend(p[0], p[1], !!s.line), color: colour(s), dashed: s.dashed, label: s.label ? midLabel(p[0], p[1], s.label) : undefined });
      return;
    }
    if (s.poly) {
      const ps = (Array.isArray(s.poly) ? s.poly : []).map(get).filter((p): p is [number, number] => !!p);
      if (ps.length < 3) return void errors.push("poly needs 3 known points");
      parts.push({ key, d: `M${ps.map(P).map(([x, y]) => `${x} ${y}`).join("L")}Z`, color: colour(s, "blue"), fill: s.fill !== false, dashed: s.dashed });
      return;
    }
    if (s.circle) {
      const c = get(s.circle);
      const r = radius(s);
      if (!c || !r) return void errors.push(`circle needs a known centre and r or through`);
      const [cx, cy] = P(c);
      const rr = r * k;
      parts.push({ key, d: `M${(cx + rr).toFixed(1)} ${cy}A${rr.toFixed(1)} ${rr.toFixed(1)} 0 1 0 ${(cx - rr).toFixed(1)} ${cy}A${rr.toFixed(1)} ${rr.toFixed(1)} 0 1 0 ${(cx + rr).toFixed(1)} ${cy}`, color: colour(s, "violet"), dashed: s.dashed, fill: !!s.fill, label: s.label ? { x: cx + rr * 0.72 + 6, y: cy - rr * 0.72 - 4, text: s.label, anchor: "start" } : undefined });
      return;
    }
    if (s.angle) {
      const [pa, pv, pb] = (Array.isArray(s.angle) ? s.angle : []).map(get);
      if (!pa || !pv || !pb) return void errors.push(`unknown point in angle ${JSON.stringify(s.angle)}`);
      const [vx, vy] = P(pv);
      const [ax, ay] = P(pa);
      const [bx, by] = P(pb);
      const a1 = Math.atan2(ay - vy, ax - vx);
      const a2 = Math.atan2(by - vy, bx - vx);
      let sweep = a2 - a1;
      while (sweep <= -Math.PI) sweep += 2 * Math.PI;
      while (sweep > Math.PI) sweep -= 2 * Math.PI;
      const r = 22;
      const mid = a1 + sweep / 2;
      if (s.right) {
        const u = [Math.cos(a1) * 13, Math.sin(a1) * 13];
        const w = [Math.cos(a2) * 13, Math.sin(a2) * 13];
        parts.push({ key, d: `M${(vx + u[0]).toFixed(1)} ${(vy + u[1]).toFixed(1)}L${(vx + u[0] + w[0]).toFixed(1)} ${(vy + u[1] + w[1]).toFixed(1)}L${(vx + w[0]).toFixed(1)} ${(vy + w[1]).toFixed(1)}`, color: colour(s) });
      } else {
        const sx = vx + Math.cos(a1) * r;
        const sy = vy + Math.sin(a1) * r;
        const ex = vx + Math.cos(a2) * r;
        const ey = vy + Math.sin(a2) * r;
        parts.push({ key, d: `M${sx.toFixed(1)} ${sy.toFixed(1)}A${r} ${r} 0 0 ${sweep > 0 ? 1 : 0} ${ex.toFixed(1)} ${ey.toFixed(1)}`, color: colour(s, "orange") });
      }
      if (s.label) {
        const lr = r + 16;
        const lx = vx + Math.cos(mid) * lr;
        parts[parts.length - 1].label = { x: lx, y: vy + Math.sin(mid) * lr + 4, text: s.label, anchor: Math.cos(mid) > 0.3 ? "start" : Math.cos(mid) < -0.3 ? "end" : "middle" };
      }
      return;
    }
    if (typeof s.text === "string") {
      const at = get(s.at);
      if (!at) return void errors.push(`text needs a known "at" point`);
      const [x, y] = P(at);
      parts.push({ key, color: colour(s), label: { x: x + 8, y: y - 8, text: s.text, anchor: "start" } });
      return;
    }
    errors.push(`unknown shape ${JSON.stringify(s).slice(0, 40)}`);
  });

  // every point last, so dots and names sit on top of the lines
  for (const [name, p] of pts) {
    const [x, y] = P(p);
    const cx = X([...pts.values()].reduce((s, q) => s + q[0], 0) / pts.size);
    const cy = Y([...pts.values()].reduce((s, q) => s + q[1], 0) / pts.size);
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    // while it moves, a name circles its point smoothly instead of switching sides
    const lx = x + (dx / len) * (moments ? 9 + name.length * 3.7 : 13);
    const ly = y + (dy / len) * 13 + 4;
    parts.push({ key: `p:${name}`, dot: [x, y], color: "ink", label: { x: lx, y: ly, text: name, anchor: moments ? "middle" : dx > 4 ? "start" : dx < -4 ? "end" : "middle" }, cls: "geo-point" });
  }
  spreadLabels(parts, !!moments);
  return { W, H, parts, errors };
}

/** A label's box on screen, roughly (12.5–13 px bold text, baseline at y). */
function labelBox(l: NonNullable<GeoPart["label"]>, tick: boolean) {
  const w = l.text.length * (tick ? 5.6 : 7.4) + 2;
  const x0 = l.anchor === "start" ? l.x : l.anchor === "end" ? l.x - w : l.x - w / 2;
  return { x0, y0: l.y - (tick ? 9 : 11), x1: x0 + w, y1: l.y + (tick ? 2 : 3) };
}

/** Labels that would be drawn over one another (a short side's name between
 *  its two corner letters, a tick number under a point) are moved to the
 *  nearest free spot. Point names stay where they are; the others move. In a
 *  moving picture nothing hops aside: a name another one passes over is left
 *  out for that moment. */
function spreadLabels(parts: GeoPart[], moving = false) {
  type B = ReturnType<typeof labelBox>;
  const hits = (a: B, b: B) => a.x0 < b.x1 + 1 && b.x0 < a.x1 + 1 && a.y0 < b.y1 + 1 && b.y0 < a.y1 + 1;
  const placed: B[] = [];
  const withLabel = parts.filter((p) => p.label);
  const order = [...withLabel.filter((p) => p.cls === "geo-point"), ...withLabel.filter((p) => p.cls !== "geo-point")];
  for (const p of order) {
    const l = p.label!;
    const tick = p.cls === "geo-tick";
    let best = labelBox(l, tick);
    if (moving && placed.some((b) => hits(best, b))) {
      p.label = undefined;
      continue;
    }
    if (p.cls !== "geo-point" && placed.some((b) => hits(best, b))) {
      const tries: [number, number][] = [];
      for (const r of [1, 2, 3]) for (const [dx, dy] of [[0, 14], [0, -14], [16, 0], [-16, 0], [12, 12], [-12, 12], [12, -12], [-12, -12]]) tries.push([dx * r, dy * r]);
      for (const [dx, dy] of tries) {
        const c = labelBox({ ...l, x: l.x + dx, y: l.y + dy }, tick);
        if (!placed.some((b) => hits(c, b))) {
          l.x += dx;
          l.y += dy;
          best = c;
          break;
        }
      }
    }
    placed.push(best);
  }
}

function niceUnit(span: number): number {
  const raw = span / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}
const fmt = (v: number) => String(+v.toFixed(6));
