// Isometric geometry: projection, convex primitives and their draw operations.
//
// World axes: x east, y south, z up; 1 unit = one floor tile. The camera is a
// true isometric one that can turn around the vertical axis (yaw), so a scene
// can be seen from four corners. Everything here is pure maths: it turns parts
// into flat draw operations (polygons, gradients, outlines) that render.ts
// writes as SVG. No DOM, so it runs in tests too.

import { INK, mix, shadeHex, tones, toneFor, type Tones } from "./palette";

export type V3 = [number, number, number];
export type P2 = [number, number];

export const C30 = Math.cos(Math.PI / 6);
const ISO_R = Math.sqrt(1.5); // a sphere of radius r draws as a circle of r * ISO_R

export type View = { yaw: number; c: number; s: number; S: number; cam: V3 };

export function makeView(yawDeg: number, S = 40): View {
  const a = (yawDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const k = 1 / Math.sqrt(3);
  return { yaw: yawDeg, c, s, S, cam: [(c + s) * k, (c - s) * k, k] };
}

export function project(v: View, x: number, y: number, z: number): P2 {
  const xr = x * v.c - y * v.s;
  const yr = x * v.s + y * v.c;
  return [(xr - yr) * C30 * v.S, ((xr + yr) * 0.5 - z) * v.S];
}
export const projectV = (v: View, p: V3): P2 => project(v, p[0], p[1], p[2]);
/** Larger is closer to the viewer. */
export const depthOf = (v: View, x: number, y: number, z: number) => x * v.c - y * v.s + (x * v.s + y * v.c) + z;
/** How much a world direction points screen-right (-1 … 1). */
export function lateral(v: View, nx: number, ny: number): number {
  const xr = nx * v.c - ny * v.s;
  const yr = nx * v.s + ny * v.c;
  return (xr - yr) / Math.SQRT2;
}
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// ---------------------------------------------------------------- draw ops

export type Op =
  | { t: "poly"; pts: P2[]; fill: string; seam?: boolean; op?: number }
  | { t: "hgrad"; pts: P2[]; stops: { x: number; c: string }[]; op?: number }
  | { t: "vgrad"; pts: P2[]; c0: string; c1: string; y0: number; y1: number; op?: number }
  | { t: "rgrad"; pts?: P2[]; cx: number; cy: number; r: number; c0: string; c1: string; hx: number; hy: number; op?: number }
  | { t: "line"; pts: P2[]; stroke: string; sw: number; dash?: string; closed?: boolean; op?: number; cap?: "round" | "butt" }
  | { t: "outline"; pts: P2[]; sw: number; op?: number; dash?: string }
  | { t: "circle"; cx: number; cy: number; r: number; fill: string; stroke?: string; sw?: number; op?: number }
  | { t: "path"; d: string; fill: string; stroke?: string; sw?: number; op?: number };

// ---------------------------------------------------------------- 2D helpers

/** Convex hull (Andrew's monotone chain). */
export function hull(points: P2[]): P2[] {
  const p = points.filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1])).slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o: P2, a: P2, b: P2) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-9) lower.pop();
    lower.push(q);
  }
  const upper: P2[] = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-9) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

export type BBox = { x0: number; y0: number; x1: number; y1: number };
export function bboxOf(pts: P2[]): BBox {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1 };
}

/** A rounded rectangle's outline in the plane, centred at 0. */
export function roundRect(w: number, d: number, r: number, k = 8): [number, number][] {
  const hw = Math.max(0.001, w / 2);
  const hd = Math.max(0.001, d / 2);
  const rr = Math.max(0, Math.min(r, hw - 0.0005, hd - 0.0005));
  if (rr < 0.004) return [[hw, hd], [-hw, hd], [-hw, -hd], [hw, -hd]];
  const out: [number, number][] = [];
  const corners: [number, number, number][] = [
    [hw - rr, hd - rr, 0],
    [-hw + rr, hd - rr, Math.PI / 2],
    [-hw + rr, -hd + rr, Math.PI],
    [hw - rr, -hd + rr, (3 * Math.PI) / 2],
  ];
  for (const [cx, cy, a0] of corners)
    for (let i = 0; i <= k; i++) {
      const a = a0 + (i / k) * (Math.PI / 2);
      out.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
    }
  return out;
}

export function circle(r: number, n = 40): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return out;
}

export function ngon(r: number, n: number, rot = 0): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    out.push([Math.cos(a) * r, Math.sin(a) * r]);
  }
  return out;
}

// ---------------------------------------------------------------- transforms

/** Where a part sits: an object's position, quarter-turns and scale. */
export type Xf = { x: number; y: number; z: number; q: number; k: number };
export const IDENT: Xf = { x: 0, y: 0, z: 0, q: 0, k: 1 };

function rotQ(x: number, y: number, q: number): [number, number] {
  switch (((q % 4) + 4) % 4) {
    case 1:
      return [-y, x];
    case 2:
      return [-x, -y];
    case 3:
      return [y, -x];
    default:
      return [x, y];
  }
}
export function toWorld(xf: Xf, x: number, y: number, z: number): V3 {
  const [rx, ry] = rotQ(x, y, xf.q);
  return [xf.x + rx * xf.k, xf.y + ry * xf.k, xf.z + z * xf.k];
}
export const dirWorld = (xf: Xf, x: number, y: number): [number, number] => rotQ(x, y, xf.q);

// ---------------------------------------------------------------- parts

/** A face decal: windows, doors, screens, stripes. u/v run 0..1 across the face. */
export type Decal = {
  face: "x+" | "x-" | "y+" | "y-" | "top" | "sides" | "front";
  rect?: [number, number, number, number]; // u, v, width, height
  pts?: [number, number][]; // a polygon in face coordinates instead of a rectangle
  grid?: [number, number]; // repeat the rect as cols x rows inside its area
  gap?: number; // grid gap (0..1 of a cell)
  circ?: boolean; // an ellipse instead of a rectangle
  c?: string;
  ol?: number; // outline width (0 = none)
  round?: number; // corner radius as a fraction of the shorter side
};

export type PartSpec = {
  k: "box" | "cyl" | "sphere" | "dome" | "pyr" | "roof" | "hex" | "tile" | "pawn" | "rod" | "sprite" | "wedge" | "ring" | "poly";
  at?: V3; // local position: centre of the part's base
  s?: V3; // box / pyr / roof / hex / tile / wedge size [w, d, h]
  r?: number; // radius (cyl, sphere, dome, hex, ring)
  rt?: number; // top radius for a cylinder (cone: 0)
  h?: number; // height (cyl, hex)
  round?: number; // box: corner radius of the vertical edges
  bevel?: number; // soft top edge
  c?: string; // colour: palette name, hex, or "$main" / "$alt" / "$accent"
  top?: string; // top face colour
  edges?: boolean; // crisp inner edges
  decals?: Decal[];
  axis?: "x" | "y"; // roof ridge / wedge slope direction
  op?: number; // opacity 0..1
  noOutline?: boolean;
  shape?: string; // sprite name
  pts?: V3[]; // rod polyline
  w?: number; // rod / ring line width in px at 100%
  dash?: boolean;
  q?: number; // quarter turns of this part
  on?: number; // paint after part #on (it lies on that part's surface)
  tilt?: number; // ring: degrees of tilt about the screen-across floor axis (a planet's ring, an orbit)
  spin?: number; // ring: degrees the tilt axis is turned about the vertical
  verts?: V3[]; // poly: corner points (local)
  faces?: number[][]; // poly: faces as lists of corner indexes (any winding)
};

export type Resolve = (c: string | undefined) => Tones;
export type PartOut = { ops: Op[]; min: V3; max: V3; hull: P2[]; depth: number };

const OUTLINE = 2.3; // ink width at 100%

function aabb(pts: V3[]): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const p of pts)
    for (let i = 0; i < 3; i++) {
      if (p[i] < min[i]) min[i] = p[i];
      if (p[i] > max[i]) max[i] = p[i];
    }
  return { min, max };
}

/**
 * A prism with a convex footprint: boxes, rounded blocks, cylinders, cones,
 * hexagons. Walls are one band with a gradient that follows the light around
 * curved corners; an optional bevel softens the top edge.
 */
function prism(
  v: View,
  xf: Xf,
  foot: (inset: number) => [number, number][],
  base: V3,
  h: number,
  t: Tones,
  o: { bevel?: number; taper?: number; topT?: Tones; edges?: boolean; decals?: Decal[]; resolve?: Resolve; size?: [number, number]; op?: number; noOutline?: boolean; q?: number },
): PartOut {
  const ops: Op[] = [];
  const taper = o.taper ?? 1;
  const tapered = Math.abs(taper - 1) > 1e-3;
  const b = tapered ? 0 : Math.max(0, Math.min(o.bevel ?? 0, h * 0.45));
  const z0 = base[2];
  const z1 = z0 + h - b;
  const zt = z0 + h;
  const F0 = foot(0);
  const n = F0.length;
  // Part-local positions: turn the footprint by the part's own quarter turns, then place it at `base`.
  const place = (p: [number, number], z: number, k = 1): V3 => {
    const [px, py] = rotQ(p[0] * k, p[1] * k, o.q ?? 0);
    return toWorld(xf, base[0] + px, base[1] + py, z);
  };
  const W0 = F0.map((p) => place(p, z0));
  const W1 = F0.map((p) => place(p, tapered ? zt : z1, tapered ? taper : 1));
  const top = !tapered && b > 0 ? foot(b).map((p) => place(p, zt)) : W1;
  const S0 = W0.map((p) => projectV(v, p));
  const S1 = W1.map((p) => projectV(v, p));
  const ST = top === W1 ? S1 : top.map((p) => projectV(v, p));
  const topT = o.topT ?? t;

  // centroid for outward normals
  let cx = 0, cy = 0;
  for (const p of W0) {
    cx += p[0];
    cy += p[1];
  }
  cx /= n;
  cy /= n;

  // per-segment wall normals, visibility and tone
  const seg: { vis: boolean; tone: string; nx: number; ny: number }[] = [];
  for (let i = 0; i < n; i++) {
    const a = W0[i];
    const bq = W0[(i + 1) % n];
    let nx = bq[1] - a[1];
    let ny = -(bq[0] - a[0]);
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    if (((a[0] + bq[0]) / 2 - cx) * nx + ((a[1] + bq[1]) / 2 - cy) * ny < 0) {
      nx = -nx;
      ny = -ny;
    }
    let nz = 0;
    if (tapered) {
      // tilt of a cone wall: rises by h while moving in by (1 - taper) * radius
      const mid = [(a[0] + bq[0]) / 2 - cx, (a[1] + bq[1]) / 2 - cy];
      const rad = Math.hypot(mid[0], mid[1]) * (1 - taper);
      const hh = h * xf.k;
      const l = Math.hypot(rad, hh) || 1;
      nz = rad / l;
      nx *= hh / l;
      ny *= hh / l;
    }
    const vis = dot3([nx, ny, nz], v.cam) > 1e-6;
    seg.push({ vis, tone: toneFor(t, nz, lateral(v, nx, ny)), nx, ny });
  }

  // 1. the footprint at the bevel line (shows as the soft back rim)
  if (b > 0) ops.push({ t: "poly", pts: S1, fill: shadeHex(topT.top, -0.05), op: o.op });

  // 2. walls
  if (!tapered) {
    let start = -1;
    for (let i = 0; i < n; i++) if (seg[i].vis && !seg[(i - 1 + n) % n].vis) start = i;
    if (start < 0 && seg.every((s) => s.vis)) start = 0;
    if (start >= 0) {
      const chain: number[] = [];
      for (let k = 0; k < n && seg[(start + k) % n].vis; k++) chain.push((start + k) % n);
      const verts = chain.map((i) => i).concat([(chain[chain.length - 1] + 1) % n]);
      const pts: P2[] = verts.map((i) => S1[i]).concat(verts.slice().reverse().map((i) => S0[i]));
      const stops: { x: number; c: string }[] = [];
      chain.forEach((i, k) => {
        const xa = S0[i][0];
        const xb = S0[(i + 1) % n][0];
        const prev = k > 0 ? seg[chain[k - 1]] : null;
        const smoothJoin = prev && prev.nx * seg[i].nx + prev.ny * seg[i].ny > 0.9;
        if (smoothJoin && stops.length) {
          const last = stops[stops.length - 1];
          last.c = mix(last.c, seg[i].tone, 0.5);
        } else stops.push({ x: xa, c: seg[i].tone });
        stops.push({ x: xb, c: seg[i].tone });
      });
      ops.push({ t: "hgrad", pts, stops, op: o.op });
    }
  } else {
    for (let i = 0; i < n; i++) {
      if (!seg[i].vis) continue;
      const j = (i + 1) % n;
      ops.push({ t: "poly", pts: [S0[i], S0[j], S1[j], S1[i]], fill: seg[i].tone, seam: true, op: o.op });
    }
  }

  // 3. bevel ring (front part)
  if (b > 0) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const nn: V3 = [seg[i].nx * Math.SQRT1_2, seg[i].ny * Math.SQRT1_2, Math.SQRT1_2];
      if (dot3(nn, v.cam) <= 1e-6) continue;
      ops.push({ t: "poly", pts: [S1[i], S1[j], ST[j], ST[i]], fill: toneFor(topT, 0.62, lateral(v, seg[i].nx, seg[i].ny)), seam: true, op: o.op });
    }
  }

  // 4. top face
  if (!tapered || taper > 0.02) {
    const bb = bboxOf(ST);
    ops.push({ t: "vgrad", pts: ST, c0: shadeHex(topT.top, 0.32), c1: topT.top, y0: bb.y0, y1: bb.y1, op: o.op });
  }

  // 5. decals
  if (o.decals?.length && o.size) decals(v, xf, base, o.size, z0, z1, zt, o.decals, o.resolve ?? ((c) => tones(c)), ops, o.q ?? 0, o.op);

  // 6. crisp edges: the front of the top face and sharp vertical corners
  if (o.edges) {
    const thin = 1.1;
    for (let i = 0; i < n; i++) {
      if (!seg[i].vis) continue;
      const j = (i + 1) % n;
      ops.push({ t: "line", pts: [S1[i], S1[j]], stroke: INK, sw: thin, op: 0.55 * (o.op ?? 1) });
      const nxt = seg[j];
      if (nxt.vis && seg[i].nx * nxt.nx + seg[i].ny * nxt.ny < 0.8) ops.push({ t: "line", pts: [S0[j], S1[j]], stroke: INK, sw: thin, op: 0.55 * (o.op ?? 1) });
    }
  }

  const all = S0.concat(S1, ST === S1 ? [] : ST);
  const hl = hull(all);
  if (!o.noOutline) ops.push({ t: "outline", pts: hl, sw: OUTLINE * Math.min(1.3, Math.max(0.55, xf.k)), op: o.op });
  const box = aabb(W0.concat(W1, top));
  const c: V3 = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
  return { ops, ...box, hull: hl, depth: depthOf(v, c[0], c[1], c[2]) };
}

/** Decals on a box's faces. The face frame follows the part's turn. */
function decals(v: View, xf: Xf, base: V3, size: [number, number], z0: number, z1: number, zt: number, list: Decal[], resolve: Resolve, ops: Op[], partQ: number, op?: number) {
  const [w, d] = size;
  const hw = w / 2;
  const hd = d / 2;
  type Face = { n: [number, number]; o: V3; u: V3; vv: V3; lu: number; lv: number; up: number };
  const sideFace = (name: string): Face | null => {
    // local frame (before turns); u runs left→right when facing the face
    switch (name) {
      case "x+":
        return { n: [1, 0], o: [hw, hd, z1], u: [0, -1, 0], vv: [0, 0, -1], lu: d, lv: z1 - z0, up: 0 };
      case "x-":
        return { n: [-1, 0], o: [-hw, -hd, z1], u: [0, 1, 0], vv: [0, 0, -1], lu: d, lv: z1 - z0, up: 0 };
      case "y+":
        return { n: [0, 1], o: [-hw, hd, z1], u: [1, 0, 0], vv: [0, 0, -1], lu: w, lv: z1 - z0, up: 0 };
      case "y-":
        return { n: [0, -1], o: [hw, -hd, z1], u: [-1, 0, 0], vv: [0, 0, -1], lu: w, lv: z1 - z0, up: 0 };
      case "top":
        return { n: [0, 0], o: [-hw, -hd, zt], u: [1, 0, 0], vv: [0, 1, 0], lu: w, lv: d, up: 1 };
    }
    return null;
  };
  const place = (lx: number, ly: number, z: number): V3 => {
    const [px, py] = rotQ(lx, ly, partQ);
    return toWorld(xf, base[0] + px, base[1] + py, z);
  };
  const worldN = (n: [number, number]): [number, number] => {
    const [a, b2] = rotQ(n[0], n[1], partQ);
    return dirWorld(xf, a, b2);
  };
  for (const dc of list) {
    const faces = dc.face === "sides" ? ["x+", "x-", "y+", "y-"] : dc.face === "front" ? ["x+", "y+"] : [dc.face];
    for (const fname of faces) {
      const f = sideFace(fname);
      if (!f) continue;
      const nw = worldN(f.n);
      const vis = f.up ? true : nw[0] * v.cam[0] + nw[1] * v.cam[1] > 1e-6;
      if (!vis) continue;
      const tt = resolve(dc.c ?? "glass");
      const fill = f.up ? tt.top : toneFor(tt, 0, lateral(v, nw[0], nw[1]));
      const P0 = (u: number, vq: number): P2 => {
        const lx = f.o[0] + f.u[0] * u * f.lu + f.vv[0] * vq * f.lv;
        const ly = f.o[1] + f.u[1] * u * f.lu + f.vv[1] * vq * f.lv;
        const lz = f.o[2] + f.u[2] * u * f.lu + f.vv[2] * vq * f.lv;
        return projectV(v, place(lx, ly, lz));
      };
      if (dc.pts && dc.pts.length >= 2) {
        const pts = dc.pts.map(([u, vq]) => P0(Math.max(0, Math.min(1, u)), Math.max(0, Math.min(1, vq))));
        if (pts.length >= 3) ops.push({ t: "poly", pts, fill, op });
        if (dc.ol) ops.push({ t: "line", pts, stroke: INK, sw: dc.ol, closed: pts.length >= 3, op: 0.8 * (op ?? 1) });
        continue;
      }
      const [u0, v0, uw, vh] = dc.rect ?? [0.1, 0.1, 0.8, 0.8];
      const [cols, rows] = dc.grid ?? [1, 1];
      const gap = dc.gap ?? 0.25;
      const cw = uw / cols;
      const ch = vh / rows;
      for (let ci = 0; ci < cols; ci++)
        for (let ri = 0; ri < rows; ri++) {
          // cells are clipped to the face, so offset rows (bricks) end in half bricks
          const ua = Math.max(0, u0 + ci * cw + (cols > 1 ? cw * gap * 0.5 : 0));
          const va = Math.max(0, v0 + ri * ch + (rows > 1 ? ch * gap * 0.5 : 0));
          const ub = Math.min(1, u0 + ci * cw + (cols > 1 ? cw * gap * 0.5 : 0) + (cols > 1 ? cw * (1 - gap) : cw));
          const vb = Math.min(1, v0 + ri * ch + (rows > 1 ? ch * gap * 0.5 : 0) + (rows > 1 ? ch * (1 - gap) : ch));
          if (ub - ua < 0.005 || vb - va < 0.005) continue;
          const P = P0;
          let pts: P2[];
          if (dc.circ) {
            pts = [];
            const cu = (ua + ub) / 2;
            const cv = (va + vb) / 2;
            for (let i = 0; i < 28; i++) {
              const a = (i / 28) * Math.PI * 2;
              pts.push(P(cu + (Math.cos(a) * (ub - ua)) / 2, cv + (Math.sin(a) * (vb - va)) / 2));
            }
          } else if (dc.round) {
            const rr = dc.round * Math.min((ub - ua) * f.lu, (vb - va) * f.lv);
            const ru = rr / f.lu;
            const rv = rr / f.lv;
            pts = [];
            const corners: [number, number, number][] = [
              [ub - ru, va + rv, -Math.PI / 2],
              [ub - ru, vb - rv, 0],
              [ua + ru, vb - rv, Math.PI / 2],
              [ua + ru, va + rv, Math.PI],
            ];
            for (const [cu, cv, a0] of corners)
              for (let i = 0; i <= 4; i++) {
                const a = a0 + (i / 4) * (Math.PI / 2);
                pts.push(P(cu + Math.cos(a) * ru, cv + Math.sin(a) * rv));
              }
          } else pts = [P(ua, va), P(ub, va), P(ub, vb), P(ua, vb)];
          ops.push({ t: "poly", pts, fill, op });
          if (dc.ol) ops.push({ t: "line", pts, stroke: INK, sw: dc.ol, closed: true, op: 0.8 * (op ?? 1) });
        }
    }
  }
}

/** A convex polyhedron from vertices and faces (pyramids, roofs, wedges). */
function polyhedron(v: View, verts: V3[], faces: number[][], t: Tones, o: { op?: number; noOutline?: boolean; k?: number; edges?: boolean }): PartOut {
  const ops: Op[] = [];
  const S = verts.map((p) => projectV(v, p));
  const c: V3 = [0, 0, 0];
  for (const p of verts) for (let i = 0; i < 3; i++) c[i] += p[i] / verts.length;
  const lines: Op[] = [];
  for (const f of faces) {
    if (f.length < 3) continue;
    const a = verts[f[0]];
    const b = verts[f[1]];
    const d = verts[f[2]];
    const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const w: V3 = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let nrm: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
    const len = Math.hypot(...nrm) || 1;
    nrm = [nrm[0] / len, nrm[1] / len, nrm[2] / len];
    const fc: V3 = [0, 0, 0];
    for (const i of f) for (let k = 0; k < 3; k++) fc[k] += verts[i][k] / f.length;
    if (dot3(nrm, [fc[0] - c[0], fc[1] - c[1], fc[2] - c[2]]) < 0) nrm = [-nrm[0], -nrm[1], -nrm[2]];
    if (dot3(nrm, v.cam) <= 1e-6) continue;
    const hz = Math.hypot(nrm[0], nrm[1]) || 1;
    ops.push({ t: "poly", pts: f.map((i) => S[i]), fill: toneFor(t, nrm[2], lateral(v, nrm[0] / hz, nrm[1] / hz) * Math.min(1, hz * 1.4)), seam: true, op: o.op });
    if (o.edges) lines.push({ t: "line", pts: f.map((i) => S[i]), stroke: INK, sw: 1.1, closed: true, op: 0.5 * (o.op ?? 1) });
  }
  ops.push(...lines);
  const hl = hull(S);
  if (!o.noOutline) ops.push({ t: "outline", pts: hl, sw: OUTLINE * Math.min(1.3, Math.max(0.55, o.k ?? 1)), op: o.op });
  const box = aabb(verts);
  return { ops, ...box, hull: hl, depth: depthOf(v, c[0], c[1], c[2]) };
}

// ---------------------------------------------------------------- sprites

/** Flat shapes that always face the viewer, in a 1 x 1 box standing on (0.5, 1). */
export const SPRITES: Record<string, string> = {
  flame: "M0.5 0C0.62 0.22 0.92 0.4 0.92 0.68C0.92 0.88 0.73 1 0.5 1C0.27 1 0.08 0.88 0.08 0.68C0.08 0.5 0.22 0.38 0.3 0.24C0.34 0.38 0.42 0.44 0.47 0.44C0.44 0.3 0.44 0.14 0.5 0Z",
  puff: "M0.18 1C0.06 1 0 0.92 0 0.82C0 0.7 0.1 0.63 0.2 0.64C0.2 0.48 0.33 0.38 0.47 0.4C0.54 0.27 0.7 0.24 0.8 0.33C0.92 0.42 0.92 0.56 0.88 0.64C0.96 0.66 1 0.74 1 0.82C1 0.93 0.93 1 0.82 1Z",
  star: "M0.5 0.05L0.63 0.37L0.97 0.39L0.71 0.6L0.79 0.94L0.5 0.76L0.21 0.94L0.29 0.6L0.03 0.39L0.37 0.37Z",
  bolt: "M0.58 0L0.18 0.56H0.47L0.38 1L0.82 0.4H0.52Z",
  heart: "M0.5 1C0.5 1 0 0.68 0 0.34C0 0.15 0.14 0.04 0.29 0.04C0.39 0.04 0.47 0.1 0.5 0.18C0.53 0.1 0.61 0.04 0.71 0.04C0.86 0.04 1 0.15 1 0.34C1 0.68 0.5 1 0.5 1Z",
  drop: "M0.5 0C0.5 0 0.86 0.45 0.86 0.68C0.86 0.88 0.7 1 0.5 1C0.3 1 0.14 0.88 0.14 0.68C0.14 0.45 0.5 0 0.5 0Z",
  leaf: "M0.5 1C0.14 0.8 0.08 0.4 0.5 0C0.92 0.4 0.86 0.8 0.5 1Z",
  check: "M0.08 0.55L0.36 0.82L0.92 0.2L0.82 0.1L0.36 0.6L0.18 0.44Z",
  cross: "M0.18 0.08L0.5 0.4L0.82 0.08L0.92 0.18L0.6 0.5L0.92 0.82L0.82 0.92L0.5 0.6L0.18 0.92L0.08 0.82L0.4 0.5L0.08 0.18Z",
  bang: "M0.4 0H0.6L0.57 0.66H0.43ZM0.5 0.76A0.12 0.12 0 1 1 0.5 1A0.12 0.12 0 1 1 0.5 0.76Z",
  note: "M0.36 0.1L0.9 0V0.72A0.16 0.14 0 1 1 0.8 0.6V0.2L0.46 0.26V0.8A0.16 0.14 0 1 1 0.36 0.68Z",
  wave: "M0 0.6C0.12 0.4 0.25 0.4 0.37 0.6C0.5 0.8 0.62 0.8 0.75 0.6C0.85 0.44 0.94 0.42 1 0.46V0.66C0.94 0.62 0.87 0.66 0.8 0.76C0.66 0.98 0.47 0.98 0.33 0.76C0.24 0.62 0.13 0.62 0 0.8Z",
  sparkle: "M0.5 0C0.55 0.32 0.68 0.45 1 0.5C0.68 0.55 0.55 0.68 0.5 1C0.45 0.68 0.32 0.55 0 0.5C0.32 0.45 0.45 0.32 0.5 0Z",
  pin: "M0.5 1C0.5 1 0.12 0.58 0.12 0.36C0.12 0.15 0.29 0 0.5 0C0.71 0 0.88 0.15 0.88 0.36C0.88 0.58 0.5 1 0.5 1ZM0.5 0.22A0.14 0.14 0 1 0 0.5 0.5A0.14 0.14 0 1 0 0.5 0.22Z",
  moon: "M0.62 0.02C0.36 0.08 0.18 0.3 0.18 0.56C0.18 0.82 0.4 1 0.64 1C0.8 1 0.92 0.94 1 0.84C0.92 0.86 0.86 0.86 0.78 0.84C0.56 0.78 0.42 0.58 0.44 0.36C0.46 0.2 0.52 0.1 0.62 0.02Z",
};

/** A tiny person: round head, rounded body, standing on its point. */
export function pawnPath(cx: number, cy: number, k: number): { body: string; head: [number, number, number] } {
  const bw = 0.34 * k;
  const bh = 0.44 * k;
  const r = bw * 0.48;
  const x0 = cx - bw / 2;
  const y1 = cy;
  const y0 = cy - bh;
  const body = `M${f(x0)} ${f(y1)}V${f(y0 + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x0 + bw)} ${f(y0 + r)}V${f(y1)}Q${f(x0 + bw)} ${f(y1 + 0.05 * k)} ${f(cx)} ${f(y1 + 0.05 * k)}Q${f(x0)} ${f(y1 + 0.05 * k)} ${f(x0)} ${f(y1)}Z`;
  return { body, head: [cx, y0 - 0.14 * k, 0.15 * k] };
}

export const f = (n: number) => (Math.round(n * 10) / 10).toString();

// ---------------------------------------------------------------- one part

export function renderPart(v: View, xf: Xf, p: PartSpec, resolve: Resolve, mainOp = 1): PartOut {
  const at: V3 = p.at ?? [0, 0, 0];
  const t = resolve(p.c);
  const op = Math.max(0.05, Math.min(1, (p.op ?? 1) * mainOp));
  const opv = op < 0.999 ? op : undefined;
  const topT = p.top ? resolve(p.top) : undefined;
  switch (p.k) {
    case "box": {
      const [w, d, h] = p.s ?? [1, 1, 1];
      return prism(v, xf, (ins) => roundRect(w - 2 * ins, d - 2 * ins, Math.max(0, (p.round ?? 0) - ins * 0.6)), at, h, t, {
        bevel: p.bevel,
        topT,
        edges: p.edges,
        decals: p.decals,
        resolve,
        size: [w, d],
        op: opv,
        noOutline: p.noOutline,
        q: p.q,
      });
    }
    case "hex": {
      const r = p.r ?? 0.6;
      return prism(v, xf, (ins) => ngon(r - ins, 6, Math.PI / 6), at, p.h ?? 0.6, t, { bevel: p.bevel, topT, edges: p.edges ?? true, op: opv, noOutline: p.noOutline, q: p.q });
    }
    case "cyl": {
      const r = p.r ?? 0.5;
      const rt = p.rt ?? r;
      const h = p.h ?? 1;
      if (rt <= 0.001) {
        // a cone: base ring and an apex
        const ring = circle(r, 40);
        const verts: V3[] = ring.map(([x, y]) => toWorld(xf, at[0] + x, at[1] + y, at[2]));
        verts.push(toWorld(xf, at[0], at[1], at[2] + h));
        const apex = verts.length - 1;
        const faces = ring.map((_, i) => [i, (i + 1) % ring.length, apex]);
        return polyhedron(v, verts, faces, t, { op: opv, noOutline: p.noOutline, k: xf.k });
      }
      return prism(v, xf, (ins) => circle(r - ins, 40), at, h, t, { bevel: p.bevel, taper: rt / r, topT, op: opv, noOutline: p.noOutline });
    }
    case "sphere":
    case "dome": {
      const r = p.r ?? 0.5;
      const dome = p.k === "dome";
      const cz = dome ? at[2] : at[2] + r;
      const C = toWorld(xf, at[0], at[1], cz);
      const [sx, sy] = projectV(v, C);
      const R = r * xf.k * v.S * ISO_R;
      const ops: Op[] = [];
      let pts: P2[] | undefined;
      if (dome) {
        const ring = circle(r, 44).map(([x, y]) => projectV(v, toWorld(xf, at[0] + x, at[1] + y, at[2])));
        const arc: P2[] = [];
        for (let i = 0; i <= 24; i++) {
          const a = Math.PI + (i / 24) * Math.PI;
          arc.push([sx + Math.cos(a) * R, sy + Math.sin(a) * R]);
        }
        pts = hull(ring.concat(arc));
      }
      ops.push({ t: "rgrad", pts, cx: sx, cy: sy, r: R, c0: shadeHex(t.top, 0.35), c1: t.right, hx: sx - R * 0.38, hy: sy - R * 0.42, op: opv });
      if (!p.noOutline) {
        if (pts) ops.push({ t: "outline", pts, sw: OUTLINE * Math.min(1.3, Math.max(0.55, xf.k)), op: opv });
        else ops.push({ t: "circle", cx: sx, cy: sy, r: R, fill: "none", stroke: INK, sw: OUTLINE * Math.min(1.3, Math.max(0.55, xf.k)), op: opv });
      }
      const hl: P2[] = pts ?? circle(R, 24).map(([x, y]) => [sx + x, sy + y] as P2);
      const rk = r * xf.k;
      return { ops, min: [C[0] - rk, C[1] - rk, dome ? C[2] : C[2] - rk], max: [C[0] + rk, C[1] + rk, C[2] + rk], hull: hl, depth: depthOf(v, C[0], C[1], C[2]) };
    }
    case "pyr": {
      const [w, d, h] = p.s ?? [1, 1, 1];
      const P = (x: number, y: number, z: number) => {
        const [rx, ry] = rotQ(x, y, p.q ?? 0);
        return toWorld(xf, at[0] + rx, at[1] + ry, at[2] + z);
      };
      const verts: V3[] = [P(-w / 2, -d / 2, 0), P(w / 2, -d / 2, 0), P(w / 2, d / 2, 0), P(-w / 2, d / 2, 0), P(0, 0, h)];
      return polyhedron(v, verts, [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]], t, { op: opv, noOutline: p.noOutline, k: xf.k, edges: p.edges });
    }
    case "roof":
    case "wedge": {
      const [w, d, h] = p.s ?? [1, 1, 0.6];
      const P = (x: number, y: number, z: number) => {
        const [rx, ry] = rotQ(x, y, p.q ?? 0);
        return toWorld(xf, at[0] + rx, at[1] + ry, at[2] + z);
      };
      if (p.k === "roof") {
        // ridge along x (default) or y
        const alongX = (p.axis ?? "x") === "x";
        const verts: V3[] = [P(-w / 2, -d / 2, 0), P(w / 2, -d / 2, 0), P(w / 2, d / 2, 0), P(-w / 2, d / 2, 0)];
        if (alongX) verts.push(P(-w / 2, 0, h), P(w / 2, 0, h));
        else verts.push(P(0, -d / 2, h), P(0, d / 2, h));
        const faces = alongX
          ? [[0, 1, 5, 4], [3, 2, 5, 4], [0, 3, 4], [1, 2, 5]]
          : [[0, 3, 5, 4], [1, 2, 5, 4], [0, 1, 4], [3, 2, 5]];
        return polyhedron(v, verts, faces, t, { op: opv, noOutline: p.noOutline, k: xf.k, edges: p.edges ?? true });
      }
      // wedge: high at -axis side, low at +axis side
      const alongX = (p.axis ?? "x") === "x";
      const verts: V3[] = [P(-w / 2, -d / 2, 0), P(w / 2, -d / 2, 0), P(w / 2, d / 2, 0), P(-w / 2, d / 2, 0)];
      if (alongX) verts.push(P(-w / 2, -d / 2, h), P(-w / 2, d / 2, h));
      else verts.push(P(-w / 2, -d / 2, h), P(w / 2, -d / 2, h));
      const faces = alongX ? [[0, 3, 5, 4], [1, 2, 5, 4], [0, 1, 4], [3, 2, 5]] : [[0, 1, 5, 4], [3, 2, 5, 4], [0, 3, 4], [1, 2, 5]];
      return polyhedron(v, verts, faces, t, { op: opv, noOutline: p.noOutline, k: xf.k, edges: p.edges ?? true });
    }
    case "poly": {
      const vs = (p.verts ?? []).filter((q) => Array.isArray(q) && q.length === 3 && q.every((n) => Number.isFinite(n)));
      const fs = (p.faces ?? []).filter((fc) => Array.isArray(fc) && fc.length >= 3 && fc.every((i) => Number.isInteger(i) && i >= 0 && i < vs.length));
      if (vs.length < 4 || !fs.length) return { ops: [], min: [0, 0, 0], max: [0, 0, 0], hull: [], depth: 0 };
      const verts = vs.map(([x, y, z]) => {
        const [rx, ry] = rotQ(x, y, p.q ?? 0);
        return toWorld(xf, at[0] + rx, at[1] + ry, at[2] + z);
      });
      return polyhedron(v, verts, fs, t, { op: opv, noOutline: p.noOutline, k: xf.k, edges: p.edges });
    }
    case "tile": {
      const [w, d] = p.s ?? [1, 1, 0];
      const pts = roundRect(w, d, p.round ?? 0.2).map(([x, y]) => {
        const [rx, ry] = rotQ(x, y, p.q ?? 0);
        return projectV(v, toWorld(xf, at[0] + rx, at[1] + ry, at[2]));
      });
      const ops: Op[] = [];
      if (p.c !== "none") ops.push({ t: "poly", pts, fill: t.top, op: opv });
      if (!p.noOutline) ops.push({ t: "line", pts, stroke: p.dash ? "#8c8478" : INK, sw: p.w ?? 1.6, closed: true, dash: p.dash ? "5 5" : undefined, op: opv });
      const C = toWorld(xf, at[0], at[1], at[2]);
      const box = aabb([toWorld(xf, at[0] - w / 2, at[1] - d / 2, at[2]), toWorld(xf, at[0] + w / 2, at[1] + d / 2, at[2])]);
      return { ops, ...box, hull: hull(pts), depth: depthOf(v, C[0], C[1], C[2]) - 50 };
    }
    case "ring": {
      const r = p.r ?? 1;
      const pts = ringLocal(p, 56).map(([x, y, z]) => projectV(v, toWorld(xf, x, y, z)));
      const C = toWorld(xf, at[0], at[1], at[2]);
      const rk = r * xf.k;
      return {
        ops: [{ t: "line", pts, stroke: p.c ? t.right : "#8c8478", sw: p.w ?? 1.4, closed: true, dash: p.dash ? "4 5" : undefined, op: opv }],
        min: [C[0] - rk, C[1] - rk, C[2]],
        max: [C[0] + rk, C[1] + rk, C[2]],
        hull: hull(pts),
        depth: depthOf(v, C[0], C[1], C[2]) - 50,
      };
    }
    case "pawn": {
      const C = toWorld(xf, at[0], at[1], at[2]);
      const [sx, sy] = projectV(v, C);
      const k = v.S * xf.k * (p.r ?? 1);
      const { body, head } = pawnPath(sx, sy, k);
      const sw = Math.max(1.2, OUTLINE * 0.85 * Math.min(1.2, xf.k * (p.r ?? 1)));
      const ops: Op[] = [
        { t: "path", d: body, fill: t.left, stroke: INK, sw, op: opv },
        { t: "circle", cx: head[0], cy: head[1], r: head[2], fill: resolve("skin").top, stroke: INK, sw, op: opv },
      ];
      const rk = 0.17 * xf.k * (p.r ?? 1);
      const hk = 0.75 * xf.k * (p.r ?? 1);
      const hl: P2[] = [[sx - 0.17 * k, sy], [sx + 0.17 * k, sy], [sx + 0.17 * k, sy - 0.6 * k], [sx - 0.17 * k, sy - 0.6 * k]];
      return { ops, min: [C[0] - rk, C[1] - rk, C[2]], max: [C[0] + rk, C[1] + rk, C[2] + hk], hull: hl, depth: depthOf(v, C[0], C[1], C[2] + 0.3) };
    }
    case "rod": {
      const pts3 = (p.pts ?? [[0, 0, 0], [0, 0, 1]]).map(([x, y, z]) => {
        const [rx, ry] = rotQ(x, y, p.q ?? 0);
        return toWorld(xf, at[0] + rx, at[1] + ry, at[2] + z);
      });
      const pts = pts3.map((q) => projectV(v, q));
      const box = aabb(pts3);
      const c = [(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2];
      const sw = (p.w ?? 2.4) * Math.min(1.3, Math.max(0.5, xf.k));
      const ops: Op[] = p.noOutline ? [] : [{ t: "line", pts, stroke: INK, sw: sw + 2.2, op: opv, cap: "round" }];
      if (p.c) ops.push({ t: "line", pts, stroke: t.left, sw, op: opv, cap: "round" });
      return { ops, ...box, hull: hull(pts), depth: depthOf(v, c[0], c[1], c[2]) };
    }
    case "sprite": {
      const C = toWorld(xf, at[0], at[1], at[2]);
      const [sx, sy] = projectV(v, C);
      const sz = (p.s?.[0] ?? 0.6) * v.S * xf.k;
      const raw = SPRITES[p.shape ?? "star"] ?? SPRITES.star;
      // the unit path is scaled so its bottom centre (0.5, 1) sits on the point
      const ops: Op[] = [{ t: "path", d: transformPath(raw, sx - sz / 2, sy - sz, sz), fill: t.left, stroke: INK, sw: Math.max(1, 1.8 * Math.min(1.2, xf.k)), op: opv }];
      const hl: P2[] = [[sx - sz / 2, sy - sz], [sx + sz / 2, sy - sz], [sx + sz / 2, sy], [sx - sz / 2, sy]];
      const zk = (p.s?.[0] ?? 0.6) * xf.k;
      return { ops, min: [C[0] - 0.05, C[1] - 0.05, C[2]], max: [C[0] + 0.05, C[1] + 0.05, C[2] + zk], hull: hl, depth: depthOf(v, C[0], C[1], C[2] + zk / 2) };
    }
  }
  return { ops: [], min: [0, 0, 0], max: [0, 0, 0], hull: [], depth: 0 };
}

/**
 * A point on a ring (local): angle a on a circle of radius r, tilted by `tilt`
 * degrees about a floor axis that runs across the screen, turned by `spin`
 * degrees about the vertical first (so several orbits can fan out).
 */
export function ringPoint(r: number, tilt: number, spin: number, a: number, at: V3): V3 {
  const t = (tilt * Math.PI) / 180;
  const sp = (spin * Math.PI) / 180;
  const k: [number, number] = [Math.cos(sp) * Math.SQRT1_2 + Math.sin(sp) * Math.SQRT1_2, Math.sin(sp) * Math.SQRT1_2 - Math.cos(sp) * Math.SQRT1_2];
  const x = Math.cos(a) * r;
  const y = Math.sin(a) * r;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const dot = k[0] * x + k[1] * y;
  const cz = k[0] * y - k[1] * x; // (k x p).z ; the x/y parts of k x p vanish for a flat p
  return [at[0] + x * c + k[0] * dot * (1 - c), at[1] + y * c + k[1] * dot * (1 - c), at[2] + cz * s];
}

/** Points of a ring (local). */
export function ringLocal(p: PartSpec, n = 64): V3[] {
  const at: V3 = p.at ?? [0, 0, 0];
  const out: V3[] = [];
  for (let i = 0; i < n; i++) out.push(ringPoint(p.r ?? 1, p.tilt ?? 0, p.spin ?? 0, (i / n) * Math.PI * 2, at));
  return out;
}

/**
 * Like renderPart, but a ring is split into the half behind its centre and the
 * half in front, so a planet's ring passes behind and then in front of it.
 */
export function renderParts(v: View, xf: Xf, p: PartSpec, resolve: Resolve, mainOp = 1): PartOut[] {
  if (p.k !== "ring") return [renderPart(v, xf, p, resolve, mainOp)];
  const at: V3 = p.at ?? [0, 0, 0];
  const r = p.r ?? 1;
  const t = resolve(p.c);
  const op = Math.max(0.05, Math.min(1, (p.op ?? 1) * mainOp));
  const opv = op < 0.999 ? op : undefined;
  const C = toWorld(xf, at[0], at[1], at[2]);
  const cD = depthOf(v, C[0], C[1], C[2]);
  const N = 64;
  const pts3 = ringLocal(p, N).map(([x, y, z]) => toWorld(xf, x, y, z));
  const sgn = pts3.map((q) => (depthOf(v, q[0], q[1], q[2]) >= cD ? 1 : -1));
  let start = sgn.findIndex((s, i) => s !== sgn[(i - 1 + N) % N]);
  if (start < 0) start = 0;
  const arcs: { s: number; pts: V3[] }[] = [];
  let cur: V3[] = [];
  let cs = sgn[start];
  for (let k = 0; k <= N; k++) {
    const i = (start + k) % N;
    if (k < N && sgn[i] !== cs) {
      cur.push(pts3[i]); // overlap one point so the halves meet
      arcs.push({ s: cs, pts: cur });
      cur = [pts3[(i - 1 + N) % N]];
      cs = sgn[i];
    }
    cur.push(pts3[i]);
  }
  if (cur.length > 1) arcs.push({ s: cs, pts: cur });
  const stroke = p.c ? t.right : "#8c8478";
  const sw = (p.w ?? 1.4) * Math.min(1.3, Math.max(0.55, xf.k));
  return arcs.map((a) => {
    const pts = a.pts.map((q) => projectV(v, q));
    const box = aabb(a.pts);
    return {
      ops: [{ t: "line", pts, stroke, sw, dash: p.dash ? "4 5" : undefined, op: opv } as Op],
      ...box,
      hull: hull(pts),
      depth: cD + a.s * 0.55 * r * xf.k,
    };
  });
}

/** Scale and move a unit-box path (absolute commands M L H V C Q A Z only). */
export function transformPath(d: string, ox: number, oy: number, k: number): string {
  const out: string[] = [];
  const re = /([MLHVCQAZmlhvcqaz])([^MLHVCQAZmlhvcqaz]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const cmd = m[1];
    const nums = (m[2].match(/-?\d*\.?\d+(?:e-?\d+)?/g) ?? []).map(Number);
    const X = (x: number) => f(ox + x * k);
    const Y = (y: number) => f(oy + y * k);
    switch (cmd) {
      case "M":
      case "L":
      case "C":
      case "Q": {
        const pairs: string[] = [];
        for (let i = 0; i + 1 < nums.length; i += 2) pairs.push(`${X(nums[i])} ${Y(nums[i + 1])}`);
        out.push(cmd + pairs.join(" "));
        break;
      }
      case "H":
        out.push("H" + nums.map(X).join(" "));
        break;
      case "V":
        out.push("V" + nums.map(Y).join(" "));
        break;
      case "A": {
        const parts: string[] = [];
        for (let i = 0; i + 6 < nums.length + 1; i += 7) {
          if (i + 6 >= nums.length) break;
          parts.push(`${f(nums[i] * k)} ${f(nums[i + 1] * k)} ${nums[i + 2]} ${nums[i + 3]} ${nums[i + 4]} ${X(nums[i + 5])} ${Y(nums[i + 6])}`);
        }
        out.push("A" + parts.join(" "));
        break;
      }
      case "Z":
      case "z":
        out.push("Z");
        break;
      default:
        break;
    }
  }
  return out.join("");
}

// ---------------------------------------------------------------- sorting

type Sortable = { min: V3; max: V3; depth: number; bb?: BBox };

/** Back-to-front order: separating axes first, centre depth as the tie-break. */
export function paintOrder<T extends Sortable>(items: T[], v: View, forced: [number, number][] = []): T[] {
  const n = items.length;
  if (n < 2) return items.slice();
  const must = new Set(forced.map(([a, b]) => `${a}>${b}`));
  const eps = 1e-4;
  const cmp = (a: T, b: T): number => {
    // returns <0 if a must be painted before b
    for (const k of [2, 0, 1]) {
      if (a.max[k] <= b.min[k] + eps) return v.cam[k] > 1e-9 ? -1 : v.cam[k] < -1e-9 ? 1 : 0;
      if (b.max[k] <= a.min[k] + eps) return v.cam[k] > 1e-9 ? 1 : v.cam[k] < -1e-9 ? -1 : 0;
    }
    return a.depth - b.depth;
  };
  const overlap = (a: T, b: T) => !a.bb || !b.bb || (a.bb.x0 < b.bb.x1 && b.bb.x0 < a.bb.x1 && a.bb.y0 < b.bb.y1 && b.bb.y0 < a.bb.y1);
  const after: number[][] = items.map(() => []);
  const indeg = new Array(n).fill(0);
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      if (must.has(`${i}>${j}`) || must.has(`${j}>${i}`)) {
        const [a, b] = must.has(`${i}>${j}`) ? [i, j] : [j, i];
        after[a].push(b);
        indeg[b]++;
        continue;
      }
      if (!overlap(items[i], items[j])) continue;
      const c = cmp(items[i], items[j]);
      if (c < 0) {
        after[i].push(j);
        indeg[j]++;
      } else if (c > 0) {
        after[j].push(i);
        indeg[i]++;
      }
    }
  const done = new Array(n).fill(false);
  const out: T[] = [];
  for (let step = 0; step < n; step++) {
    let pick = -1;
    for (let i = 0; i < n; i++) if (!done[i] && indeg[i] === 0 && (pick < 0 || items[i].depth < items[pick].depth)) pick = i;
    if (pick < 0) for (let i = 0; i < n; i++) if (!done[i] && (pick < 0 || items[i].depth < items[pick].depth)) pick = i; // a cycle: break it
    done[pick] = true;
    out.push(items[pick]);
    for (const j of after[pick]) indeg[j]--;
  }
  return out;
}
