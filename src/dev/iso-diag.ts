// Dev only: what exactly overlaps in a fuzz scene's front view.
import { makeView } from "../board/iso/geom";
import { buildFrame, monoMeasure } from "../board/iso/frame";
import { rectHitsPoly } from "../board/iso/labels";
import { modelFrom, solve } from "../board/iso/solve";
import { randomLesson, randomScene } from "./iso-fuzz";

const proc = (globalThis as unknown as { process: { argv: string[] } }).process;
const seeds = proc.argv.slice(2);
const kinds: Record<string, number> = {};
for (const sd of seeds) {
  const [kind, num] = sd.split(":");
  const m = modelFrom(kind === "lesson" ? randomLesson(Number(num)) : randomScene(Number(num)));
  const s = solve(m, monoMeasure);
  for (const yaw of [0, 90, 180, 270]) {
    const f = buildFrame(m, s.layout, makeView(yaw), monoMeasure, new Map());
    const P = f.pills;
    const out: string[] = [];
    const area = (a: any, b: any) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    for (let i = 0; i < P.length; i++)
      for (let j = i + 1; j < P.length; j++)
        if (area(P[i].rect, P[j].rect) > 1) {
          const k = `pill-pill ${P[i].kind}/${P[j].kind}`;
          kinds[k] = (kinds[k] ?? 0) + 1;
          out.push(`${k} ${P[i].key}|${P[j].key}`);
        }
    for (const p of P) {
      const r = p.rect;
      for (const n of f.nodes) {
        const own = p.node === n.id;
        const rr = own ? { x: r.x + 4, y: r.y + 3, w: r.w - 8, h: r.h - 6 } : { x: r.x + 2, y: r.y + 2, w: r.w - 4, h: r.h - 4 };
        if (rectHitsPoly(rr, n.hull)) {
          const k = `pill-object ${p.kind}${own ? " (own)" : ""} on ${n.node.obj || "block"}`;
          kinds[k] = (kinds[k] ?? 0) + 1;
          out.push(`${k} ${p.key}`);
        }
      }
      for (const n of f.nodes) if (n.face && !n.face.iconOnly) {
        const fx = { x: n.face.x - n.face.w / 2 - 1, y: n.face.y - n.face.h / 2 - 1, w: n.face.w + 2, h: n.face.h + 2 };
        if (area(r, fx) > 1) { const k = `pill-face ${p.kind}`; kinds[k] = (kinds[k] ?? 0) + 1; out.push(`${k} ${p.key} on ${n.id}`); }
      }
    }
    if (f.nodeOverlaps) {
      const k = `object-object`;
      kinds[k] = (kinds[k] ?? 0) + f.nodeOverlaps;
      out.push(`objects x${f.nodeOverlaps}: ${f.nodes.map((n) => n.node.obj + (n.node.on ? "^" : "")).join(",")}`);
    }
    if (out.length && seeds.length <= 6) console.log(`${sd}@${yaw} gap ${s.gap}:`, out.slice(0, 8).join(" ; "));
  }
}
console.log(JSON.stringify(kinds, null, 1));
