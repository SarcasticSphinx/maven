// One library object as a small still picture: the cozy 3D objects of the
// scenes, used as icons on the flat board (an "icon" item, sequence actors).
// Built by the same pipeline as a scene (layout, faces, shading), so a
// database here looks exactly like a database in a scene. Pure and cached.

import { buildFrame, monoMeasure } from "./frame";
import { f, makeView } from "./geom";
import { libVersion, lookup } from "./library";
import { opsToSvg } from "./render";
import { modelFrom, solve } from "./solve";

export type Still = { svg: string; w: number; h: number };

const cache = new Map<string, Still | null>();
let uid = 0;

/** Lucide icon body (paths) by name, or null. */
export type IconBody = (name: string) => string | null;

/**
 * The library object a word names ("database", "db", "hacker", "web server"),
 * drawn to fit `px` (its longer side), or null when the library has nothing
 * for that word.
 */
export function stillObject(name: string | undefined, px: number, icon: IconBody, color?: string): Still | null {
  const obj = lookup(name);
  if (!obj) return null;
  const key = `${libVersion}|${obj}|${Math.round(px)}|${color ?? ""}`;
  if (cache.has(key)) return cache.get(key)!;
  let out: Still | null = null;
  try {
    const m = modelFrom([{ type: "scene", id: "still", nodes: [{ id: "o", obj, label: "", ...(color ? { color } : {}) }] }]);
    const sol = solve(m, monoMeasure);
    const v = makeView(0);
    const fr = buildFrame(m, sol.layout, v, monoMeasure, new Map());
    const n = fr.nodes[0];
    if (n && n.ops.length) {
      const pts = [...n.hull, ...(n.shadow ?? [])];
      const x0 = Math.min(...pts.map((p) => p[0]));
      const x1 = Math.max(...pts.map((p) => p[0]));
      const y0 = Math.min(...pts.map((p) => p[1]));
      const y1 = Math.max(...pts.map((p) => p[1]));
      const pad = 3;
      const w0 = x1 - x0 + pad * 2;
      const h0 = y1 - y0 + pad * 2;
      const k = px / Math.max(w0, h0);
      const shadow = n.shadow ? `<path d="M${n.shadow.map((p) => `${f(p[0])} ${f(p[1])}`).join("L")}Z" fill="#1f1d1b" fill-opacity=".09"/>` : "";
      let face = "";
      const fc = n.face;
      if (fc && fc.icon) {
        const body = icon(fc.icon) ?? icon("box");
        const s = fc.iconPx;
        if (body)
          face = `<svg x="${f(fc.x - s / 2)}" y="${f(fc.y - s / 2)}" width="${f(s)}" height="${f(s)}" viewBox="0 0 24 24" fill="none" stroke="#1f1d1b" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
      }
      const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(x0 - pad)} ${f(y0 - pad)} ${f(w0)} ${f(h0)}" width="${f(w0 * k)}" height="${f(h0 * k)}" style="overflow:visible">` +
        `${shadow}${opsToSvg(n.ops, `st${++uid}`)}${face}</svg>`;
      out = { svg, w: w0 * k, h: h0 * k };
    }
  } catch {
    out = null;
  }
  if (cache.size > 300) cache.clear();
  cache.set(key, out);
  return out;
}
