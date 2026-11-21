// Label placement: every pill finds a spot that covers no object, no other
// pill and no other link, trying the natural spots first (below a thing,
// above a server, on its own link) and only then the alternatives.

import type { P2 } from "./geom";

export type Rect = { x: number; y: number; w: number; h: number }; // top-left corner
export type LabelReq = {
  key: string;
  w: number;
  h: number;
  cands: P2[]; // centres to try, best first
  prio: number; // lower is placed first
  own?: number; // index of the link this label belongs to (its own line is fine to sit on)
  owner?: number; // index of the solid this label belongs to
};
export type Placed = Rect & { cost: number; idx: number };

const area = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Separating-axis test between a rectangle and a convex polygon. */
export function rectHitsPoly(r: Rect, poly: P2[]): boolean {
  if (poly.length < 3) return false;
  let px0 = Infinity, py0 = Infinity, px1 = -Infinity, py1 = -Infinity;
  for (const [x, y] of poly) {
    if (x < px0) px0 = x;
    if (y < py0) py0 = y;
    if (x > px1) px1 = x;
    if (y > py1) py1 = y;
  }
  if (r.x >= px1 || r.x + r.w <= px0 || r.y >= py1 || r.y + r.h <= py0) return false;
  const rc: P2[] = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const nx = -(b[1] - a[1]);
    const ny = b[0] - a[0];
    let pmin = Infinity, pmax = -Infinity, rmin = Infinity, rmax = -Infinity;
    for (const p of poly) {
      const d = p[0] * nx + p[1] * ny;
      if (d < pmin) pmin = d;
      if (d > pmax) pmax = d;
    }
    for (const p of rc) {
      const d = p[0] * nx + p[1] * ny;
      if (d < rmin) rmin = d;
      if (d > rmax) rmax = d;
    }
    if (rmax <= pmin + 1e-6 || pmax <= rmin + 1e-6) return false;
  }
  return true;
}

/** Does a segment cross the rectangle? */
export function segHitsRect(a: P2, b: P2, r: Rect): boolean {
  let t0 = 0, t1 = 1;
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

export type Scene2D = {
  solids: P2[][]; // object silhouettes (convex)
  fixed: Rect[]; // text already on the picture (names on blocks, zone titles)
  lines: P2[][]; // links, as screen polylines
};

/** Place labels greedily, in priority order; returns where each went and how clean it is. */
export function placeLabels(reqs: LabelReq[], sc: Scene2D): { placed: Map<string, Placed>; overlaps: number } {
  const placed = new Map<string, Placed>();
  const taken: Rect[] = [];
  const pad = 3;
  const sorted = reqs.slice().sort((a, b) => a.prio - b.prio);
  for (const q of sorted) {
    let best: Placed | null = null;
    const cands = q.cands.filter((c) => Number.isFinite(c[0]) && Number.isFinite(c[1]));
    if (!cands.length) cands.push([0, 0]);
    cands.forEach((c, i) => {
      if (best && best.cost === 0) return;
      const r: Rect = { x: c[0] - q.w / 2, y: c[1] - q.h / 2, w: q.w, h: q.h };
      const rp: Rect = { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad };
      let cost = 0;
      for (const t of taken) cost += area(rp, t) * 4 + (area(rp, t) > 0 ? 400 : 0);
      for (const f of sc.fixed) cost += area(rp, f) * 4 + (area(rp, f) > 0 ? 300 : 0);
      sc.solids.forEach((poly, si) => {
        if (si === q.owner) {
          // a label may touch its own object's outline, never cover the middle of it
          if (rectHitsPoly({ x: r.x + 4, y: r.y + 3, w: r.w - 8, h: r.h - 6 }, poly)) cost += 250;
        } else if (rectHitsPoly(rp, poly)) cost += 350;
      });
      sc.lines.forEach((ln, li) => {
        if (li === q.own) return;
        for (let k = 0; k + 1 < ln.length; k++)
          if (segHitsRect(ln[k], ln[k + 1], rp)) {
            cost += 60;
            break;
          }
      });
      cost += i * 0.5;
      if (!best || cost < best.cost) best = { ...r, cost, idx: i };
    });
    const b = best ?? { x: 0, y: 0, w: q.w, h: q.h, cost: 0, idx: 0 };
    placed.set(q.key, b);
    taken.push(b);
  }
  // count what still overlaps (for tests and for growing the layout)
  let overlaps = 0;
  const all = [...placed.values()];
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) if (area(all[i], all[j]) > 1) overlaps++;
    for (const f of sc.fixed) if (area(all[i], f) > 1) overlaps++;
  }
  for (const q of reqs) {
    const r = placed.get(q.key)!;
    const inner = { x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4 };
    sc.solids.forEach((poly, si) => {
      if (si === q.owner) {
        if (rectHitsPoly({ x: r.x + 4, y: r.y + 3, w: r.w - 8, h: r.h - 6 }, poly)) overlaps++;
      } else if (rectHitsPoly(inner, poly)) overlaps++;
    });
  }
  return { placed, overlaps };
}
