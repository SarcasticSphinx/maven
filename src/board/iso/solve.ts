// Layout that holds up: try the natural spacing first, and only if a label or
// an object would cover another (from any of the four corners) open the
// spacing up a little and try again. Also decides how big the card is.

import { makeView } from "./geom";
import { buildFrame, monoMeasure, PILL_FS, type Frame, type Measure } from "./frame";
import { layoutScene, type Layout } from "./layout";
import { libVersion } from "./library";
import { emptyModel, mergeScene, type SceneIn, type SModel } from "./spec";

export type Solved = { model: SModel; layout: Layout; frame: Frame; gap: number; clean: boolean };

export const YAWS = [0, 90, 180, 270];

export function modelFrom(steps: SceneIn[]): SModel {
  const m = emptyModel();
  for (const s of steps) mergeScene(m, s);
  return m;
}

const cache = new Map<string, Solved>();

/** Extra room between two layers for a long label on the link between them. */
export function labelRoomFor(model: SModel, measure: Measure = monoMeasure) {
  const S = 40;
  const labelOf = new Map(model.links.map((l) => [`${l.from}>${l.to}`, l.label]));
  return (a: string, b: string) => {
    const t = labelOf.get(`${a}>${b}`);
    if (!t) return 0;
    const w = measure(t, PILL_FS) + 26;
    return Math.max(0, Math.min(0.9, (w * 0.5 - 1.5 * S) / S));
  };
}

export function solve(model: SModel, measure: Measure = monoMeasure): Solved {
  const mk = (measure as Measure & { key?: string }).key ?? (measure === monoMeasure ? "mono" : "custom");
  const key = `${libVersion}|${mk}|` + JSON.stringify(model, (k, v) => (k === "def" ? undefined : v));
  const hit = cache.get(key);
  if (hit) return hit;
  const labelRoom = labelRoomFor(model, measure);
  let best: Solved | null = null;
  let bestBad = Infinity;
  for (const gap of [1, 1.2, 1.45, 1.75, 2.1]) {
    const layout = layoutScene(model, { gap, labelRoom });
    let bad = 0;
    let frame0: Frame | null = null;
    for (const yaw of YAWS) {
      const f = buildFrame(model, layout, makeView(yaw), measure, new Map());
      if (yaw === 0) frame0 = f;
      // the resting view counts most; the turned views must stay readable too
      bad += (f.overlaps + f.nodeOverlaps * 2) * (yaw === 0 ? 3 : 1);
      if (yaw === 0 && bad > bestBad) break;
    }
    if (!frame0) continue;
    if (bad < bestBad) {
      bestBad = bad;
      best = { model, layout, frame: frame0, gap, clean: bad === 0 };
    }
    if (bad === 0) break;
  }
  const out = best!;
  if (cache.size > 24) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

export type CardSize = { w: number; h: number; top: number; bottom: number; side: number; infoW: number };

/** How big the card should be for this content (it only ever grows during a lesson). */
export function cardSize(s: Solved, opt: { maxW?: number; maxH?: number; minW?: number; minH?: number } = {}): CardSize {
  const maxW = opt.maxW ?? 820;
  const maxH = opt.maxH ?? 560;
  const minW = Math.min(maxW, opt.minW ?? 400);
  const minH = Math.min(maxH, opt.minH ?? 280);
  const m = s.model;
  const b = s.frame.bounds;
  const cw = b.x1 - b.x0;
  const ch = b.y1 - b.y0;
  const top = 16 + (m.title ? 22 : 0) + (m.metrics.length ? 50 : 0);
  const legend = m.legend && m.links.some((l) => l.flow);
  const bottom = 40 + (legend ? 0 : 0);
  const side = 22;
  const infoW = m.card ? 236 : 0;
  // natural size at 100%, with room for the info card beside the picture
  const w = Math.min(maxW, Math.max(minW, cw + side * 2 + infoW));
  const h = Math.min(maxH, Math.max(minH, ch + top + bottom, m.card ? 70 + m.card.rows.length * 19 + top : 0));
  return { w: Math.round(w), h: Math.round(h), top, bottom, side, infoW };
}
