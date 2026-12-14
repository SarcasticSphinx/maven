// One picture of the scene from one angle: sorted drawing operations for
// every object, the words printed on blocks, label pills placed clear of
// everything, links and zones in screen space. Pure (no DOM), so tests can
// build thousands of these and check nothing overlaps.

import { bboxOf, hull, paintOrder, project, renderParts, type BBox, type Op, type P2, type PartOut, type V3, type View } from "./geom";
import { placeLabels, rectHitsPoly, type LabelReq, type Rect } from "./labels";
import { partsOf, hashStr, type Layout } from "./layout";
import { STATE_TINT, tones, type Tones } from "./palette";
import type { SModel, SNode } from "./spec";

export type Measure = (text: string, px: number, bold?: boolean) => number;

/**
 * Width of text in the scenes' code font (Recursive Mono) without a browser:
 * 0.6 em a character, 1 em for CJK and arrows, generous for emoji and symbol
 * glyphs (they come from wider fallback fonts), nothing for joiners and accents. Exact for
 * the small print and link chips; names are set in Fredoka, narrower, which
 * the board measures for real (render.ts). Tests use this for everything.
 */
export const monoMeasure: Measure = (t, px) => {
  let w = 0;
  for (const ch of t) {
    const c = ch.codePointAt(0) ?? 0;
    let em = 0.6;
    if ((c >= 0x300 && c <= 0x36f) || (c >= 0x200b && c <= 0x200f) || c === 0x2060 || (c >= 0xfe00 && c <= 0xfe0f) || (c >= 0x1f3fb && c <= 0x1f3ff) || (c >= 0xe0020 && c <= 0xe007f)) em = 0;
    else if (c >= 0x1f000 || (c >= 0x2600 && c <= 0x27bf) || (c >= 0x2b00 && c <= 0x2bff)) em = 1.38;
    // arrows aren't in the code font's files: a fallback font draws them, maybe wider
    else if (c >= 0x2190 && c <= 0x21ff) em = 1.0;
    else if (c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60))) em = 1.0;
    w += em * px;
  }
  return w;
};

export type Anim = { s: number; op: number; dx: number; dy: number; dim: boolean };
export const STILL: Anim = { s: 1, op: 1, dx: 0, dy: 0, dim: false };

export type FaceText = { x: number; y: number; lines: string[]; sub: string; icon: string; fs: number; subFs: number; iconPx: number; w: number; h: number; iconOnly: boolean };
export type NodeOut = {
  id: string;
  node: SNode;
  ops: Op[];
  hull: P2[];
  bb: BBox;
  depth: number;
  min: V3;
  max: V3;
  shadow: P2[] | null;
  tint: { pts: P2[]; color: string } | null;
  face: FaceText | null;
  op: number;
};
export type LinkOut = { key: string; from: string; to: string; pts: P2[]; world: V3[]; flow: string; dashed: boolean; color?: string; both: boolean; label: string; dim: boolean; vertical: boolean };
export type ZoneOut = { key: string; pts: P2[]; color?: string; text: { s: string; matrix: [number, number, number, number, number, number]; size: number; quad: P2[] } | null };
export type PillOut = { key: string; kind: "label" | "tag" | "meter" | "link"; text: string; full: string; icon: string; rect: Rect; node?: string; link?: string; flow?: string; meter?: number; state: string; dim: boolean; leader?: [P2, P2] };
export type Frame = { nodes: NodeOut[]; links: LinkOut[]; zones: ZoneOut[]; pills: PillOut[]; bounds: BBox; overlaps: number; nodeOverlaps: number };

export const PILL_H = 22;
/** Room for a link label's flow dot (8 px) and its gap. */
export const LINK_DOT = 13;
export const PILL_FS = 12;

export function resolverFor(n: SNode): (c: string | undefined) => Tones {
  const main = n.color ?? n.def.main ?? "blue";
  return (c) => {
    if (!c || c === "$main") return tones(main);
    if (c === "$alt") return tones(n.def.alt ?? main);
    if (c === "$accent") return tones(n.def.accent ?? "yellow");
    return tones(c);
  };
}

/** Wrap words into at most `max` lines of width `w`; shrink the font a little before giving up and truncating. */
export function wrapText(text: string, w: number, fs: number, measure: Measure, bold: boolean, max = 3): { lines: string[]; fs: number } {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], fs };
  for (let size = fs; size >= fs * 0.72; size -= fs * 0.07) {
    const lines: string[] = [];
    let cur = "";
    let ok = true;
    for (const word of words) {
      const next = cur ? `${cur} ${word}` : word;
      if (measure(next, size, bold) <= w) cur = next;
      else {
        if (cur) lines.push(cur);
        cur = word;
        if (measure(word, size, bold) > w) ok = false;
      }
    }
    if (cur) lines.push(cur);
    if (ok && lines.length <= max) return { lines, fs: size };
  }
  // still too long: hard-truncate at the smallest size
  const size = fs * 0.72;
  const lines: string[] = [];
  let cur = "";
  for (const ch of words.join(" ")) {
    if (measure(cur + ch, size, bold) > w) {
      lines.push(cur.trimEnd());
      cur = ch.trimStart();
      if (lines.length === max) break;
    } else cur += ch;
  }
  if (lines.length < max && cur) lines.push(cur);
  const out = lines.slice(0, max);
  const joined = out.join("");
  if (joined.replace(/\s/g, "").length < words.join("").length) {
    let last = out[out.length - 1] ?? "";
    while (last && measure(last + "…", size, bold) > w) last = last.slice(0, -1);
    out[out.length - 1] = last + "…";
  }
  return { lines: out, fs: size };
}

function polysHit(a: P2[], b: P2[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const test = (p: P2[], q: P2[]) => {
    for (let i = 0; i < p.length; i++) {
      const s = p[i];
      const e = p[(i + 1) % p.length];
      const nx = -(e[1] - s[1]);
      const ny = e[0] - s[0];
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (const v of p) {
        const d = v[0] * nx + v[1] * ny;
        a0 = Math.min(a0, d);
        a1 = Math.max(a1, d);
      }
      for (const v of q) {
        const d = v[0] * nx + v[1] * ny;
        b0 = Math.min(b0, d);
        b1 = Math.max(b1, d);
      }
      const len = Math.hypot(nx, ny) || 1;
      if (a1 - b0 < 0.5 * len || b1 - a0 < 0.5 * len) return false; // touching (half a pixel) is fine
    }
    return true;
  };
  return test(a, b) && test(b, a);
}

/** Does a segment cross (or sit inside) a convex polygon? */
function segHitsQuad(a: P2, b: P2, poly: P2[]): boolean {
  const inside = (p: P2) => {
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const s = poly[i];
      const e = poly[(i + 1) % poly.length];
      const c = (e[0] - s[0]) * (p[1] - s[1]) - (e[1] - s[1]) * (p[0] - s[0]);
      if (Math.abs(c) < 1e-9) continue;
      const sg = c > 0 ? 1 : -1;
      if (!sign) sign = sg;
      else if (sg !== sign) return false;
    }
    return true;
  };
  if (inside(a) || inside(b)) return true;
  const cross = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i < poly.length; i++) {
    const c = poly[i];
    const d = poly[(i + 1) % poly.length];
    const d1 = cross(a, b, c);
    const d2 = cross(a, b, d);
    const d3 = cross(c, d, a);
    const d4 = cross(c, d, b);
    if (d1 * d2 < 0 && d3 * d4 < 0) return true;
  }
  return false;
}

export type FrameOpts = { focus?: Set<string> | null; showLabels?: boolean };

export function buildFrame(m: SModel, lay: Layout, v: View, measure: Measure, anim: Map<string, Anim>, opt: FrameOpts = {}): Frame {
  const focus = opt.focus && opt.focus.size ? opt.focus : null;
  const stackedOn = new Set(m.nodes.filter((n) => n.on).map((n) => n.on!));
  const nodes: NodeOut[] = [];

  for (const n of m.nodes) {
    const cell = lay.cells.get(n.id);
    if (!cell) continue;
    const a = anim.get(n.id) ?? STILL;
    if (a.s <= 0.001 && a.op <= 0.001) continue;
    const dim = !!focus && !focus.has(n.id);
    const op = Math.max(0, Math.min(1, a.op * (n.ghost ? 0.38 : 1) * (dim ? 0.3 : 1)));
    const float = (n.def.float ?? 0) * n.scale;
    const xf = { x: cell.x + a.dx, y: cell.y + a.dy, z: cell.z + float * a.s, q: 0, k: n.scale * Math.max(0.001, a.s) };
    const res = resolverFor(n);
    const parts = partsOf(n.def, n.count, hashStr(n.id));
    const outs: (PartOut & { bb: BBox; i: number })[] = [];
    parts.forEach((p, i) => {
      // fading is applied to the whole object, not per face
      for (const o of renderParts(v, xf, p, res, 1)) {
        if (!o.ops.length && !o.hull.length) continue;
        outs.push({ ...o, bb: o.hull.length ? bboxOf(o.hull) : { x0: 0, y0: 0, x1: 0, y1: 0 }, i });
      }
    });
    // parts that lie on another part's surface are painted after it
    const forced: [number, number][] = [];
    outs.forEach((o, k) => {
      const on = parts[o.i]?.on;
      if (on === undefined) return;
      outs.forEach((b, kb) => {
        if (b.i === on && kb !== k) forced.push([kb, k]);
      });
    });
    const sorted = paintOrder(outs, v, forced);
    const ops = sorted.flatMap((o) => o.ops);
    const hl = hull(sorted.flatMap((o) => o.hull));
    const bb = hl.length ? bboxOf(hl) : { x0: 0, y0: 0, x1: 0, y1: 0 };
    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (const o of outs)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], o.min[k]);
        max[k] = Math.max(max[k], o.max[k]);
      }
    const cx = (min[0] + max[0]) / 2;
    const cy = (min[1] + max[1]) / 2;
    const cz = (min[2] + max[2]) / 2;
    const xr = cx * v.c - cy * v.s;
    const yr = cx * v.s + cy * v.c;

    // the soft shadow on the floor and the state glow
    const g = cell.geo;
    const k = n.scale * a.s;
    const foot = (pad: number, z: number): P2[] => {
      const x0 = cell.x + a.dx + g.minX * (k / n.scale) - pad;
      const x1 = cell.x + a.dx + g.maxX * (k / n.scale) + pad;
      const y0 = cell.y + a.dy + g.minY * (k / n.scale) - pad;
      const y1 = cell.y + a.dy + g.maxY * (k / n.scale) + pad;
      const r = Math.min(0.45, (x1 - x0) / 3, (y1 - y0) / 3);
      const pts: P2[] = [];
      const corners: [number, number, number][] = [[x1 - r, y1 - r, 0], [x0 + r, y1 - r, Math.PI / 2], [x0 + r, y0 + r, Math.PI], [x1 - r, y0 + r, 1.5 * Math.PI]];
      for (const [qx, qy, a0] of corners) for (let i = 0; i <= 5; i++) pts.push(project(v, qx + Math.cos(a0 + (i / 5) * (Math.PI / 2)) * r, qy + Math.sin(a0 + (i / 5) * (Math.PI / 2)) * r, z));
      return pts;
    };
    const onFloor = !n.on;
    const shadow = onFloor && a.s > 0.05 ? foot(float > 0 ? -0.1 : 0.04, 0) : null;
    const tintC = STATE_TINT[n.state];
    const tint = tintC && onFloor ? { pts: foot(0.32, 0.01), color: tintC } : null;

    // words on the block itself
    let face: FaceText | null = null;
    const W = bb.x1 - bb.x0;
    const iconName = n.icon || n.def.icon || n.word || n.obj || "box";
    if (n.def.face && W > 4 && a.s > 0.6) {
      const stacked = stackedOn.has(n.id);
      const fz = cell.z + float + g.h * (stacked ? 0.32 : n.def.faceZ ?? 0.5) * n.scale;
      const [fx, fy] = project(v, cell.x + a.dx + ((g.minX + g.maxX) / 2) * n.scale, cell.y + a.dy + ((g.minY + g.maxY) / 2) * n.scale, fz);
      if (n.def.face === "icon" || !n.label) {
        const iconPx = Math.max(10, Math.min(30, W * 0.2));
        face = { x: fx, y: fy, lines: [], sub: "", icon: iconName, fs: 0, subFs: 0, iconPx, w: iconPx, h: iconPx, iconOnly: true };
      } else {
        const fs0 = Math.max(8, Math.min(15, W * 0.112));
        const wrapped = wrapText(n.label, W * 0.72, fs0, measure, true, 3);
        const subFs = Math.max(7, wrapped.fs * 0.8);
        const sub = n.sub ? wrapText(n.sub, W * 0.74, subFs, measure, false, 1).lines[0] ?? "" : "";
        const iconPx = stacked || wrapped.lines.length >= 3 ? 0 : Math.max(10, Math.min(24, W * 0.165));
        const lh = wrapped.fs * 1.12;
        const h = (iconPx ? iconPx + 3 : 0) + wrapped.lines.length * lh + (sub ? subFs * 1.25 : 0);
        const w = Math.max(iconPx, ...wrapped.lines.map((l) => measure(l, wrapped.fs, true)), sub ? measure(sub, subFs) : 0);
        face = { x: fx, y: fy, lines: wrapped.lines, sub, icon: iconPx ? iconName : "", fs: wrapped.fs, subFs, iconPx, w, h, iconOnly: false };
      }
    }
    nodes.push({ id: n.id, node: n, ops, hull: hl, bb, depth: xr + yr + cz, min, max, shadow, tint, face, op });
  }

  // objects back to front
  const order = paintOrder(nodes, v);

  // links
  const links: LinkOut[] = [];
  m.links.forEach((l) => {
    const r = lay.routes.find((x) => x.key === l.key);
    if (!r) return;
    const A = anim.get(l.from) ?? STILL;
    const B = anim.get(l.to) ?? STILL;
    if (A.s < 0.95 || B.s < 0.95) return; // a link appears once both ends are there
    let world = r.pts;
    if (r.vertical) {
      const base = lay.cells.get(lay.cells.get(l.from)?.base ?? "")!;
      if (!base) return;
      const g = base.geo;
      // run up the corner nearest the viewer
      const corners: [number, number][] = [[g.maxX, g.maxY], [g.minX, g.maxY], [g.maxX, g.minY], [g.minX, g.minY]];
      let best = corners[0];
      let bd = -Infinity;
      for (const c of corners) {
        const d = c[0] * v.c - c[1] * v.s + (c[0] * v.s + c[1] * v.c);
        if (d > bd) {
          bd = d;
          best = c;
        }
      }
      const reach = Math.hypot(best[0], best[1]) || 1;
      const push = 1 + 0.38 / reach; // a little outside the corner, so it reads in front of the stack
      const ox = base.x + best[0] * push;
      const oy = base.y + best[1] * push;
      world = [[ox, oy, r.pts[0][2]], [ox, oy, r.pts[1][2]]];
    } else if (A.dx || A.dy || B.dx || B.dy) {
      // things are sliding into new places: bend the link along with them
      world = r.pts.map((p, i, arr) => {
        const t = arr.length > 1 ? i / (arr.length - 1) : 0;
        return [p[0] + A.dx * (1 - t) + B.dx * t, p[1] + A.dy * (1 - t) + B.dy * t, p[2]] as V3;
      });
    }
    const pts = world.map((p) => project(v, p[0], p[1], p[2]));
    const dim = !!focus && !(focus.has(l.from) || focus.has(l.to));
    links.push({ key: l.key, from: l.from, to: l.to, pts, world, flow: l.flow, dashed: l.dashed, color: l.color, both: l.both, label: l.label, dim, vertical: r.vertical });
  });

  // zones: dashed outlines on the floor, title written along a front edge where no link crosses it
  const zoneQuads: P2[][] = [];
  const zones: ZoneOut[] = lay.zones.map((z) => {
    const c: [number, number][] = [[z.x0, z.y0], [z.x1, z.y0], [z.x1, z.y1], [z.x0, z.y1]];
    const pts = c.map(([x, y]) => project(v, x, y, 0.005));
    let text: ZoneOut["text"] = null;
    if (z.label) {
      const edges = [
        { a: c[3], b: c[2], n: [0, 1] },
        { a: c[1], b: c[2], n: [1, 0] },
        { a: c[0], b: c[1], n: [0, -1] },
        { a: c[0], b: c[3], n: [-1, 0] },
      ];
      const text0 = z.label.toUpperCase();
      type Cand = { cost: number; t: NonNullable<ZoneOut["text"]>; quad: P2[] };
      let best: Cand | null = null;
      for (const e of edges) {
        const facing = e.n[0] * v.cam[0] + e.n[1] * v.cam[1];
        if (facing <= 0.05) continue; // only edges facing the viewer read well
        const xr = e.n[0] * v.c - e.n[1] * v.s;
        const yr = e.n[0] * v.s + e.n[1] * v.c;
        const lat = (xr - yr) / Math.SQRT2;
        let [pa, pb] = [e.a, e.b];
        if (project(v, pb[0], pb[1], 0)[0] < project(v, pa[0], pa[1], 0)[0]) [pa, pb] = [pb, pa];
        const len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
        const u = [(pb[0] - pa[0]) / len, (pb[1] - pa[1]) / len];
        const nn = e.n;
        let size = 0.22;
        const tw = (sz: number, str: string) => monoMeasure(str, sz) * 1.25; // letter-spaced
        while (size > 0.18 && tw(size, text0) > len - 0.5) size -= 0.01;
        let str = text0;
        while (str.length > 3 && tw(size, str) > len - 0.4) str = str.slice(0, -2);
        if (str !== text0) str = str.slice(0, -1) + "…";
        const tl = tw(size, str);
        const cut = (text0.length - str.length) * 3 + (0.22 - size) * 60;
        const inset = 0.13;
        const U0 = project(v, u[0], u[1], 0);
        const O0 = project(v, 0, 0, 0);
        const N0 = project(v, nn[0], nn[1], 0);
        const U: P2 = [U0[0] - O0[0], U0[1] - O0[1]];
        const N: P2 = [N0[0] - O0[0], N0[1] - O0[1]];
        const det = U[0] * N[1] - U[1] * N[0];
        const V: P2 = det > 0 ? N : [-N[0], -N[1]];
        const inward: P2 = [-N[0], -N[1]];
        const starts = [0.25, Math.max(0.25, (len - tl) / 2), Math.max(0.25, len - tl - 0.25)];
        // inside the zone along the edge first; just outside it as the alternative
        for (const out of [false, true])
          starts.forEach((s0, si) => {
            const off = out ? -(inset + size * 0.95) : inset;
            const o = project(v, pa[0] + u[0] * s0 - nn[0] * off, pa[1] + u[1] * s0 - nn[1] * off, 0.005);
            const hgt = size * 0.8;
            const quad: P2[] = [o, [o[0] + U[0] * tl, o[1] + U[1] * tl], [o[0] + U[0] * tl + inward[0] * hgt, o[1] + U[1] * tl + inward[1] * hgt], [o[0] + inward[0] * hgt, o[1] + inward[1] * hgt]];
            let cost = (lat < 0 ? 0 : 2) + si * 0.4 + (out ? 1.5 : 0) + cut;
            for (const l of links)
              for (let k = 0; k + 1 < l.pts.length; k++)
                if (segHitsQuad(l.pts[k], l.pts[k + 1], quad)) {
                  cost += 4; // the title sits on a knockout, so a crossing line costs little
                  break;
                }
            for (const o2 of nodes) if (polysHit(quad, o2.hull)) cost += 30;
            if (!best || cost < best.cost) best = { cost, t: { s: str, matrix: [U[0], U[1], V[0], V[1], o[0], o[1]], size, quad }, quad };
          });
      }
      if (best) {
        text = (best as Cand).t;
        zoneQuads.push((best as Cand).quad);
      }
    }
    return { key: z.key, pts, color: z.color, text };
  });

  // label pills
  const pills: PillOut[] = [];
  const reqs: LabelReq[] = [];
  // When every natural spot is taken, a label looks further out, in rings, and
  // gets a thin leader line back to what it names.
  const ringFrom = new Map<string, { i: number; anchor: P2; box: BBox | null }>();
  const addRings = (key: string, cands: P2[], w: number, h: number, box: BBox | null, anchor: P2) => {
    ringFrom.set(key, { i: cands.length, anchor, box });
    const cx = box ? (box.x0 + box.x1) / 2 : anchor[0];
    const cy = box ? (box.y0 + box.y1) / 2 : anchor[1];
    const hw = box ? (box.x1 - box.x0) / 2 : 0;
    const hh = box ? (box.y1 - box.y0) / 2 : 0;
    for (const r of [18, 40, 68, 104, 150, 210])
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2 + (r % 2) * 0.2;
        cands.push([cx + Math.cos(a) * (hw + w / 2 + r), cy + Math.sin(a) * (hh + h / 2 + r * 0.7)]);
      }
  };
  // text + padding (2 x 9) + border (2 x 1.8) + a little slack, plus the icon and its gap.
  // Object names are set in semibold, so they are measured that way.
  const pillW = (text: string, icon: boolean, bold = false) => Math.ceil(measure(text, PILL_FS, bold) + 26 + (icon ? 18 : 0));
  /** Long words are clipped to a pill a scene can fit (the whole text shows on hover). */
  const MAX_PILL_TEXT = 190;
  const fit = (text: string, bold = false) => {
    if (measure(text, PILL_FS, bold) <= MAX_PILL_TEXT) return text;
    const chars = [...text];
    while (chars.length > 4 && measure(chars.join("") + "…", PILL_FS, bold) > MAX_PILL_TEXT) chars.pop();
    return chars.join("").trimEnd() + "…";
  };
  const byNode = new Map(order.map((o, i) => [o.id, i]));
  const showLabels = opt.showLabels !== false;
  if (showLabels) {
    for (const o of order) {
      const n = o.node;
      if (o.op < 0.05) continue;
      const bb = o.bb;
      const cx = (bb.x0 + bb.x1) / 2;
      const owner = byNode.get(o.id);
      let top = bb.y0;
      /** Spots for something that belongs on top of the object: above it, then beside its top, higher, beside, below. */
      const topSpots = (w: number, y: number): P2[] => {
        const h = PILL_H;
        const up = y - h - 6;
        const midY = (bb.y0 + bb.y1) / 2;
        return [
          [cx, y], [cx + w * 0.35, y], [cx - w * 0.35, y],
          [bb.x1 + w / 2 - 4, bb.y0 + h / 2 + 4], [bb.x0 - w / 2 + 4, bb.y0 + h / 2 + 4],
          [cx, up], [cx + w * 0.5, up], [cx - w * 0.5, up],
          [bb.x1 + w / 2 + 6, midY], [bb.x0 - w / 2 - 6, midY],
          [bb.x1 + w / 2 + 6, bb.y0 - 4], [bb.x0 - w / 2 - 6, bb.y0 - 4],
          [cx, bb.y1 + 10 + h / 2], [cx, up - h - 6],
        ];
      };
      if (n.meter !== undefined) {
        const w = Math.ceil(16 + 13 + 6 + 42 + 6 + measure("100%", PILL_FS) + 8);
        const y = top - 7 - PILL_H / 2;
        const mc = topSpots(w, y);
        addRings(`m:${n.id}`, mc, w, PILL_H, bb, [cx, bb.y0]);
        reqs.push({ key: `m:${n.id}`, w, h: PILL_H, cands: mc, prio: 1, owner });
        pills.push({ key: `m:${n.id}`, kind: "meter", text: `${n.meter}%`, full: `load ${n.meter}%`, icon: "cpu", rect: { x: 0, y: 0, w, h: PILL_H }, node: n.id, meter: n.meter, state: n.state, dim: o.op < 0.5 });
        top = y - PILL_H / 2;
      }
      if (n.tag) {
        const tagText = fit(n.tag);
        const w = pillW(tagText, false);
        const y = top - 6 - PILL_H / 2;
        const tc = topSpots(w, y);
        addRings(`t:${n.id}`, tc, w, PILL_H, bb, [cx, bb.y0]);
        reqs.push({ key: `t:${n.id}`, w, h: PILL_H, cands: tc, prio: 2, owner });
        pills.push({ key: `t:${n.id}`, kind: "tag", text: tagText, full: n.tag, icon: "", rect: { x: 0, y: 0, w, h: PILL_H }, node: n.id, state: n.state, dim: o.op < 0.5 });
      }
      const wantPill = n.label && (!n.def.face || n.def.face === "icon");
      if (wantPill) {
        const icon = n.icon || n.def.pill || n.def.icon || "";
        const labelText = fit(n.label, true);
        const w = pillW(labelText, !!icon, true);
        const h = PILL_H;
        const mx = 9;
        const bw = bb.x1 - bb.x0;
        const bh = bb.y1 - bb.y0;
        const below = bb.y1 + mx + h / 2;
        const right = bb.x1 + mx + w / 2;
        const left = bb.x0 - mx - w / 2;
        const midY = bb.y0 + bh * 0.62;
        const inStack = !!n.on || stackedOn.has(n.id);
        const cands: P2[] = [
          ...(inStack ? ([[right, (bb.y0 + bb.y1) / 2], [left, (bb.y0 + bb.y1) / 2]] as P2[]) : []),
          [cx, below],
          [right, midY],
          [left, midY],
          [right - w * 0.25, bb.y1 - h * 0.2],
          [left + w * 0.25, bb.y1 - h * 0.2],
          [cx, top - mx - h / 2],
          [cx, below + h + 6],
          [right + 14, midY],
          [left - 14, midY],
          [cx + bw * 0.4, below + 4],
          [cx - bw * 0.4, below + 4],
        ];
        addRings(`l:${n.id}`, cands, w, h, bb, [cx, (bb.y0 + bb.y1) / 2]);
        reqs.push({ key: `l:${n.id}`, w, h, cands, prio: 4, owner });
        pills.push({ key: `l:${n.id}`, kind: "label", text: labelText, full: n.label, icon, rect: { x: 0, y: 0, w, h }, node: n.id, state: n.state, dim: o.op < 0.5 });
      }
    }
    links.forEach((l, li) => {
      if (!l.label) return;
      const linkText = fit(l.label);
      // what travels on the link: a flat chip led by a dot like its packets
      const w = pillW(linkText, false) + (l.flow ? LINK_DOT : 0);
      const pts = l.pts;
      // points along the line, middle first
      const segs: number[] = [];
      let total = 0;
      for (let i = 0; i + 1 < pts.length; i++) {
        const d = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
        segs.push(d);
        total += d;
      }
      const at = (t: number): P2 => {
        let d = t * total;
        for (let i = 0; i < segs.length; i++) {
          if (d <= segs[i] || i === segs.length - 1) {
            const k = segs[i] ? Math.min(1, d / segs[i]) : 0;
            return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * k, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * k];
          }
          d -= segs[i];
        }
        return pts[0];
      };
      const cands: P2[] = [];
      const ts = [0.5, 0.4, 0.6, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86];
      for (const t of ts)
        for (const off of [0, -(PILL_H / 2 + 7), PILL_H / 2 + 7, -(PILL_H + 12), PILL_H + 12]) {
          const p = at(t);
          cands.push([p[0], p[1] + off]);
        }
      // beside the line (steep links), then a little further out
      for (const t of ts) {
        const p = at(t);
        cands.push([p[0] + w / 2 + 10, p[1]], [p[0] - w / 2 - 10, p[1]]);
      }
      for (const t of [0.5, 0.35, 0.65])
        for (const off of [-(2 * PILL_H + 18), 2 * PILL_H + 18]) {
          const p = at(t);
          cands.push([p[0], p[1] + off], [p[0] + w / 2 + 10, p[1] + off / 2], [p[0] - w / 2 - 10, p[1] + off / 2]);
        }
      addRings(`k:${l.key}`, cands, w, PILL_H, null, at(0.5));
      reqs.push({ key: `k:${l.key}`, w, h: PILL_H, cands, prio: 3, own: li });
      pills.push({ key: `k:${l.key}`, kind: "link", text: linkText, full: l.label, icon: "", rect: { x: 0, y: 0, w, h: PILL_H }, link: l.key, flow: l.flow || "", state: l.flow === "fail" ? "bad" : "", dim: l.dim });
    });
  }

  const fixed: Rect[] = [];
  for (const o of order) if (o.face && !o.face.iconOnly) fixed.push({ x: o.face.x - o.face.w / 2 - 1, y: o.face.y - o.face.h / 2 - 1, w: o.face.w + 2, h: o.face.h + 2 });
  for (const q of zoneQuads) {
    const b = bboxOf(q);
    fixed.push({ x: b.x0, y: b.y0, w: b.x1 - b.x0, h: b.y1 - b.y0 });
  }
  const { placed, overlaps } = placeLabels(reqs, { solids: order.map((o) => o.hull), fixed, lines: links.map((l) => l.pts) });
  for (const p of pills) {
    const r = placed.get(p.key);
    if (!r) continue;
    p.rect = { x: r.x, y: r.y, w: r.w, h: r.h };
    const ring = ringFrom.get(p.key);
    if (ring && r.idx >= ring.i) {
      // from the nearest edge of what it names to the nearest edge of the label
      let [ax, ay] = ring.anchor;
      const pcx = r.x + r.w / 2;
      const pcy = r.y + r.h / 2;
      if (ring.box) {
        ax = Math.max(ring.box.x0 + 4, Math.min(ring.box.x1 - 4, pcx));
        ay = Math.max(ring.box.y0 + 4, Math.min(ring.box.y1 - 4, pcy));
      }
      const lx = Math.max(r.x, Math.min(r.x + r.w, ax));
      const ly = Math.max(r.y, Math.min(r.y + r.h, ay));
      if (Math.hypot(lx - ax, ly - ay) > 6) p.leader = [[ax, ay], [lx, ly]];
    }
  }

  // objects that cover each other (stacks excepted)
  let nodeOverlaps = 0;
  for (let i = 0; i < order.length; i++)
    for (let j = i + 1; j < order.length; j++) {
      const a = order[i];
      const b = order[j];
      const ca = lay.cells.get(a.id);
      const cb = lay.cells.get(b.id);
      if (!ca || !cb || ca.base === cb.base) continue;
      if (a.op < 0.05 || b.op < 0.05) continue;
      if (polysHit(a.hull, b.hull)) nodeOverlaps++;
    }

  // everything that must be in view
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const o of order) {
    grow(o.bb.x0, o.bb.y0);
    grow(o.bb.x1, o.bb.y1);
    if (o.tint) for (const p of o.tint.pts) grow(p[0], p[1]);
  }
  for (const p of pills) {
    grow(p.rect.x, p.rect.y);
    grow(p.rect.x + p.rect.w, p.rect.y + p.rect.h);
  }
  for (const z of zones) for (const p of z.pts) grow(p[0], p[1]);
  for (const l of links) for (const p of l.pts) grow(p[0], p[1]);
  if (!Number.isFinite(x0)) [x0, y0, x1, y1] = [-60, -60, 60, 60];
  return { nodes: order, links, zones, pills, bounds: { x0, y0, x1, y1 }, overlaps, nodeOverlaps };
}

/** True if a screen point is inside a node's silhouette (for clicks). */
export function hitTest(f: Frame, x: number, y: number): NodeOut | null {
  for (let i = f.nodes.length - 1; i >= 0; i--) {
    const n = f.nodes[i];
    if (n.op < 0.2) continue;
    if (x < n.bb.x0 || x > n.bb.x1 || y < n.bb.y0 || y > n.bb.y1) continue;
    if (rectHitsPoly({ x: x - 0.5, y: y - 0.5, w: 1, h: 1 }, n.hull)) return n;
  }
  return null;
}
