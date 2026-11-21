// Where everything goes. The lesson never gives coordinates: links decide.
// Things flow from the front-left (sources) to the back-right (what they
// call), siblings line up along the other floor axis, chains stay straight,
// and links run along the floor's grid lines, around anything in the way.

import { IDENT, hull, makeView, project, renderPart, type P2, type PartSpec, type V3 } from "./geom";
import { libVersion, type ObjDef } from "./library";
import { tones } from "./palette";
import type { SModel, SNode } from "./spec";

export type Geo = { parts: PartSpec[]; minX: number; maxX: number; minY: number; maxY: number; h: number };
export type Cell = { id: string; x: number; y: number; z: number; geo: Geo; base: string; layer: number };
export type Route = { key: string; from: string; to: string; pts: V3[]; vertical: boolean };
export type ZoneRect = { key: string; x0: number; y0: number; x1: number; y1: number; label: string; color?: string };
export type Layout = { cells: Map<string, Cell>; routes: Route[]; zones: ZoneRect[]; bounds: { x0: number; y0: number; x1: number; y1: number } };

const view0 = makeView(0);
const geoCache = new Map<string, Geo>();

/** The parts an object is made of, for this node (counts and sizes applied). */
export function partsOf(def: ObjDef, count: number, seed: number): PartSpec[] {
  const p = def.parts;
  return typeof p === "function" ? p({ count, seed }) : p;
}

export function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Footprint and height of a node's object (cached). */
export function geoOf(n: SNode): Geo {
  const seed = hashStr(n.id);
  const key = `${libVersion}|${n.obj}|${n.count}|${n.scale}|${typeof n.def.parts === "function" ? seed : 0}`;
  const hit = geoCache.get(key);
  if (hit) return hit;
  const parts = partsOf(n.def, n.count, seed);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, h = 0;
  const xf = { ...IDENT, k: n.scale };
  for (const p of parts) {
    const out = renderPart(view0, xf, p, (c) => tones(c));
    minX = Math.min(minX, out.min[0]);
    maxX = Math.max(maxX, out.max[0]);
    minY = Math.min(minY, out.min[1]);
    maxY = Math.max(maxY, out.max[1]);
    h = Math.max(h, out.max[2]);
  }
  if (!Number.isFinite(minX)) [minX, maxX, minY, maxY, h] = [-0.5, 0.5, -0.5, 0.5, 0.5];
  // very thin things still get a sensible cell
  const pad = (a: number, b: number): [number, number] => (b - a < 0.5 ? [(a + b) / 2 - 0.25, (a + b) / 2 + 0.25] : [a, b]);
  [minX, maxX] = pad(minX, maxX);
  [minY, maxY] = pad(minY, maxY);
  const g: Geo = { parts, minX, maxX, minY, maxY, h: Math.max(0.12, h + (n.def.float ?? 0) * n.scale) };
  if (geoCache.size > 600) geoCache.clear();
  geoCache.set(key, g);
  return g;
}

type Box = { x0: number; y0: number; x1: number; y1: number };

/** Does the segment p→q pass through the box (shrunk a little so touching is fine)? */
function segHits(p: [number, number], q: [number, number], b: Box): boolean {
  let t0 = 0, t1 = 1;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const clip = (pp: number, qq: number) => {
    if (Math.abs(pp) < 1e-12) return qq >= 0;
    const r = qq / pp;
    if (pp < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  return clip(-dx, p[0] - b.x0) && clip(dx, b.x1 - p[0]) && clip(-dy, p[1] - b.y0) && clip(dy, b.y1 - p[1]) && t1 - t0 > 1e-6;
}

/** Where a path leaving a box's centre crosses its edge (pushed out by a margin). */
function exitPoint(box: Box, from: [number, number], to: [number, number], margin: number): [number, number] {
  const b = { x0: box.x0 - margin, y0: box.y0 - margin, x1: box.x1 + margin, y1: box.y1 + margin };
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  let t = 1;
  if (dx > 1e-9) t = Math.min(t, (b.x1 - from[0]) / dx);
  if (dx < -1e-9) t = Math.min(t, (b.x0 - from[0]) / dx);
  if (dy > 1e-9) t = Math.min(t, (b.y1 - from[1]) / dy);
  if (dy < -1e-9) t = Math.min(t, (b.y0 - from[1]) / dy);
  t = Math.max(0, Math.min(1, t));
  return [from[0] + dx * t, from[1] + dy * t];
}

export type LayoutOpts = { gap?: number; labelRoom?: (from: string, to: string) => number };

export function layoutScene(m: SModel, opt: LayoutOpts = {}): Layout {
  const g = Math.max(0.6, opt.gap ?? 1);
  const byId = new Map(m.nodes.map((n) => [n.id, n]));
  const baseOf = (id: string) => {
    let n = byId.get(id);
    for (let k = 0; n?.on && byId.has(n.on) && k < 30; k++) n = byId.get(n.on);
    return n?.id ?? id;
  };
  const ground = m.nodes.filter((n) => !n.on || !byId.has(n.on)).sort((a, b) => a.seq - b.seq);
  const geo = new Map(m.nodes.map((n) => [n.id, geoOf(n)]));

  // A cell's footprint covers its ground node and anything stacked on it.
  const cellGeo = new Map<string, Geo>();
  for (const n of ground) cellGeo.set(n.id, { ...geo.get(n.id)! });
  for (const n of m.nodes) {
    if (!n.on || !byId.has(n.on)) continue;
    const base = baseOf(n.id);
    const cg = cellGeo.get(base);
    const ng = geo.get(n.id)!;
    if (!cg) continue;
    cg.minX = Math.min(cg.minX, ng.minX);
    cg.maxX = Math.max(cg.maxX, ng.maxX);
    cg.minY = Math.min(cg.minY, ng.minY);
    cg.maxY = Math.max(cg.maxY, ng.maxY);
  }

  // Edges between cells (stacks are one cell), oldest first.
  const edges: [string, string][] = [];
  const seenE = new Set<string>();
  for (const l of [...m.links].sort((a, b) => a.seq - b.seq)) {
    if (!byId.has(l.from) || !byId.has(l.to)) continue;
    const a = baseOf(l.from);
    const b = baseOf(l.to);
    if (a === b) continue;
    const k = `${a}>${b}`;
    if (seenE.has(k) || seenE.has(`${b}>${a}`)) continue;
    seenE.add(k);
    edges.push([a, b]);
  }

  // Components (undirected) in order of their oldest node.
  const comp = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of ground) adj.set(n.id, []);
  for (const [a, b] of edges) {
    adj.get(a)?.push(b);
    adj.get(b)?.push(a);
  }
  let nc = 0;
  for (const n of ground) {
    if (comp.has(n.id)) continue;
    const stack = [n.id];
    comp.set(n.id, nc);
    while (stack.length) {
      const u = stack.pop()!;
      for (const v of adj.get(u) ?? []) if (!comp.has(v)) (comp.set(v, nc), stack.push(v));
    }
    nc++;
  }

  // Layers: longest path from sources, ignoring edges that close a cycle.
  const layer = new Map<string, number>();
  const out = new Map<string, string[]>();
  for (const n of ground) out.set(n.id, []);
  for (const [a, b] of edges) out.get(a)!.push(b);
  const state = new Map<string, number>(); // 1 = on stack, 2 = done
  const forward: [string, string][] = [];
  const dfs = (u: string) => {
    state.set(u, 1);
    for (const v of out.get(u) ?? []) {
      if (state.get(v) === 1) continue; // back edge: skip
      forward.push([u, v]);
      if (!state.get(v)) dfs(v);
    }
    state.set(u, 2);
  };
  // start from sources first so the story reads from its beginning
  const indeg = new Map(ground.map((n) => [n.id, 0]));
  for (const [, b] of edges) indeg.set(b, (indeg.get(b) ?? 0) + 1);
  for (const n of ground) if (!indeg.get(n.id)) dfs(n.id);
  for (const n of ground) if (!state.get(n.id)) dfs(n.id);
  const preds = new Map<string, string[]>();
  for (const n of ground) preds.set(n.id, []);
  for (const [a, b] of forward) preds.get(b)!.push(a);
  const depthOf = (u: string, guard = 0): number => {
    const k = layer.get(u);
    if (k !== undefined) return k;
    if (guard > 200) return 0;
    let d = 0;
    for (const p of preds.get(u) ?? []) d = Math.max(d, depthOf(p, guard + 1) + 1);
    layer.set(u, d);
    return d;
  };
  for (const n of ground) depthOf(n.id);

  // Loose nodes (no links at all) share one component laid out as a small grid.
  const linked = new Set(edges.flat());
  const loose = ground.filter((n) => !linked.has(n.id));
  if (loose.length) {
    const cols = loose.length <= 3 ? loose.length : Math.min(4, Math.ceil(Math.sqrt(loose.length)));
    loose.forEach((n, i) => {
      comp.set(n.id, -1);
      layer.set(n.id, Math.floor(i / cols));
    });
  }

  const zoneOf = new Map<string, number>();
  m.zones.forEach((z, zi) => z.around.forEach((id) => zoneOf.has(baseOf(id)) || zoneOf.set(baseOf(id), zi)));

  const cells = new Map<string, Cell>();
  const compIds = [...new Set(ground.map((n) => comp.get(n.id)!))];
  let cursorX = 0;
  const placedRects: { id: string; li: number; x0: number; x1: number; y0: number; y1: number; h: number }[] = [];
  const labelRoom = opt.labelRoom ?? (() => 0);

  for (const ci of compIds) {
    const members = ground.filter((n) => comp.get(n.id) === ci);
    const nl = Math.max(...members.map((n) => layer.get(n.id) ?? 0)) + 1;
    const layers: string[][] = Array.from({ length: nl }, () => []);
    for (const n of members) layers[layer.get(n.id) ?? 0].push(n.id);

    // order within layers: barycentre sweeps, zones kept together
    const pos = new Map<string, number>();
    const setPos = () => layers.forEach((L) => L.forEach((id, i) => pos.set(id, i - (L.length - 1) / 2)));
    setPos();
    const nb = (id: string) => (adj.get(id) ?? []).filter((v) => comp.get(v) === ci);
    for (let sweep = 0; sweep < 6; sweep++) {
      const range = sweep % 2 === 0 ? [...layers.keys()] : [...layers.keys()].reverse();
      for (const li of range) {
        const L = layers[li];
        const bary = new Map<string, number>();
        for (const id of L) {
          const ns = nb(id).filter((v) => Math.abs((layer.get(v) ?? 0) - li) === 1);
          bary.set(id, ns.length ? ns.reduce((s, v) => s + (pos.get(v) ?? 0), 0) / ns.length : pos.get(id) ?? 0);
        }
        L.sort((a, b) => bary.get(a)! - bary.get(b)! || (byId.get(a)!.seq - byId.get(b)!.seq));
        // keep each zone's members side by side, where its first member landed
        const seenZ = new Set<number>();
        const ordered: string[] = [];
        for (const id of L) {
          const z = zoneOf.get(id);
          if (z === undefined) ordered.push(id);
          else if (!seenZ.has(z)) {
            seenZ.add(z);
            for (const o of L) if (zoneOf.get(o) === z) ordered.push(o);
          }
        }
        layers[li] = ordered;
        layers[li].forEach((id, i) => pos.set(id, i - (layers[li].length - 1) / 2));
      }
    }

    // floor coordinates: layers march toward -y (screen up-right), siblings along +x (screen down-right)
    const gx = 1.15 * g;
    const ys: number[] = [];
    let y = 0;
    for (let li = 0; li < nl; li++) {
      const L = layers[li];
      if (li > 0) {
        const prev = layers[li - 1];
        const prevBack = prev.length ? Math.max(...prev.map((id) => -cellGeo.get(id)!.minY)) : 0.5;
        const front = L.length ? Math.max(...L.map((id) => cellGeo.get(id)!.maxY)) : 0.5;
        let room = 0;
        for (const a of prev) for (const b of L) room = Math.max(room, labelRoom(a, b), labelRoom(b, a));
        y -= prevBack + 1.5 * g + room + front;
      }
      ys.push(y);
    }

    // x: pack each layer, then pull toward linked neighbours (keeps chains straight)
    const xs = new Map<string, number>();
    const widthOf = (id: string) => cellGeo.get(id)!;
    const pack = (L: string[], want: Map<string, number>) => {
      // desired centres, then push apart left→right and right→left to keep gaps
      const c = L.map((id) => want.get(id) ?? 0);
      for (let i = 1; i < L.length; i++) {
        const min = c[i - 1] + widthOf(L[i - 1]).maxX + gx - widthOf(L[i]).minX;
        if (c[i] < min) c[i] = min;
      }
      for (let i = L.length - 2; i >= 0; i--) {
        const max = c[i + 1] + widthOf(L[i + 1]).minX - gx - widthOf(L[i]).maxX;
        if (c[i] > max) c[i] = max;
      }
      // the right-to-left pass can undo the first; settle with one more forward pass
      for (let i = 1; i < L.length; i++) {
        const min = c[i - 1] + widthOf(L[i - 1]).maxX + gx - widthOf(L[i]).minX;
        if (c[i] < min) c[i] = min;
      }
      L.forEach((id, i) => xs.set(id, c[i]));
    };
    // start: each layer packed and centred
    for (const L of layers) {
      const want = new Map<string, number>();
      let acc = 0;
      L.forEach((id, i) => {
        if (i) acc += widthOf(L[i - 1]).maxX + gx - widthOf(id).minX;
        want.set(id, acc);
      });
      const mid = (acc + 0) / 2;
      L.forEach((id) => want.set(id, want.get(id)! - mid));
      pack(L, want);
    }
    for (let it = 0; it < 8; it++) {
      const range = it % 2 === 0 ? [...layers.keys()] : [...layers.keys()].reverse();
      for (const li of range) {
        const L = layers[li];
        const want = new Map<string, number>();
        for (const id of L) {
          const ns = nb(id);
          want.set(id, ns.length ? ns.reduce((s, v) => s + (xs.get(v) ?? 0), 0) / ns.length : xs.get(id) ?? 0);
        }
        pack(L, want);
      }
    }
    // place the component where the whole picture stays smallest (on screen), never touching others
    type R = { id: string; li: number; x0: number; x1: number; y0: number; y1: number; h: number };
    const rects: R[] = [];
    layers.forEach((L, li) =>
      L.forEach((id) => {
        const w0 = widthOf(id);
        const x = xs.get(id)!;
        rects.push({ id, li, x0: x + w0.minX, x1: x + w0.maxX, y0: ys[li] + w0.minY, y1: ys[li] + w0.maxY, h: w0.h });
      }),
    );
    const cb = { x0: Math.min(...rects.map((r) => r.x0)), x1: Math.max(...rects.map((r) => r.x1)), y0: Math.min(...rects.map((r) => r.y0)), y1: Math.max(...rects.map((r) => r.y1)) };
    let dx = -cb.x0;
    let dy = 0;
    if (placedRects.length) {
      const pb = { x0: Math.min(...placedRects.map((r) => r.x0)), x1: Math.max(...placedRects.map((r) => r.x1)), y0: Math.min(...placedRects.map((r) => r.y0)), y1: Math.max(...placedRects.map((r) => r.y1)) };
      const gc = 1.6 * g;
      const cands: [number, number][] = [];
      const right = pb.x1 + gc - cb.x0;
      for (const ddy of [0, pb.y0 - cb.y0, pb.y1 - cb.y1, (pb.y0 + pb.y1) / 2 - (cb.y0 + cb.y1) / 2]) cands.push([right, ddy]);
      const behind = pb.y0 - gc - cb.y1;
      for (const ddx of [pb.x0 - cb.x0, pb.x1 - cb.x1, (pb.x0 + pb.x1) / 2 - (cb.x0 + cb.x1) / 2]) cands.push([ddx, behind]);
      const front = pb.y1 + gc - cb.y0;
      for (const ddx of [pb.x0 - cb.x0, pb.x1 - cb.x1]) cands.push([ddx, front]);
      const left = pb.x0 - gc - cb.x1;
      for (const ddy of [0, pb.y0 - cb.y0, pb.y1 - cb.y1]) cands.push([left, ddy]);
      const area = (ddx: number, ddy: number) => {
        let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity;
        const add = (r: { x0: number; x1: number; y0: number; y1: number; h: number }, ox: number, oy: number) => {
          for (const [x, y] of [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]] as const) {
            const X = (x + ox - (y + oy)) * 0.866;
            const Y = (x + ox + y + oy) * 0.5;
            sx0 = Math.min(sx0, X);
            sx1 = Math.max(sx1, X);
            sy0 = Math.min(sy0, Y - r.h);
            sy1 = Math.max(sy1, Y);
          }
        };
        for (const r of placedRects) add(r, 0, 0);
        for (const r of rects) add(r, ddx, ddy);
        // a wide, short picture fits the board better than a tall one
        return (sx1 - sx0 + 3) * (sy1 - sy0 + 3) * (sy1 - sy0 > (sx1 - sx0) * 0.9 ? 1.15 : 1);
      };
      const clear = (ddx: number, ddy: number) =>
        rects.every((a) => placedRects.every((b) => a.x1 + ddx + gc * 0.6 <= b.x0 || b.x1 + gc * 0.6 <= a.x0 + ddx || a.y1 + ddy + gc * 0.6 <= b.y0 || b.y1 + gc * 0.6 <= a.y0 + ddy));
      let bestA = Infinity;
      cands.forEach(([cx2, cy2], i) => {
        if (!clear(cx2, cy2)) return;
        const a = area(cx2, cy2) * (1 + i * 0.002);
        if (a < bestA) {
          bestA = a;
          dx = cx2;
          dy = cy2;
        }
      });
      if (!Number.isFinite(bestA)) {
        dx = right;
        dy = 0;
      }
    }
    for (const r of rects) {
      cells.set(r.id, { id: r.id, x: xs.get(r.id)! + dx, y: ys[r.li] + dy, z: 0, geo: geo.get(r.id)!, base: r.id, layer: r.li });
      placedRects.push({ ...r, x0: r.x0 + dx, x1: r.x1 + dx, y0: r.y0 + dy, y1: r.y1 + dy });
    }
    cursorX = Math.max(cursorX, ...placedRects.map((r) => r.x1 + 1.6 * g));
  }

  // Stacked nodes sit on their base, one above another.
  const stackTop = new Map<string, number>();
  for (const id of cells.keys()) stackTop.set(id, cells.get(id)!.geo.h);
  const pending = m.nodes.filter((n) => n.on && byId.has(n.on));
  for (let guard = 0; pending.length && guard < 200; guard++) {
    const i = pending.findIndex((n) => cells.has(n.on!));
    if (i < 0) break;
    const n = pending.splice(i, 1)[0];
    const under = cells.get(n.on!)!;
    const base = under.base;
    const bc = cells.get(base)!;
    const under0 = byId.get(n.on!);
    // blocks and slabs carry things on their flat tops; anything else gets a small hover
    const gap = under0?.def.stackGap ?? (under0?.def.face === "label" ? 0 : 0.18);
    const z = (stackTop.get(base) ?? 0) + gap;
    const c: Cell = { id: n.id, x: bc.x, y: bc.y, z, geo: geo.get(n.id)!, base, layer: bc.layer };
    cells.set(n.id, c);
    stackTop.set(base, z + c.geo.h);
  }
  // anything left (should not happen) goes on the floor at the end
  for (const n of pending) if (!cells.has(n.id)) cells.set(n.id, { id: n.id, x: cursorX, y: 0, z: 0, geo: geo.get(n.id)!, base: n.id, layer: 0 });

  // Tall things and stacks can hide what stands behind them, and wide ones can
  // touch a neighbour. Look from all four corners; where two silhouettes meet,
  // open up only the row or column between them (so the grid stays aligned) and
  // look again.
  {
    const ids = [...cells.values()].filter((c) => c.base === c.id).map((c) => c.id);
    const tall = (id: string) => Math.max(cells.get(id)!.geo.h, stackTop.get(id) ?? 0);
    const views = [0, 90, 180, 270].map((y) => makeView(y));
    const sil = (id: string, vi: number): P2[] => {
      const c = cells.get(id)!;
      const cg = cellGeo.get(id) ?? c.geo;
      const h = tall(id);
      const pts: P2[] = [];
      for (const [x, y] of [[cg.minX, cg.minY], [cg.maxX, cg.minY], [cg.maxX, cg.maxY], [cg.minX, cg.maxY]] as const)
        pts.push(project(views[vi], c.x + x, c.y + y, 0), project(views[vi], c.x + x, c.y + y, h));
      return hull(pts);
    };
    const step = 0.35;
    for (let iter = 0; iter < 60 && ids.length > 1; iter++) {
      let hit: [Cell, Cell] | null = null;
      for (let vi = 0; vi < 4 && !hit; vi++) {
        const s = ids.map((id) => sil(id, vi));
        for (let i = 0; i < ids.length && !hit; i++)
          for (let j = i + 1; j < ids.length && !hit; j++) if (polysOverlap(s[i], s[j], 5)) hit = [cells.get(ids[i])!, cells.get(ids[j])!];
      }
      if (!hit) break;
      const [a, b] = hit;
      const ga = cellGeo.get(a.id) ?? a.geo;
      const gb = cellGeo.get(b.id) ?? b.geo;
      // how far apart their footprints already are on each floor axis
      const sepX = Math.max(b.x + gb.minX - (a.x + ga.maxX), a.x + ga.minX - (b.x + gb.maxX));
      const sepY = Math.max(b.y + gb.minY - (a.y + ga.maxY), a.y + ga.minY - (b.y + gb.maxY));
      if (sepY >= sepX) {
        // one stands behind the other: move that row, and everything behind it, further back
        const back = a.y < b.y ? a : b;
        for (const id of ids) {
          const c = cells.get(id)!;
          if (c.y <= back.y + 1e-6) c.y -= step;
        }
      } else {
        const right = a.x > b.x ? a : b;
        for (const id of ids) {
          const c = cells.get(id)!;
          if (c.x >= right.x - 1e-6) c.x += step;
        }
      }
    }
    // stacked things follow what they stand on
    for (const c of cells.values())
      if (c.base !== c.id) {
        const b = cells.get(c.base)!;
        c.x = b.x;
        c.y = b.y;
      }
  }

  const cellBoxOf = (id: string): Box => {
    const c = cells.get(id)!;
    const cg = cellGeo.get(id) ?? c.geo;
    return { x0: c.x + cg.minX, y0: c.y + cg.minY, x1: c.x + cg.maxX, y1: c.y + cg.maxY };
  };

  // Zones: a rectangle around their members' cells.
  const zones: ZoneRect[] = [];
  for (const z of m.zones) {
    const bases = [...new Set(z.around.filter((id) => cells.has(id)).map((id) => cells.get(id)!.base))];
    if (!bases.length) continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of bases) {
      const r = cellBoxOf(b);
      x0 = Math.min(x0, r.x0);
      y0 = Math.min(y0, r.y0);
      x1 = Math.max(x1, r.x1);
      y1 = Math.max(y1, r.y1);
    }
    const mg = 0.42;
    zones.push({ key: z.key, x0: x0 - mg, y0: y0 - mg, x1: x1 + mg, y1: y1 + mg, label: z.label, color: z.color });
  }

  // Routes along the floor grid, around other cells.
  const groundCells = [...cells.values()].filter((c) => c.base === c.id);
  const cellBox = cellBoxOf;
  const routes: Route[] = [];
  const used: { a: [number, number]; b: [number, number]; from: string; to: string }[] = [];
  for (const l of [...m.links].sort((a, b) => a.seq - b.seq)) {
    if (!cells.has(l.from) || !cells.has(l.to)) continue;
    const A = cells.get(l.from)!;
    const B = cells.get(l.to)!;
    if (A.base === B.base) {
      // a link between stacked things runs up the side of the stack
      routes.push({ key: l.key, from: l.from, to: l.to, pts: [[A.x, A.y, A.z + A.geo.h / 2], [B.x, B.y, B.z + B.geo.h / 2]], vertical: true });
      continue;
    }
    const ab = cellBox(A.base);
    const bb = cellBox(B.base);
    const ca: [number, number] = [(ab.x0 + ab.x1) / 2, (ab.y0 + ab.y1) / 2];
    const cb: [number, number] = [(bb.x0 + bb.x1) / 2, (bb.y0 + bb.y1) / 2];
    const others = groundCells.filter((c) => c.id !== A.base && c.id !== B.base).map((c) => {
      const r = cellBox(c.id);
      return { x0: r.x0 - 0.12, y0: r.y0 - 0.12, x1: r.x1 + 0.12, y1: r.y1 + 0.12 };
    });
    const cands: [number, number][][] = [];
    const aligned = Math.abs(ca[0] - cb[0]) < 0.06 || Math.abs(ca[1] - cb[1]) < 0.06;
    if (aligned) cands.push([ca, cb]);
    else {
      const k1: [number, number] = [cb[0], ca[1]];
      const k2: [number, number] = [ca[0], cb[1]];
      // the corner nearer the viewer first: the line then runs in front of things
      const front = k1[0] + k1[1] >= k2[0] + k2[1];
      cands.push(front ? [ca, k1, cb] : [ca, k2, cb], front ? [ca, k2, cb] : [ca, k1, cb]);
    }
    // detours through the gaps between layers and between siblings
    const ym = (Math.max(ab.y0, bb.y0) + Math.min(ab.y1, bb.y1)) / 2;
    const midY = ab.y0 > bb.y1 ? (ab.y0 + bb.y1) / 2 : bb.y0 > ab.y1 ? (bb.y0 + ab.y1) / 2 : ym;
    const midX = ab.x0 > bb.x1 ? (ab.x0 + bb.x1) / 2 : bb.x0 > ab.x1 ? (bb.x0 + ab.x1) / 2 : (ca[0] + cb[0]) / 2;
    cands.push([ca, [ca[0], midY], [cb[0], midY], cb], [ca, [midX, ca[1]], [midX, cb[1]], cb]);
    for (const off of [1, -1]) {
      const yo = (off > 0 ? Math.max(ab.y1, bb.y1) : Math.min(ab.y0, bb.y0)) + off * 0.55;
      const xo = (off > 0 ? Math.max(ab.x1, bb.x1) : Math.min(ab.x0, bb.x0)) + off * 0.55;
      cands.push([ca, [ca[0], yo], [cb[0], yo], cb], [ca, [xo, ca[1]], [xo, cb[1]], cb]);
    }
    if (!aligned) cands.push([ca, cb]);
    let best: [number, number][] = cands[0];
    let bestCost = Infinity;
    cands.forEach((pts, ci) => {
      let hits = 0;
      for (let i = 0; i + 1 < pts.length; i++) for (const o of others) if (segHits(pts[i], pts[i + 1], o)) hits++;
      let len = 0;
      for (let i = 0; i + 1 < pts.length; i++) len += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      let overlap = 0;
      for (let i = 0; i + 1 < pts.length; i++)
        for (const u of used) {
          // links leaving or reaching the same thing may share a trunk, like branches
          if (u.from === A.base || u.to === B.base || u.from === B.base || u.to === A.base) continue;
          const sameX = Math.abs(pts[i][0] - pts[i + 1][0]) < 1e-6 && Math.abs(u.a[0] - u.b[0]) < 1e-6 && Math.abs(pts[i][0] - u.a[0]) < 0.1;
          const sameY = Math.abs(pts[i][1] - pts[i + 1][1]) < 1e-6 && Math.abs(u.a[1] - u.b[1]) < 1e-6 && Math.abs(pts[i][1] - u.a[1]) < 0.1;
          if (sameX || sameY) {
            const k = sameX ? 1 : 0;
            const lo = Math.max(Math.min(pts[i][k], pts[i + 1][k]), Math.min(u.a[k], u.b[k]));
            const hi = Math.min(Math.max(pts[i][k], pts[i + 1][k]), Math.max(u.a[k], u.b[k]));
            if (hi - lo > 0.05) overlap += hi - lo;
          }
        }
      const diagonal = pts.length === 2 && !aligned ? 9 : 0;
      const cost = hits * 100 + len + (pts.length - 2) * 0.6 + overlap * 2 + diagonal + ci * 0.01;
      if (cost < bestCost) {
        bestCost = cost;
        best = pts;
      }
    });
    // drop zero-length segments
    const clean: [number, number][] = [best[0]];
    for (const p of best.slice(1)) {
      const q = clean[clean.length - 1];
      if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4) clean.push(p);
    }
    if (clean.length < 2) continue;
    // trim the ends to the edges of the two cells
    const p0 = exitPoint(ab, clean[0], clean[1], 0.08);
    const p1 = exitPoint(bb, clean[clean.length - 1], clean[clean.length - 2], 0.1);
    const pts2: [number, number][] = [p0, ...clean.slice(1, -1), p1];
    for (let i = 0; i + 1 < pts2.length; i++) used.push({ a: pts2[i], b: pts2[i + 1], from: A.base, to: B.base });
    routes.push({ key: l.key, from: l.from, to: l.to, pts: pts2.map(([x, y]) => [x, y, 0.02] as V3), vertical: false });
  }

  // Two links between the same pair, one each way: run them side by side.
  for (const r of routes) {
    if (r.vertical) continue;
    const back = routes.find((o) => o !== r && !o.vertical && o.from === r.to && o.to === r.from);
    if (!back) continue;
    r.pts = offsetRight(r.pts, 0.15);
  }

  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (const c of cells.values()) {
    bx0 = Math.min(bx0, c.x + c.geo.minX);
    by0 = Math.min(by0, c.y + c.geo.minY);
    bx1 = Math.max(bx1, c.x + c.geo.maxX);
    by1 = Math.max(by1, c.y + c.geo.maxY);
  }
  for (const z of zones) {
    bx0 = Math.min(bx0, z.x0);
    by0 = Math.min(by0, z.y0);
    bx1 = Math.max(bx1, z.x1);
    by1 = Math.max(by1, z.y1);
  }
  if (!Number.isFinite(bx0)) [bx0, by0, bx1, by1] = [-1, -1, 1, 1];
  return { cells, routes, zones, bounds: { x0: bx0, y0: by0, x1: bx1, y1: by1 } };
}

/** Shift a floor polyline to its right by d (corners move along both of their segments). */
export function offsetRight(pts: V3[], d: number): V3[] {
  if (pts.length < 2) return pts;
  const nrm = (a: V3, b: V3): [number, number] => {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l = Math.hypot(dx, dy) || 1;
    return [-dy / l, dx / l];
  };
  return pts.map((p, i) => {
    const n1 = i > 0 ? nrm(pts[i - 1], p) : null;
    const n2 = i < pts.length - 1 ? nrm(p, pts[i + 1]) : null;
    let sx = 0, sy = 0;
    if (n1 && n2) {
      const same = Math.abs(n1[0] - n2[0]) < 1e-6 && Math.abs(n1[1] - n2[1]) < 1e-6;
      sx = same ? n1[0] : n1[0] + n2[0];
      sy = same ? n1[1] : n1[1] + n2[1];
    } else {
      const n = (n1 ?? n2)!;
      sx = n[0];
      sy = n[1];
    }
    return [p[0] + sx * d, p[1] + sy * d, p[2]] as V3;
  });
}

/** Do two convex outlines overlap by more than `margin` pixels? */
function polysOverlap(a: P2[], b: P2[], margin: number): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const sep = (p: P2[], q: P2[]) => {
    for (let i = 0; i < p.length; i++) {
      const s = p[i];
      const e = p[(i + 1) % p.length];
      let nx = -(e[1] - s[1]);
      let ny = e[0] - s[0];
      const len = Math.hypot(nx, ny);
      if (len < 1e-9) continue;
      nx /= len;
      ny /= len;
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
      if (a1 - b0 < margin || b1 - a0 < margin) return true;
    }
    return false;
  };
  return !sep(a, b) && !sep(b, a);
}
