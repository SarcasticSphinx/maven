// Shapes for the board: clean, rounded and cozy, in the same family as the
// objects of the 3D scenes. Each shape is an outline (drawn by the pen), a
// pastel fill and a soft offset shadow, so a box reads like a little card
// sitting on the board. Paths are built at the origin and cached by size.

export const INK = "#1f1d1b";
export const PAPER = "#fffdf8";
/** Hairlines inside cards (table rows, lifelines). */
export const RULE = "#ddd3c4";

/** Pastel fills: the tops of the scene palette. */
export const FILLS: Record<string, string> = {
  blue: "#d8e5f8",
  green: "#d9eecb",
  yellow: "#fbe4a6",
  violet: "#e3d9f6",
  red: "#f8cfc9",
  orange: "#f9d3b4",
  cyan: "#cdecea",
  teal: "#cdecea",
  pink: "#f9d6e4",
  gray: "#ebe6de",
  white: PAPER,
};
/** Lines and coloured words: deeper tones of the same colours. */
export const STROKES: Record<string, string> = {
  blue: "#3d6bb3",
  green: "#3e8a4f",
  yellow: "#b8801c",
  violet: "#6a55b5",
  red: "#c4473b",
  orange: "#c76a2c",
  cyan: "#2b8580",
  teal: "#2b8580",
  pink: "#b8507a",
  gray: "#6f685f",
  black: INK,
};
export const CYCLE = ["blue", "yellow", "violet", "green", "orange", "cyan", "red"];

export const SHAPES = ["rect", "ellipse", "diamond", "triangle", "hexagon", "parallelogram", "cylinder", "cloud", "document", "person", "note"] as const;
export type Shape = (typeof SHAPES)[number];
export const isShape = (s: unknown): s is Shape => typeof s === "string" && (SHAPES as readonly string[]).includes(s);

/** How an arrow meets the outline: true ellipse, diamond, or bounding box. */
export function outlineKind(shape: Shape): "ellipse" | "diamond" | "rect" {
  return shape === "ellipse" || shape === "cloud" ? "ellipse" : shape === "diamond" ? "diamond" : "rect";
}

/** How a shape is filled. Solid is the calm default; a texture is for when it
 *  means something (hachure = untrusted, cross = blocked, dots = unknown). */
export const FILL_STYLES = ["solid", "hachure", "cross", "dots", "zigzag", "none"] as const;
export type FillStyle = (typeof FILL_STYLES)[number];
export const fillStyleOf = (s: unknown): FillStyle => ((FILL_STYLES as readonly string[]).includes(s as string) ? (s as FillStyle) : "solid");

/** Texture patterns laid over a pastel fill (ids `bp-<style>`), for one SVG's <defs>. */
export const PATTERN_DEFS =
  `<pattern id="bp-hachure" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><path d="M0 0V7" stroke="${INK}" stroke-opacity=".22" stroke-width="1.4"/></pattern>` +
  `<pattern id="bp-zigzag" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><path d="M0 0V7" stroke="${INK}" stroke-opacity=".22" stroke-width="1.4"/></pattern>` +
  `<pattern id="bp-cross" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V8M0 0H8" stroke="${INK}" stroke-opacity=".2" stroke-width="1.3"/></pattern>` +
  `<pattern id="bp-dots" width="8" height="8" patternUnits="userSpaceOnUse"><circle cx="4" cy="4" r="1.3" fill="${INK}" fill-opacity=".28"/></pattern>`;

const n1 = (v: number) => (Math.round(v * 10) / 10).toString();
type Pt = [number, number];

/** A closed polygon with rounded corners. */
export function roundPoly(pts: Pt[], r: number): string {
  const n = pts.length;
  let d = "";
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const a0 = pts[(i - 1 + n) % n];
    const b0 = pts[(i + 1) % n];
    const l1 = Math.hypot(a0[0] - p[0], a0[1] - p[1]) || 1;
    const l2 = Math.hypot(b0[0] - p[0], b0[1] - p[1]) || 1;
    const k = Math.min(r, l1 / 2, l2 / 2);
    const a: Pt = [p[0] + ((a0[0] - p[0]) / l1) * k, p[1] + ((a0[1] - p[1]) / l1) * k];
    const b: Pt = [p[0] + ((b0[0] - p[0]) / l2) * k, p[1] + ((b0[1] - p[1]) / l2) * k];
    d += `${i === 0 ? "M" : "L"}${n1(a[0])} ${n1(a[1])}Q${n1(p[0])} ${n1(p[1])} ${n1(b[0])} ${n1(b[1])}`;
  }
  return d + "Z";
}

/** A rounded rectangle at (x, y). */
export function roundRect(x: number, y: number, w: number, h: number, r: number): string {
  return roundPoly(
    [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ],
    Math.min(r, w / 2, h / 2),
  );
}

function cloudPath(w: number, h: number): string {
  const n = 9;
  const pts = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    return [w / 2 + (w / 2 - 6) * Math.cos(a), h / 2 + (h / 2 - 5) * Math.sin(a)];
  });
  let d = `M${n1(pts[0][0])} ${n1(pts[0][1])}`;
  for (let i = 1; i <= n; i++) {
    const [x, y] = pts[i % n];
    const [px, py] = pts[i - 1];
    const r = Math.hypot(x - px, y - py) * 0.62;
    d += `A${n1(r)} ${n1(r)} 0 0 1 ${n1(x)} ${n1(y)}`;
  }
  return d + "Z";
}

/** A shape at the origin: its outline (also its fill and shadow) and any inner lines. */
export type ShapeArt = { outline: string; details: string[]; shadow: boolean };

const cache = new Map<string, ShapeArt>();

function build(shape: Shape, w: number, h: number): ShapeArt {
  const r = Math.min(12, w / 4, h / 4);
  switch (shape) {
    case "ellipse":
      return { outline: `M0 ${n1(h / 2)}A${n1(w / 2)} ${n1(h / 2)} 0 1 0 ${n1(w)} ${n1(h / 2)}A${n1(w / 2)} ${n1(h / 2)} 0 1 0 0 ${n1(h / 2)}Z`, details: [], shadow: true };
    case "diamond":
      return { outline: roundPoly([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], 9), details: [], shadow: true };
    case "triangle":
      return { outline: roundPoly([[w / 2, 0], [w, h], [0, h]], 9), details: [], shadow: true };
    case "hexagon":
      return { outline: roundPoly([[w * 0.16, 0], [w * 0.84, 0], [w, h / 2], [w * 0.84, h], [w * 0.16, h], [0, h / 2]], 7), details: [], shadow: true };
    case "parallelogram":
      return { outline: roundPoly([[w * 0.14, 0], [w, 0], [w * 0.86, h], [0, h]], 8), details: [], shadow: true };
    case "cylinder": {
      const e = Math.min(18, h * 0.32);
      const top = e / 2;
      const outline = `M0 ${n1(top)}L0 ${n1(h - top)}A${n1(w / 2)} ${n1(top)} 0 0 0 ${n1(w)} ${n1(h - top)}L${n1(w)} ${n1(top)}A${n1(w / 2)} ${n1(top)} 0 0 0 0 ${n1(top)}Z`;
      // the near rim of the lid
      return { outline, details: [`M0 ${n1(top)}A${n1(w / 2)} ${n1(top)} 0 0 0 ${n1(w)} ${n1(top)}`], shadow: true };
    }
    case "cloud":
      return { outline: cloudPath(w, h), details: [], shadow: true };
    case "document": {
      const wv = Math.min(10, h * 0.18);
      return {
        outline: `M${n1(r)} 0L${n1(w - r)} 0Q${n1(w)} 0 ${n1(w)} ${n1(r)}L${n1(w)} ${n1(h - wv)}Q${n1(w * 0.75)} ${n1(h - wv * 2.4)} ${n1(w / 2)} ${n1(h - wv)}T0 ${n1(h - wv)}L0 ${n1(r)}Q0 0 ${n1(r)} 0Z`,
        details: [],
        shadow: true,
      };
    }
    case "person": {
      // a head and rounded shoulders above the name
      const cx = w / 2;
      const head = `M${n1(cx - 11)} 13A11 11 0 1 0 ${n1(cx + 11)} 13A11 11 0 1 0 ${n1(cx - 11)} 13Z`;
      const body = `M${n1(cx - 21)} 54Q${n1(cx - 21)} 29 ${n1(cx)} 29Q${n1(cx + 21)} 29 ${n1(cx + 21)} 54Z`;
      return { outline: head + body, details: [], shadow: false };
    }
    case "note": {
      const fold = 14;
      return { outline: roundPoly([[0, 0], [w, 0], [w, h - fold], [w - fold, h], [0, h]], 5), details: [`M${n1(w - fold)} ${n1(h - 1)}L${n1(w - fold + 1)} ${n1(h - fold + 1)}L${n1(w - 1)} ${n1(h - fold)}`], shadow: true };
    }
    default:
      return { outline: roundRect(0, 0, w, h, r), details: [], shadow: true };
  }
}

/** A shape's outline and inner lines at this size, from the cache when possible. */
export function shapeArt(shape: Shape, w: number, h: number): ShapeArt {
  const key = `${shape}|${Math.round(w)}|${Math.round(h)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const art = build(shape, Math.max(8, w), Math.max(8, h));
  cache.set(key, art);
  if (cache.size > 400) cache.delete(cache.keys().next().value!);
  return art;
}

/** Padding inside a shape so its label sits in the drawable area. */
export const SHAPE_PADDING: Record<Shape, string> = {
  rect: "12px 18px",
  ellipse: "16px 30px",
  diamond: "24px 46px",
  triangle: "34px 34px 12px",
  hexagon: "14px 34px",
  parallelogram: "12px 34px",
  cylinder: "24px 18px 14px",
  cloud: "24px 36px",
  document: "12px 18px 24px",
  person: "62px 4px 2px",
  note: "14px 18px 18px",
};
