// Shape templates for the board, Excalidraw style.
//
// Every shape is generated at the origin for a given size and kept in an LRU
// cache, so a box the model asks for is a lookup plus a translate, never a
// fresh computation. Common sizes are pre-generated while the board is idle.
// Sizes are rounded to 4 px and each size has three hand-drawn variants, so
// boxes still look hand-made rather than stamped.

import rough from "roughjs";
import type { Drawable, Options } from "roughjs/bin/core";

export const INK = "#1e1e1e";

// Open Color, the palette Excalidraw sketches use.
export const FILLS: Record<string, string> = {
  blue: "#a5d8ff",
  green: "#b2f2bb",
  yellow: "#ffec99",
  violet: "#d0bfff",
  red: "#ffc9c9",
  orange: "#ffd8a8",
  cyan: "#99e9f2",
  gray: "#dee2e6",
  white: "#ffffff",
};
export const STROKES: Record<string, string> = {
  blue: "#1971c2",
  green: "#2f9e44",
  yellow: "#f08c00",
  violet: "#6741d9",
  red: "#e03131",
  orange: "#e8590c",
  cyan: "#0c8599",
  gray: "#495057",
  black: INK,
};
export const CYCLE = ["blue", "green", "yellow", "violet", "red", "orange", "cyan"];

export const SHAPES = ["rect", "ellipse", "diamond", "triangle", "hexagon", "parallelogram", "cylinder", "cloud", "document", "person", "note"] as const;
export type Shape = (typeof SHAPES)[number];
export const isShape = (s: unknown): s is Shape => typeof s === "string" && (SHAPES as readonly string[]).includes(s);

/** How an arrow meets the outline: true ellipse, diamond, or bounding box. */
export function outlineKind(shape: Shape): "ellipse" | "diamond" | "rect" {
  return shape === "ellipse" || shape === "cloud" ? "ellipse" : shape === "diamond" ? "diamond" : "rect";
}

const gen = rough.generator();
const cache = new Map<string, Drawable[]>();
const LIMIT = 400;
export const cacheStats = { hits: 0, misses: 0 };

const seedOf = (s: string) => {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 2_000_000) + 1;
};

/** How a shape is filled. Solid is the calm default; the textured styles are
 *  for when texture means something (danger, "unknown", a second group…). */
export const FILL_STYLES = ["solid", "hachure", "cross", "dots", "zigzag", "none"] as const;
export type FillStyle = (typeof FILL_STYLES)[number];
export const fillStyleOf = (s: unknown): FillStyle => (FILL_STYLES as readonly string[]).includes(s as string) ? (s as FillStyle) : "solid";
const ROUGH_FILL: Record<FillStyle, string> = { solid: "solid", hachure: "hachure", cross: "cross-hatch", dots: "dots", zigzag: "zigzag", none: "solid" };

function base(seed: number, fill?: string, style: FillStyle = "solid"): Options {
  return {
    seed,
    roughness: 1,
    bowing: 1,
    strokeWidth: 1.8,
    stroke: INK,
    ...(fill && style !== "none"
      ? { fill, fillStyle: ROUGH_FILL[style], hachureGap: style === "dots" ? 7 : 5.5, fillWeight: style === "dots" ? 1.6 : 1.3, hachureAngle: -41 }
      : {}),
  };
}

function roundedRect(w: number, h: number, r = Math.min(14, w / 4, h / 4)): string {
  return `M ${r} 0 L ${w - r} 0 Q ${w} 0 ${w} ${r} L ${w} ${h - r} Q ${w} ${h} ${w - r} ${h} L ${r} ${h} Q 0 ${h} 0 ${h - r} L 0 ${r} Q 0 0 ${r} 0 Z`;
}

function cloudPath(w: number, h: number): string {
  const n = 9;
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    return [w / 2 + (w / 2 - 6) * Math.cos(a), h / 2 + (h / 2 - 5) * Math.sin(a)];
  });
  let d = `M ${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i <= n; i++) {
    const [x, y] = pts[i % n];
    const [px, py] = pts[i - 1];
    const r = Math.hypot(x - px, y - py) * 0.62;
    d += ` A ${r.toFixed(1)} ${r.toFixed(1)} 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d + " Z";
}

function build(shape: Shape, w: number, h: number, fill: string | undefined, seed: number, style: FillStyle): Drawable[] {
  const o = base(seed, fill, shape === "note" ? "solid" : style);
  switch (shape) {
    case "ellipse":
      return [gen.ellipse(w / 2, h / 2, w, h, o)];
    case "diamond":
      return [gen.polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], o)];
    case "triangle":
      return [gen.polygon([[w / 2, 0], [w, h], [0, h]], o)];
    case "hexagon":
      return [gen.polygon([[w * 0.16, 0], [w * 0.84, 0], [w, h / 2], [w * 0.84, h], [w * 0.16, h], [0, h / 2]], o)];
    case "parallelogram":
      return [gen.polygon([[w * 0.14, 0], [w, 0], [w * 0.86, h], [0, h]], o)];
    case "cylinder": {
      const e = Math.min(18, h * 0.32);
      const body = `M 0 ${e / 2} L 0 ${h - e / 2} A ${w / 2} ${e / 2} 0 0 0 ${w} ${h - e / 2} L ${w} ${e / 2}`;
      return [gen.path(body + ` A ${w / 2} ${e / 2} 0 0 0 0 ${e / 2} Z`, o), gen.ellipse(w / 2, e / 2, w, e, { ...o, seed: seed + 1 })];
    }
    case "cloud":
      return [gen.path(cloudPath(w, h), o)];
    case "document": {
      const wv = Math.min(10, h * 0.18);
      return [gen.path(`M 0 0 L ${w} 0 L ${w} ${h - wv} Q ${w * 0.75} ${h - wv * 2.4} ${w / 2} ${h - wv} T 0 ${h - wv} Z`, o)];
    }
    case "person": {
      const cx = w / 2;
      const s = { ...base(seed), strokeWidth: 2 };
      return [
        gen.circle(cx, 11, 20, s),
        gen.line(cx, 21, cx, 40, { ...s, seed: seed + 1 }),
        gen.line(cx - 15, 28, cx + 15, 28, { ...s, seed: seed + 2 }),
        gen.line(cx, 40, cx - 12, 54, { ...s, seed: seed + 3 }),
        gen.line(cx, 40, cx + 12, 54, { ...s, seed: seed + 4 }),
      ];
    }
    case "note":
      return [gen.path(`M 0 0 L ${w} 0 L ${w} ${h - 14} L ${w - 14} ${h} L 0 ${h} Z`, o), gen.line(w - 14, h, w - 12, h - 12, { ...base(seed + 1), strokeWidth: 1.4 })];
    default:
      return [gen.path(roundedRect(w, h), o)];
  }
}

/** Drawables for a shape at the origin, from cache when possible. */
export function shapeDrawables(shape: Shape, w: number, h: number, fill: string | undefined, variant: number, style: FillStyle = "solid"): Drawable[] {
  const rw = Math.max(8, Math.round(w / 4) * 4);
  const rh = Math.max(8, Math.round(h / 4) * 4);
  const key = `${shape}|${rw}|${rh}|${fill ?? "-"}|${style}|${variant % 3}`;
  const hit = cache.get(key);
  if (hit) {
    cacheStats.hits++;
    cache.delete(key); // refresh LRU position
    cache.set(key, hit);
    return scale(hit, w / rw, h / rh);
  }
  cacheStats.misses++;
  const d = build(shape, rw, rh, fill, seedOf(key), style);
  cache.set(key, d);
  if (cache.size > LIMIT) cache.delete(cache.keys().next().value!);
  return scale(d, w / rw, h / rh);
}

// Exact sizes differ from the cached (rounded) size by under 2 px; stretch to fit.
function scale(ds: Drawable[], sx: number, sy: number): Drawable[] {
  if (Math.abs(sx - 1) < 0.001 && Math.abs(sy - 1) < 0.001) return ds;
  return ds.map((d) => ({
    ...d,
    sets: d.sets.map((set) => ({
      ...set,
      ops: set.ops.map((op) => ({ ...op, data: op.data.map((v, i) => (i % 2 === 0 ? v * sx : v * sy)) })),
    })),
  }));
}

/** Pre-generate common sizes while the board is idle. */
export function prewarm() {
  const jobs: [Shape, number, number, string][] = [];
  for (const shape of ["rect", "ellipse", "diamond"] as Shape[])
    for (let w = 100; w <= 240; w += 20)
      for (const h of [44, 48, 52, 68])
        for (const c of ["blue", "green", "yellow", "violet"]) jobs.push([shape, w, h, FILLS[c]]);
  const idle = (cb: () => void) => ("requestIdleCallback" in window ? (window as any).requestIdleCallback(cb) : setTimeout(cb, 30));
  const run = () => {
    const t = performance.now();
    while (jobs.length && performance.now() - t < 8) {
      const [s, w, h, f] = jobs.pop()!;
      shapeDrawables(s, w, h, f, 0);
    }
    if (jobs.length) idle(run);
  };
  idle(run);
}

/** Padding inside a shape so its label sits in the drawable area. */
export const SHAPE_PADDING: Record<Shape, string> = {
  rect: "12px 18px",
  ellipse: "16px 30px",
  diamond: "24px 46px",
  triangle: "34px 34px 12px",
  hexagon: "14px 34px",
  parallelogram: "12px 34px",
  cylinder: "26px 18px 14px",
  cloud: "24px 36px",
  document: "12px 18px 24px",
  person: "60px 4px 2px",
  note: "14px 18px 18px",
};
