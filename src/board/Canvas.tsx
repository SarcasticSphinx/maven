// The teaching board: an Excalidraw-style whiteboard that is drawn live.
//
// * White canvas, dot grid that pans and zooms with the drawing.
// * Nodes are placed in 2D, diagram-style, and never move once placed.
// * Everything is drawn on one pen timeline (see pen.ts): outlines traced,
//   hatching sketched, labels hand-written glyph by glyph, arrows shaft first
//   then head. Each item keeps its own SVG group, so a new step never redraws
//   (or interrupts) what is already on the board.
// * Shapes come from a cached template library (shapes.ts).
// * When the drawing outgrows the board, the board window grows; text is never
//   shrunk. Past the screen's size the view follows the newest drawing.

import { toPng } from "html-to-image";
import katex from "katex";
import rough from "roughjs";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardItem } from "../lib/api";
import { Pen, drawGroup, fadeIn, finishAll, fontReady, labelWidth, makeTip, reveal, revealIn, stroke, writeHtml, writeLabel } from "./pen";
import { CYCLE, FILLS, INK, SHAPE_PADDING, STROKES, fillStyleOf, isShape, outlineKind, prewarm, shapeDrawables, type Shape } from "./shapes";
import { findIcon } from "./icons";
import type { Model3D } from "./model3d";
import "./iso/iso.css";
import { iconMarkup } from "./iso/lucide";
import { canvasMeasure, mountScene, type SceneHandle } from "./iso/render";
import { cardSize, modelFrom, solve } from "./iso/solve";
import { describe as describeScene, type SceneIn } from "./iso/spec";

const NODE_TYPES = new Set(["write", "formula", "box", "graph", "table", "icon", "code", "sequence", "model3d", "scene"]);
/** The steps a scene has received so far (each step is the item as the lesson sent it). */
const sceneSteps = (it: BoardItem): SceneIn[] => (Array.isArray(it.history) && it.history.length ? (it.history as SceneIn[]) : [it as unknown as SceneIn]);
// Panels: a board can hold several "whiteboards" side by side, joined by wires.
const FRAME_W = 440;
const FRAME_GAP = 170;
const FRAME_TOP = 60;
const DECOR_TYPES = new Set(["circle", "arrow", "underline", "cross_out", "highlight", "check", "mark", "group", "focus3d"]);

// Layout, in board units (1 unit = 1 px at 100% zoom).
const WIDTH = 600; // preferred content width before wrapping to a new row
const GAP_X = 66;
const GAP_Y = 54;
const MARGIN = 16;
const PAD = 26; // space kept around the drawing inside the board
const MIN_ZOOM = 0.3;
const MAX_ZOOM = 2.5;
const SVG = "http://www.w3.org/2000/svg";

type Rect = { x: number; y: number; w: number; h: number };
type View = { x: number; y: number; z: number };

export type CanvasHandle = {
  add: (items: BoardItem[]) => void;
  clear: () => void;
  set: (items: BoardItem[]) => void;
  items: () => BoardItem[];
  summary: () => string;
  element: () => HTMLDivElement | null;
  snapshot: () => Promise<string | undefined>;
};

let autoId = 0;
const hash = (s: string) => {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};
const overlaps = (a: Rect, b: Rect, m = MARGIN) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;
const shapeOf = (it: BoardItem): Shape => (isShape(it.shape) ? it.shape : "rect");

export const Canvas = forwardRef<CanvasHandle, { onGrow?: (width: number, height: number) => void; onAsk?: (item: BoardItem) => void }>(function Canvas({ onGrow, onAsk }, ref) {
  const [items, setItems] = useState<BoardItem[]>([]);
  const itemsRef = useRef<BoardItem[]>([]);
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const back = useRef<SVGSVGElement>(null);
  const frames = useRef<SVGSVGElement>(null);
  const region = useRef(new Map<string, string>()); // node id -> frame id ("" = free)
  const seqDone = useRef(new Map<string, number>()); // sequence id -> parts already drawn
  const front = useRef<SVGSVGElement>(null);
  const nodeEls = useRef(new Map<string, HTMLElement>());
  const pos = useRef(new Map<string, Rect>());
  const order = useRef<string[]>([]);
  const flowLast = useRef<string | null>(null);
  const groups = useRef(new Map<string, { g: SVGGElement; key: string }>());
  const decorBox = useRef(new Map<string, Rect>()); // extents of arrows, frames, marks
  const drawn = useRef(new Set<string>()); // drawn (animated) once
  const started3d = useRef(new Set<string>()); // 3D scenes already told to start
  const written = useRef(new Set<string>()); // text hand-written once
  const restored = useRef(new Set<string>()); // restored boards: write at once, no animation
  const inks = useRef(new Map<string, SVGGElement>()); // the hand-written letters, kept
  const pen = useRef(new Pen());
  const view = useRef<View>({ x: 0, y: 0, z: 1 });
  const manual = useRef(false);
  const [zoomPct, setZoomPct] = useState(100);
  const growRef = useRef(onGrow);
  growRef.current = onGrow;

  const commit = (next: BoardItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };

  const wipe = () => {
    for (const { g } of groups.current.values()) g.remove();
    groups.current.clear();
    decorBox.current.clear();
    back.current?.replaceChildren();
    frames.current?.replaceChildren();
    front.current?.replaceChildren();
    region.current.clear();
    seqDone.current.clear();
    if (front.current) pen.current.tip = makeTip(front.current);
    pos.current.clear();
    order.current = [];
    flowLast.current = null;
    flowMap.current.clear();
    drawn.current.clear();
    started3d.current.clear();
    written.current.clear();
    restored.current.clear();
    inks.current.clear();
    pen.current.reset();
    manual.current = false;
    view.current = { x: 0, y: 0, z: 1 };
    applyView(false);
  };

  useImperativeHandle(ref, () => ({
    add(newItems) {
      let next = [...itemsRef.current];
      for (const raw of newItems) {
        if (!raw || typeof raw !== "object" || !raw.type) continue;
        if (raw.type === "clear") {
          next = [];
          wipe();
          continue;
        }
        if (!NODE_TYPES.has(raw.type) && !DECOR_TYPES.has(raw.type) && raw.type !== "frame") continue;
        const item = { ...raw, id: raw.id || `auto${++autoId}` };
        const at = next.findIndex((n) => n.id === item.id && NODE_TYPES.has(n.type) && NODE_TYPES.has(item.type));
        if (item.type === "scene") {
          // A scene keeps every step it was sent; the scene itself works out what changed.
          const step = { ...raw } as BoardItem;
          delete step.history;
          if (at >= 0 && next[at].type === "scene") {
            const was = next[at];
            next[at] = { ...was, text: item.text ?? was.text, history: [...sceneSteps(was), step], x: was.x, y: was.y };
          } else if (at >= 0) next[at] = { ...item, history: [step] };
          else next.push({ ...item, history: [step] });
          continue;
        }
        if (at >= 0 && item.type === "model3d" && next[at].type === "model3d") {
          // A 3D scene sent again adds to it: keep what was there (caption,
          // earlier parts and links) and append the new ones. Nothing restarts.
          const was = next[at];
          const ids = new Set((was.objects ?? []).map((o) => o.id).filter(Boolean));
          next[at] = {
            ...was,
            ...item,
            text: item.text ?? was.text,
            objects: [...(was.objects ?? []), ...(item.objects ?? []).filter((o) => !o.id || !ids.has(o.id))],
            links: [...(was.links ?? []), ...(item.links ?? [])],
            x: was.x,
            y: was.y,
          };
          continue;
        }
        if (at >= 0) {
          const old = pos.current.get(item.id!);
          if (old) Object.assign(item, { x: old.x, y: old.y });
          // Rewritten: draw and write it again.
          drawn.current.delete(item.id!);
          written.current.delete(item.id!);
          inks.current.get(item.id!)?.remove();
          inks.current.delete(item.id!);
          next[at] = item;
        } else next.push(item);
      }
      commit(next);
    },
    clear() {
      wipe();
      commit([]);
    },
    set(list) {
      wipe();
      drawn.current = new Set(list.map((i) => i.id!));
      restored.current = new Set(list.map((i) => i.id!));
      commit(list.map((i) => ({ ...i })));
    },
    items: () => itemsRef.current,
    summary() {
      return itemsRef.current
        .map((i) => {
          if (i.type === "arrow") return `${i.id}: arrow ${i.from} -> ${i.to}${i.text ? ` (${i.text})` : ""}`;
          if (i.type === "group") return `${i.id}: group of ${(i.targets ?? []).join(", ")}${i.text ? ` "${i.text}"` : ""}`;
          if (i.type === "frame") return `${i.id}: panel "${i.text ?? ""}"`;
          if (i.type === "sequence") return `${i.id}: sequence diagram ${i.text ? `"${i.text}" ` : ""}(${(i.steps ?? []).map((st) => st.note ?? `${st.from}->${st.to}: ${st.text ?? ""}`).join("; ")})`;
          if (i.type === "model3d") return `${i.id}: 3D model "${i.text ?? ""}" (${(i.objects ?? []).map((o) => o.label ?? o.shape).join(", ")})`;
          if (i.type === "scene") return `${i.id}: ${describeScene(modelFrom(sceneSteps(i)))}`;
          if (i.type === "code") return `${i.id}: code ${i.lang ?? ""} "${(i.text ?? "").split("\n")[0]}…"`;
          if (i.type === "icon") return `${i.id}: icon ${i.icon ?? ""} "${i.text ?? ""}"${i.in ? ` in ${i.in}` : ""}`;
          if (DECOR_TYPES.has(i.type)) return `${i.id}: ${i.type} on ${i.target}`;
          const label = i.text ?? i.latex ?? i.rows?.map((r) => r.join(" | ")).join(" / ") ?? i.type;
          return `${i.id}: ${i.type}${i.shape ? ` (${i.shape})` : ""} "${label}"`;
        })
        .join("; ");
    },
    element: () => world.current,
    async snapshot() {
      const w = world.current;
      const box = contentBox();
      if (!w || !box) return undefined;
      return toPng(w, {
        width: Math.ceil(box.w),
        height: Math.ceil(box.h),
        pixelRatio: 2,
        backgroundColor: "#ffffff",
        filter: (n) => !(n instanceof HTMLElement && n.classList.contains("dots")),
        style: { transform: `translate(${-box.x}px, ${-box.y}px)`, transition: "none" },
      });
    },
  }));

  // ------------------------------------------------------------ view

  const applyView = (animate: boolean) => {
    const w = world.current;
    if (!w) return;
    const { x, y, z } = view.current;
    w.style.transition = animate ? "transform 460ms cubic-bezier(.2,.75,.2,1)" : "none";
    w.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
    setZoomPct(Math.round(z * 100));
  };

  const contentBox = (): Rect | null => {
    if (!pos.current.size) return null;
    const rects = [...pos.current.values(), ...decorBox.current.values()];
    const x0 = Math.min(...rects.map((r) => r.x)) - PAD;
    const y0 = Math.min(...rects.map((r) => r.y)) - PAD;
    const x1 = Math.max(...rects.map((r) => r.x + r.w)) + PAD;
    const y1 = Math.max(...rects.map((r) => r.y + r.h)) + PAD;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };

  /** Centre the drawing at its current zoom (100% unless you zoomed); never shrink it. */
  const fit = (animate = true) => {
    const vp = viewport.current;
    const box = contentBox();
    if (!vp || !box) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const z = manual.current ? view.current.z : 1;
    let x = (vw - box.w * z) / 2 - box.x * z;
    let y = (vh - box.h * z) / 2 - box.y * z;
    const newest = pos.current.get(order.current[order.current.length - 1] ?? "");
    if (box.w * z > vw && newest) x = Math.min(-box.x * z, Math.max(vw - (box.x + box.w) * z, vw / 2 - (newest.x + newest.w / 2) * z));
    if (box.h * z > vh && newest) y = Math.min(-box.y * z, Math.max(vh - (box.y + box.h) * z, vh - (newest.y + newest.h + PAD) * z));
    view.current = { x, y, z };
    applyView(animate);
  };

  /** Ask for a bigger board when the drawing no longer fits at 100%. */
  const growIfNeeded = () => {
    const vp = viewport.current;
    const box = contentBox();
    if (!vp || !box || manual.current) return;
    const dw = Math.max(0, box.w - vp.clientWidth);
    const dh = Math.max(0, box.h - vp.clientHeight);
    const card = vp.closest(".card")?.getBoundingClientRect();
    const [cw, ch] = card ? [card.width, card.height] : [window.innerWidth, window.innerHeight];
    if (dw > 2 || dh > 2) growRef.current?.(cw + dw + 8, ch + dh + 8);
  };

  useEffect(() => {
    const vp = viewport.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest(".canvas-tools")) return;
      e.preventDefault();
      manual.current = true;
      const v = view.current;
      if (e.ctrlKey || e.metaKey) {
        const r = vp.getBoundingClientRect();
        const px = e.clientX - r.left;
        const py = e.clientY - r.top;
        const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.z * Math.exp(-e.deltaY * 0.01)));
        view.current = { x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z), z };
      } else view.current = { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
      applyView(false);
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onWheel);
  }, []);

  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || t.closest(".node") || t.closest(".canvas-tools")) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.current.x, vy: view.current.y };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    viewport.current?.classList.add("panning");
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    manual.current = true;
    view.current = { ...view.current, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y };
    applyView(false);
  };
  const onPointerUp = () => {
    drag.current = null;
    viewport.current?.classList.remove("panning");
  };
  const zoomBy = (f: number) => {
    const vp = viewport.current;
    if (!vp) return;
    manual.current = true;
    const v = view.current;
    const px = vp.clientWidth / 2;
    const py = vp.clientHeight / 2;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.z * f));
    view.current = { x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z), z };
    applyView(true);
  };

  // ------------------------------------------------------------ layout

  const arrows = () => itemsRef.current.filter((i) => i.type === "arrow" && i.from && i.to);
  const resolve = (key?: string): string | null => {
    if (!key) return null;
    if (pos.current.has(key)) return key;
    const hit = itemsRef.current.find((i) => NODE_TYPES.has(i.type) && pos.current.has(i.id!) && (i.text ?? i.latex ?? "").includes(key));
    return hit?.id ?? null;
  };
  // The region being laid out: the free board, or one panel's column.
  type Region = { key: string; x0: number; w: number; y0: number };
  const R = useRef<Region>({ key: "", x0: 0, w: WIDTH, y0: 0 });
  const frameIds = () => itemsRef.current.filter((i) => i.type === "frame").map((i) => i.id!);
  const regionFor = (it: BoardItem): Region => {
    const k = it.in ? frameIds().indexOf(it.in) : -1;
    if (k < 0) return { key: "", x0: 0, w: Math.max(WIDTH, frameIds().length * (FRAME_W + FRAME_GAP) - FRAME_GAP), y0: 0 };
    return { key: it.in!, x0: k * (FRAME_W + FRAME_GAP), w: FRAME_W, y0: FRAME_TOP };
  };
  const inRegion = (id: string) => (region.current.get(id) ?? "") === R.current.key;
  const settle = (c: Rect): Rect => {
    const { x0, w, y0 } = R.current;
    if (c.x + c.w > x0 + w && c.w <= w) c.x = Math.max(x0, x0 + w - c.w);
    if (c.x < x0) c.x = x0;
    if (c.y < y0) c.y = y0;
    for (let n = 0; n < 80; n++) {
      const hit = [...pos.current.values()].find((r) => overlaps(c, r));
      if (!hit) break;
      c.y = hit.y + hit.h + GAP_Y * 0.6;
    }
    return c;
  };
  /** Bottom of what is already in this region (the free board counts everything, so it continues below panels). */
  const bottom = () => {
    const rs = [...pos.current.entries()].filter(([id]) => R.current.key === "" || inRegion(id)).map(([, r]) => r.y + r.h);
    return rs.length ? Math.max(...rs) : null;
  };

  /** Horizontal room an arrow needs between two nodes: enough for its label. */
  const gapFor = (from: string, to: string) => {
    const a = arrows().find((x) => (resolve(x.from) === from && x.to === to) || (x.from === to && resolve(x.to) === from));
    const label = a?.text || a?.label;
    return label ? Math.max(GAP_X, labelWidth(label, 16) + 44) : GAP_X;
  };

  const place = (id: string, w: number, h: number): Rect => {
    const { x0, w: RW } = R.current;
    const RIGHT = x0 + RW;
    const parents = [...new Set(arrows().filter((a) => a.to === id).map((a) => resolve(a.from)).filter((p): p is string => !!p && p !== id && inRegion(p)))].map((p) => ({ id: p, r: pos.current.get(p)! }));
    if (parents.length >= 2) {
      const cx = parents.reduce((s, p) => s + p.r.x + p.r.w / 2, 0) / parents.length;
      return settle({ x: cx - w / 2, y: Math.max(...parents.map((p) => p.r.y + p.r.h)) + GAP_Y, w, h });
    }
    if (parents.length === 1) {
      const P = parents[0].r;
      const siblings = arrows()
        .filter((a) => resolve(a.from) === parents[0].id && a.to !== id && pos.current.has(a.to!) && inRegion(a.to!))
        .map((a) => pos.current.get(a.to!)!);
      const gx = gapFor(parents[0].id, id);
      if (!siblings.length) {
        if (P.x + P.w + gx + w <= RIGHT) return settle({ x: P.x + P.w + gx, y: P.y + P.h / 2 - h / 2, w, h });
        return settle({ x: P.x + P.w / 2 - w / 2, y: P.y + P.h + GAP_Y, w, h });
      }
      const last = siblings[siblings.length - 1];
      if (last.x >= P.x + P.w) return settle({ x: last.x, y: last.y + last.h + GAP_Y * 0.6, w, h });
      if (last.x + last.w + GAP_X * 0.6 + w <= RIGHT) return settle({ x: last.x + last.w + GAP_X * 0.6, y: last.y, w, h });
      return settle({ x: last.x, y: last.y + last.h + GAP_Y * 0.6, w, h });
    }
    const out = arrows().find((a) => a.from === id && pos.current.has(a.to!) && inRegion(a.to!));
    if (out) {
      const C = pos.current.get(out.to!)!;
      const gx = gapFor(id, out.to!);
      if (C.x - gx - w >= x0) return settle({ x: C.x - gx - w, y: C.y + C.h / 2 - h / 2, w, h });
      if (C.x + C.w + gx + w <= RIGHT) return settle({ x: C.x + C.w + gx, y: C.y + C.h / 2 - h / 2, w, h });
    }
    const lastKey = `flow:${R.current.key}`;
    const prevId = flowMap.current.get(lastKey);
    const prev = prevId ? pos.current.get(prevId) : null;
    flowMap.current.set(lastKey, id);
    if (prev && prev.x + prev.w + GAP_X * 0.7 + w <= RIGHT) {
      const c = { x: prev.x + prev.w + GAP_X * 0.7, y: prev.y, w, h };
      if (![...pos.current.values()].some((r) => overlaps(c, r))) return c;
    }
    const b = bottom();
    return settle({ x: b === null ? x0 + Math.max(0, (RW - w) / 2) : x0, y: b === null ? R.current.y0 : b + GAP_Y * 0.8, w, h });
  };
  const flowMap = useRef(new Map<string, string>());

  const layout = (): boolean => {
    const nodes = itemsRef.current.filter((i) => NODE_TYPES.has(i.type));
    let placedAny = false;
    for (const it of nodes) {
      const el = nodeEls.current.get(it.id!);
      const r = pos.current.get(it.id!);
      if (el && r) {
        r.w = el.offsetWidth;
        r.h = el.offsetHeight;
      }
    }
    const pending = nodes.filter((it) => !pos.current.has(it.id!) && nodeEls.current.get(it.id!));
    const pendingIds = new Set(pending.map((p) => p.id!));
    const ready = (it: BoardItem) => !arrows().some((a) => a.to === it.id && a.from !== it.id && pendingIds.has(a.from!));
    while (pending.length) {
      const k = Math.max(0, pending.findIndex(ready));
      const it = pending.splice(k, 1)[0];
      pendingIds.delete(it.id!);
      const el = nodeEls.current.get(it.id!)!;
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      R.current = regionFor(it);
      region.current.set(it.id!, R.current.key);
      const r: Rect = typeof it.x === "number" && typeof it.y === "number" ? { x: it.x, y: it.y, w, h } : place(it.id!, w, h);
      pos.current.set(it.id!, r);
      order.current.push(it.id!);
      it.x = Math.round(r.x);
      it.y = Math.round(r.y);
      placedAny = true;
    }
    for (const it of nodes) {
      const el = nodeEls.current.get(it.id!);
      const r = pos.current.get(it.id!);
      if (el && r) {
        el.style.left = `${r.x}px`;
        el.style.top = `${r.y}px`;
        el.dataset.placed = "1";
      }
    }
    return placedAny;
  };

  // ------------------------------------------------------------ drawing

  /** Put an item's SVG group in place, drawing it live the first time. */
  const keepGroup = (id: string, key: string, layer: SVGSVGElement, build: (g: SVGGElement, live: boolean) => void) => {
    const had = groups.current.get(id);
    if (had && had.key === key) return;
    had?.g.remove();
    const g = document.createElementNS(SVG, "g") as SVGGElement;
    layer.appendChild(g);
    groups.current.set(id, { g, key });
    const live = !drawn.current.has(id);
    build(g, live);
    if (live) drawn.current.add(id);
    if (!g.hasAttribute("transform")) {
      try {
        const b = g.getBBox();
        if (b.width || b.height) decorBox.current.set(id, { x: b.x, y: b.y, w: b.width, h: b.height });
      } catch {
        /* not rendered yet */
      }
    }
  };

  /** Finish a label's animations at once (restored boards). */
  const instant = (g: SVGGElement) => finishAll(g);

  const draw = () => {
    const bs = back.current;
    const fs = front.current;
    const frs = frames.current;
    const w = world.current;
    if (!bs || !fs || !w || !frs) return;
    const rb = rough.svg(bs);
    const rfr = rough.svg(frs);
    const rf = rough.svg(fs);
    const P = pen.current;
    const z = view.current.z;
    const get = (key?: string) => {
      const id = resolve(key);
      return id ? { id, r: pos.current.get(id)!, item: itemsRef.current.find((i) => i.id === id)! } : null;
    };
    let boxIndex = 0;
    const fids = frameIds();
    /** A panel's outline: its column, from the title down past its lowest item. */
    const frameRect = (fid: string): Rect | null => {
      const k = fids.indexOf(fid);
      if (k < 0) return null;
      const mine = [...pos.current.entries()].filter(([nid]) => region.current.get(nid) === fid).map(([, r]) => r);
      const low = mine.length ? Math.max(...mine.map((r) => r.y + r.h)) : FRAME_TOP + 90;
      return { x: k * (FRAME_W + FRAME_GAP) - 26, y: 0, w: FRAME_W + 52, h: Math.max(low + 30, 190) };
    };
    const endOf = (key?: string): End | null => {
      const n = get(key);
      if (n) return n;
      const fr = key ? frameRect(key) : null;
      const item = itemsRef.current.find((i) => i.id === key && i.type === "frame");
      return fr && item ? { id: key!, r: fr, item } : null;
    };
    /** Trace an inline icon's strokes (Lucide icons are stroke-only). */
    const traceIcon = (root: Element, speed = 0.55) =>
      root.querySelectorAll<SVGGeometryElement>("svg.lucide > *").forEach((p) => stroke(P, p, speed, 50, 260));

    for (const it of itemsRef.current) {
      const id = it.id!;
      const seed = hash(id) % 2_000_000;
      const ink = { seed, roughness: 1, bowing: 1, strokeWidth: 1.8 };

      if (it.type === "frame") {
        const fr = frameRect(id);
        if (!fr) continue;
        const k = fids.indexOf(id);
        const tint = FILLS[it.color ?? CYCLE[k % CYCLE.length]] ?? FILLS.blue;
        const col = STROKES[it.color ?? CYCLE[k % CYCLE.length]] ?? INK;
        keepGroup(id, `${fr.x},${fr.y},${fr.w},${fr.h}`, frs, (g, live) => {
          const bg = rfr.rectangle(fr.x, fr.y, fr.w, fr.h, { ...ink, stroke: col, strokeWidth: 1.6, fill: tint, fillStyle: "solid", roughness: 0.8 });
          bg.setAttribute("opacity", "0.9");
          bg.querySelectorAll("path").forEach((pth) => (pth.getAttribute("fill") ?? "none") !== "none" && pth.setAttribute("fill-opacity", "0.28"));
          g.appendChild(bg);
          if (live) drawGroup(P, g, col);
          const title = it.text ?? "";
          if (title) {
            const lw = labelWidth(title, 19);
            const lg = writeLabel(live ? P : new Pen(), g, title, fr.x + 22 + lw / 2, fr.y + 28, 19, col, false);
            if (!live) instant(lg);
          }
        });
        continue;
      }

      if (NODE_TYPES.has(it.type)) {
        const r = pos.current.get(id);
        const el = nodeEls.current.get(id);
        if (!r || !el) continue;
        if (it.type === "box") {
          const colour = it.color && FILLS[it.color] ? it.color : CYCLE[boxIndex % CYCLE.length];
          boxIndex++;
          const shape = shapeOf(it);
          const fill = shape === "person" ? undefined : FILLS[colour];
          const style = fillStyleOf(it.fill);
          keepGroup(id, `${r.x},${r.y},${r.w},${r.h},${shape},${fill},${style}`, bs, (g, live) => {
            g.setAttribute("transform", `translate(${r.x} ${r.y})`);
            for (const d of shapeDrawables(shape, r.w, r.h, fill, hash(id), style)) g.appendChild(rb.draw(d));
            if (live) {
              drawGroup(P, g, INK);
              traceIcon(el);
            }
          });
        } else if (it.type === "table") {
          keepGroup(id, `${r.x},${r.y},${r.w},${r.h}`, bs, (g, live) => {
            const wr = w.getBoundingClientRect();
            const cells = [...el.querySelectorAll("td, th")].map((c) => c.getBoundingClientRect());
            if (!cells.length) return;
            const xs = [...new Set(cells.flatMap((c) => [Math.round((c.left - wr.left) / z), Math.round((c.right - wr.left) / z)]))].sort((a, b) => a - b);
            const ys = [...new Set(cells.flatMap((c) => [Math.round((c.top - wr.top) / z), Math.round((c.bottom - wr.top) / z)]))].sort((a, b) => a - b);
            const head = Math.round((cells[0].bottom - wr.top) / z);
            g.appendChild(rb.rectangle(xs[0], ys[0], xs[xs.length - 1] - xs[0], head - ys[0], { ...ink, stroke: "none", fill: FILLS.blue, fillStyle: "hachure", hachureGap: 5, fillWeight: 1.2 }));
            for (const y of ys) g.appendChild(rb.line(xs[0], y, xs[xs.length - 1], y, { ...ink, stroke: INK, seed: seed + y }));
            for (const x of xs) g.appendChild(rb.line(x, ys[0], x, ys[ys.length - 1], { ...ink, stroke: INK, seed: seed + x }));
            if (live) drawGroup(P, g, INK);
          });
        } else if (it.type === "graph" && !drawn.current.has(id)) {
          drawn.current.add(id);
          el.querySelectorAll<SVGPathElement>("svg path").forEach((p) => stroke(P, p, 1.4, 120, 900));
        } else if (it.type === "icon" && !drawn.current.has(id)) {
          // A coloured disc pops in, then the icon is traced on it.
          drawn.current.add(id);
          const disc = el.querySelector<HTMLElement>(".icon-badge");
          if (restored.current.has(id)) {
            /* already there */
          } else {
            if (disc) fadeIn(P, disc, 180);
            traceIcon(el);
          }
        } else if (it.type === "code" && !drawn.current.has(id)) {
          drawn.current.add(id);
          if (!restored.current.has(id)) {
            const head = el.querySelector<HTMLElement>(".code-head");
            if (head) fadeIn(P, head, 140);
            el.querySelectorAll<HTMLElement>(".ln").forEach((ln) => revealIn(P, ln, Math.min(900, 160 + (ln.textContent?.length ?? 0) * 14)));
            const note = el.querySelector<HTMLElement>(".code-note");
            if (note) revealIn(P, note, 400);
          }
          written.current.add(id); // typed, not hand-written
        } else if (it.type === "sequence" && !drawn.current.has(id)) {
          // Actors (icon, then name), lifelines, then each message in order.
          drawn.current.add(id);
          written.current.add(id);
          // Re-sent with more messages: what was already drawn reappears at
          // once and only the new messages are drawn live.
          const done = restored.current.has(id) ? Infinity : seqDone.current.get(id) ?? 0;
          const fresh = done === 0;
          if (fresh) traceIcon(el, 0.7);
          inks.current.get(id)?.remove();
          const g0 = writeHtml(fresh ? P : new Pen(), el, w, fs, z, !fresh);
          if (g0) inks.current.set(id, g0);
          const parts = [...el.querySelectorAll<SVGGElement>("g[data-part]")];
          parts.forEach((g, k) => {
            const live = k >= done;
            const col = g.dataset.color || INK;
            if (live) drawGroup(P, g, col);
            const label = g.dataset.label;
            if (label) {
              const lg = writeLabel(live ? P : new Pen(), g, label, Number(g.dataset.x), Number(g.dataset.y), 14.5, g.dataset.kind === "note" ? INK : col);
              if (!live) instant(lg);
            }
          });
          seqDone.current.set(id, parts.length);
          if (Number.isFinite(done)) P.pause(120);
        } else if (it.type === "scene" && !started3d.current.has(id)) {
          started3d.current.add(id);
          drawn.current.add(id);
          written.current.add(id);
          const host = el.querySelector<HTMLDivElement & { __iso?: SceneHandle }>(".iso-host");
          const instantly = restored.current.has(id);
          const n = sceneSteps(it).reduce((s, st) => s + (Array.isArray(st.nodes) ? st.nodes.length : 0), 0) || 3;
          const [at] = instantly ? [performance.now()] : P.slot(700 + Math.min(12, n) * 130);
          setTimeout(() => {
            if (!host) return;
            host.dataset.go = instantly ? "now" : "anim";
            host.__iso?.start(instantly);
          }, Math.max(0, at - performance.now()));
        } else if (it.type === "model3d" && !started3d.current.has(id)) {
          started3d.current.add(id);
          drawn.current.add(id);
          written.current.add(id);
          const host = el.querySelector<HTMLDivElement & { __m3d?: Model3D }>(".m3d");
          const instantly = restored.current.has(id);
          const [at] = instantly ? [performance.now()] : P.slot(900 + (it.objects?.length ?? 0) * 140);
          setTimeout(() => {
            if (!host) return;
            host.dataset.go = instantly ? "now" : "anim";
            host.__m3d?.start(instantly);
          }, Math.max(0, at - performance.now()));
        }
        // Then the words, by hand.
        if (!written.current.has(id)) {
          written.current.add(id);
          if (it.type === "formula") reveal(P, el);
          else if (it.type === "icon" && !it.text) {
            /* nothing to write */
          }
          else if (it.type !== "graph" || it.text) {
            const g = writeHtml(P, el, w, fs, z, restored.current.has(id));
            if (g) inks.current.set(id, g);
          }
          P.pause(90);
        }
        continue;
      }

      if (it.type === "group") {
        const members = (it.targets ?? []).map((t) => get(t)).filter((m): m is NonNullable<typeof m> => !!m);
        if (!members.length) continue;
        const x0 = Math.min(...members.map((m) => m.r.x)) - 18;
        const y0 = Math.min(...members.map((m) => m.r.y)) - 26;
        const x1 = Math.max(...members.map((m) => m.r.x + m.r.w)) + 18;
        const y1 = Math.max(...members.map((m) => m.r.y + m.r.h)) + 18;
        const col = STROKES[it.color ?? "gray"] ?? STROKES.gray;
        keepGroup(id, `${x0},${y0},${x1},${y1}`, bs, (g, live) => {
          g.appendChild(rb.rectangle(x0, y0, x1 - x0, y1 - y0, { ...ink, stroke: col, strokeWidth: 1.4, strokeLineDash: [9, 7], roughness: 1.2 }));
          if (live) drawGroup(P, g, col);
          if (it.text) {
            const lg = writeLabel(live ? P : new Pen(), g, it.text, x0 + 16 + it.text.length * 3.6, y0, 15, col);
            if (!live) instant(lg);
          }
        });
        continue;
      }

      if (it.type === "arrow") {
        const a = endOf(it.from);
        const b = endOf(it.to);
        if (!a || !b || a.id === b.id) continue;
        const wire = a.item.type === "frame" || b.item.type === "frame";
        const col = STROKES[it.color ?? (wire ? "violet" : "black")] ?? INK;
        if (wire) {
          // Panels are joined by a sagging wire with a plug at each end.
          keepGroup(id, `${a.r.x},${a.r.y},${a.r.w},${a.r.h}>${b.r.x},${b.r.y},${b.r.w},${b.r.h}`, frs, (g, live) => {
            const right = b.r.x > a.r.x;
            const y = Math.min(a.r.y + 120, a.r.y + a.r.h / 2);
            const p0: [number, number] = [right ? a.r.x + a.r.w : a.r.x, y];
            const p1: [number, number] = [right ? b.r.x : b.r.x + b.r.w, Math.min(b.r.y + 120, b.r.y + b.r.h / 2)];
            // A gentle sag, a plug socket at each end, and a chevron mid-wire for direction.
            const mid: [number, number] = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2 + 26];
            const o = { ...ink, stroke: col, strokeWidth: 3, roughness: 0.6, ...(it.dashed ? { strokeLineDash: [10, 8] } : {}) };
            g.appendChild(rfr.curve([p0, mid, p1], o));
            for (const pt of [p0, p1]) g.appendChild(rfr.circle(pt[0], pt[1], 11, { ...o, strokeWidth: 2.4, fill: col, fillStyle: "solid", strokeLineDash: undefined }));
            const dir = right ? 1 : -1;
            for (const d of [-1, 1]) g.appendChild(rfr.line(mid[0] + 6 * dir, mid[1], mid[0] - 6 * dir, mid[1] + 8 * d, { ...o, strokeWidth: 2.6, strokeLineDash: undefined }));
            if (live) drawGroup(P, g, col);
            const label = it.text || it.label;
            if (label) {
              const lg = writeLabel(live ? P : new Pen(), g, label, mid[0], mid[1] - 22, 16, col);
              if (!live) instant(lg);
            }
          });
          continue;
        }
        keepGroup(id, `${a.id}:${a.r.x},${a.r.y},${a.r.w},${a.r.h}>${b.id}:${b.r.x},${b.r.y},${b.r.w},${b.r.h}`, fs, (g, live) => {
          const geo = route(a, b, [...pos.current.entries()].filter(([k]) => k !== a.id && k !== b.id).map(([, r]) => r));
          const o = { ...ink, stroke: col, ...(it.dashed ? { strokeLineDash: [8, 7] } : {}) };
          g.appendChild(geo.curve ? rf.curve([geo.p0, geo.curve, geo.p1], o) : rf.line(geo.p0[0], geo.p0[1], geo.p1[0], geo.p1[1], o));
          const heads = (tip: [number, number], ang: number) => {
            for (const d of [-0.45, 0.45]) g.appendChild(rf.line(tip[0], tip[1], tip[0] - 13 * Math.cos(ang + d), tip[1] - 13 * Math.sin(ang + d), { ...o, strokeLineDash: undefined }));
          };
          heads(geo.p1, geo.angEnd);
          if (it.both) heads(geo.p0, geo.angStart);
          if (live) drawGroup(P, g, col);
          const label = it.text || it.label;
          if (label) {
            // Centred on the line when it fits; otherwise just above a mostly-horizontal arrow.
            const len = Math.hypot(geo.p1[0] - geo.p0[0], geo.p1[1] - geo.p0[1]);
            const flat = Math.abs(geo.p1[1] - geo.p0[1]) < Math.abs(geo.p1[0] - geo.p0[0]);
            const fits = !flat || labelWidth(label, 16) + 16 < len;
            const lg = writeLabel(live ? P : new Pen(), g, label, geo.mid[0], fits ? geo.mid[1] : geo.mid[1] - 16, 16, INK);
            if (!live) instant(lg);
          }
          if (live) P.pause(60);
        });
        continue;
      }

      if (it.type === "focus3d") {
        // The camera flies to a part of a 3D scene when the pen gets there.
        if (!drawn.current.has(id)) {
          const node = get(it.target);
          const nodeEl = node ? nodeEls.current.get(node.id) : null;
          const host = nodeEl?.querySelector<HTMLDivElement & { __m3d?: Model3D; __iso?: SceneHandle }>(".m3d, .iso-host");
          if (!host) continue; // the scene isn't on the board yet: try again next pass
          drawn.current.add(id);
          const on = it.on === "all" ? null : it.on ?? null;
          const [at] = restored.current.has(id) ? [performance.now()] : P.slot(500);
          setTimeout(() => {
            host.__m3d?.focus(on);
            host.__iso?.focus(on);
          }, Math.max(0, at - performance.now()));
        }
        continue;
      }
      const t = get(it.target);
      if (!t) continue;
      const tr = t.r;
      const key = `${t.id}:${tr.x},${tr.y},${tr.w},${tr.h}`;
      {
        const kind = it.type === "highlight" ? "underline" : it.type; // highlights are drawn as underlines
        const col =
          kind === "underline"
            ? STROKES[it.color ?? "blue"] ?? STROKES.blue
            : it.type === "check"
              ? STROKES.green
              : it.type === "circle"
                ? STROKES[it.color ?? "red"] ?? STROKES.red
                : STROKES.red;
        keepGroup(id, key, fs, (g, live) => {
          const o = { ...ink, stroke: col, strokeWidth: it.type === "circle" ? 2 : 2.6 };
          const cx = tr.x + tr.w / 2;
          const cy = tr.y + tr.h / 2;
          if (it.type === "circle") g.appendChild(rf.ellipse(cx, cy, tr.w + 34, tr.h + 26, o));
          else if (kind === "underline") g.appendChild(rf.line(tr.x + 4, tr.y + tr.h + 3, tr.x + tr.w - 4, tr.y + tr.h + 6, o));
          else if (it.type === "cross_out") g.appendChild(rf.line(tr.x - 4, cy + 6, tr.x + tr.w + 4, cy - 6, o));
          else if (it.type === "check") {
            const x = tr.x + tr.w + 12;
            g.appendChild(rf.line(x, cy, x + 7, cy + 9, o));
            g.appendChild(rf.line(x + 7, cy + 9, x + 22, cy - 12, { ...o, seed: seed + 1 }));
          } else if (it.type === "mark") {
            const x = tr.x + tr.w + 12;
            g.appendChild(rf.line(x, cy - 9, x + 18, cy + 9, o));
            g.appendChild(rf.line(x + 18, cy - 9, x, cy + 9, { ...o, seed: seed + 1 }));
          }
          if (live) drawGroup(P, g, col);
        });
      }
    }
  };

  const relayout = () => {
    const placed = layout();
    const before = decorBox.current.size;
    draw();
    if (placed || decorBox.current.size !== before) {
      growIfNeeded();
      if (!manual.current) fit(true);
    }
  };

  useLayoutEffect(relayout, [items]);
  useEffect(() => {
    prewarm();
    if (front.current && !pen.current.tip) pen.current.tip = makeTip(front.current);
    const vp = viewport.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      if (!manual.current) fit(false);
    });
    ro.observe(vp);
    void Promise.all([document.fonts?.ready, fontReady]).then(() => relayout());
    return () => ro.disconnect();
  }, []);

  const nodes = items.filter((i) => NODE_TYPES.has(i.type));
  return (
    <div className="canvas" ref={viewport} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <div className="world" ref={world}>
        <div className="dots" />
        <svg className="layer frames" ref={frames} width="1" height="1" />
        <svg className="layer back" ref={back} width="1" height="1" />
        {nodes.map((it) => (
          <Node key={it.id} item={it} onAsk={onAsk} refFn={(el) => (el ? nodeEls.current.set(it.id!, el) : nodeEls.current.delete(it.id!))} />
        ))}
        <svg className="layer front" ref={front} width="1" height="1" />
      </div>
      {nodes.length > 0 && (
        <div className="canvas-tools">
          <button onClick={() => zoomBy(1 / 1.2)} title="Zoom out">
            <MinusIcon />
          </button>
          <button
            className="pct"
            onClick={() => {
              manual.current = false;
              fit(true);
            }}
            title="Back to 100% and centre"
          >
            {zoomPct}%
          </button>
          <button onClick={() => zoomBy(1.2)} title="Zoom in">
            <PlusIcon />
          </button>
        </div>
      )}
    </div>
  );
});

const MinusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M5 12h14" />
  </svg>
);
const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    <path d="M5 12h14M12 5v14" />
  </svg>
);

// ---------------------------------------------------------------- arrow routing

type End = { id: string; r: Rect; item: BoardItem };

function center(r: Rect): [number, number] {
  return [r.x + r.w / 2, r.y + r.h / 2];
}

function edge(r: Rect, item: BoardItem, to: [number, number]): [number, number] {
  const [cx, cy] = center(r);
  const dx = to[0] - cx;
  const dy = to[1] - cy;
  if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) return [cx, cy];
  const A = r.w / 2;
  const B = r.h / 2;
  const kind = item.type === "box" ? outlineKind(shapeOf(item)) : "rect";
  const s =
    kind === "ellipse"
      ? 1 / Math.sqrt((dx / A) ** 2 + (dy / B) ** 2)
      : kind === "diamond"
        ? 1 / (Math.abs(dx) / A + Math.abs(dy) / B)
        : Math.min(Math.abs(dx) > 0.01 ? A / Math.abs(dx) : Infinity, Math.abs(dy) > 0.01 ? B / Math.abs(dy) : Infinity);
  const len = Math.hypot(dx, dy);
  return [cx + dx * s + (dx / len) * 7, cy + dy * s + (dy / len) * 7];
}

/** Straight if clear, else a bow on whichever side runs through fewer nodes. */
function route(a: End, b: End, others: Rect[]) {
  const ca = center(a.r);
  const cb = center(b.r);
  const p0 = edge(a.r, a.item, cb);
  const p1 = edge(b.r, b.item, ca);
  const hits = (pt: (t: number) => [number, number]) => {
    let n = 0;
    for (const r of others)
      for (let t = 0.06; t < 0.96; t += 0.03) {
        const [px, py] = pt(t);
        if (px > r.x - 6 && px < r.x + r.w + 6 && py > r.y - 6 && py < r.y + r.h + 6) {
          n++;
          break;
        }
      }
    return n;
  };
  const quad = (q0: [number, number], c: [number, number], q1: [number, number]) => (t: number): [number, number] => [
    (1 - t) ** 2 * q0[0] + 2 * (1 - t) * t * c[0] + t * t * q1[0],
    (1 - t) ** 2 * q0[1] + 2 * (1 - t) * t * c[1] + t * t * q1[1],
  ];
  const straight = hits((t) => [p0[0] + (p1[0] - p0[0]) * t, p0[1] + (p1[1] - p0[1]) * t]);
  if (straight > 0) {
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const nx = -(p1[1] - p0[1]) / len;
    const ny = (p1[0] - p0[0]) / len;
    let best: { n: number; c: [number, number] | null } = { n: straight, c: null };
    const lift0 = Math.max(a.r.h, b.r.h) * 0.8 + 30;
    for (const lift of [lift0, lift0 * 1.8])
      for (const side of [1, -1]) {
        const c: [number, number] = [(p0[0] + p1[0]) / 2 + nx * lift * side, (p0[1] + p1[1]) / 2 + ny * lift * side];
        const q0 = edge(a.r, a.item, c);
        const q1 = edge(b.r, b.item, c);
        const n = hits(quad(q0, [2 * c[0] - (q0[0] + q1[0]) / 2, 2 * c[1] - (q0[1] + q1[1]) / 2], q1));
        if (n < best.n) best = { n, c };
      }
    if (best.c) {
      const c = best.c;
      const q0 = edge(a.r, a.item, c);
      const q1 = edge(b.r, b.item, c);
      return { p0: q0, p1: q1, curve: c as [number, number] | null, mid: c, angEnd: Math.atan2(q1[1] - c[1], q1[0] - c[0]), angStart: Math.atan2(q0[1] - c[1], q0[0] - c[0]) };
    }
  }
  const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
  return { p0, p1, curve: null as [number, number] | null, mid: [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2] as [number, number], angEnd: ang, angStart: ang + Math.PI };
}

// ---------------------------------------------------------------- nodes

/** What to ask Maven when a drawn item is clicked. */
function askLabel(it: BoardItem): string {
  if (it.type === "code") return it.text?.split("\n")[0] ?? "this code";
  if (it.type === "table") return it.rows?.[0]?.join(", ") ?? "this table";
  if (it.type === "formula") return it.latex ?? "this formula";
  return it.text ?? it.icon ?? it.type;
}

function Node({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem) => void }) {
  const graphRef = useRef<SVGSVGElement>(null);
  const seqRef = useRef<SVGSVGElement>(null);
  // Click a drawing to ask about it (but not when selecting words to drill into).
  const ask = onAsk
    ? {
        onClick: () => {
          if (window.getSelection()?.toString().trim()) return;
          onAsk(item);
        },
        title: `Ask Maven about "${askLabel(item).slice(0, 60)}"`,
      }
    : {};
  const askCls = onAsk ? " askable" : "";

  // Sequence diagram body: lifelines and messages as rough.js groups, in order.
  // Labels are written by the canvas when the pen reaches each message.
  const seq = item.type === "sequence" ? sequenceGeometry(item) : null;
  useLayoutEffect(() => {
    if (!seq || !seqRef.current) return;
    const s = seqRef.current;
    s.replaceChildren();
    const rc = rough.svg(s);
    const seed = hash(item.id!) % 2_000_000;
    const life = document.createElementNS(SVG, "g") as SVGGElement;
    life.dataset.part = "life";
    life.dataset.color = "#868e96";
    for (const x of seq.xs) life.appendChild(rc.line(x, 0, x, seq.H, { seed: seed + x, stroke: "#868e96", strokeWidth: 1.2, strokeLineDash: [6, 6], roughness: 0.6 }));
    s.appendChild(life);
    seq.msgs.forEach((m, k) => {
      const g = document.createElementNS(SVG, "g") as SVGGElement;
      g.dataset.part = "msg";
      const col = STROKES[m.color ?? "black"] ?? INK;
      g.dataset.color = col;
      const o = { seed: seed + 100 + k, stroke: col, strokeWidth: 1.9, roughness: 0.8, ...(m.dashed ? { strokeLineDash: [7, 6] } : {}) };
      if (m.note) {
        g.dataset.kind = "note";
        g.dataset.color = INK;
        g.appendChild(rc.rectangle(m.x1 - m.w / 2, m.y - 15, m.w, 30, { ...o, stroke: INK, fill: FILLS.yellow, fillStyle: "solid", strokeWidth: 1.3 }));
        g.dataset.label = m.note;
        g.dataset.x = String(m.x1);
        g.dataset.y = String(m.y);
      } else if (m.x1 === m.x2) {
        // Message to itself: a small loop on the right.
        const x = m.x1;
        g.appendChild(rc.curve([[x, m.y - 6], [x + 42, m.y - 2], [x + 42, m.y + 14], [x + 4, m.y + 16]], o));
        for (const d of [-0.5, 0.5]) g.appendChild(rc.line(x + 4, m.y + 16, x + 4 + 11 * Math.cos(d), m.y + 16 + 11 * Math.sin(d) - 1, { ...o, strokeLineDash: undefined }));
        if (m.text) Object.assign(g.dataset, { label: m.text, x: String(x + 46 + Math.min(80, m.text.length * 3.6)), y: String(m.y - 10) });
      } else {
        const dir = m.x2 > m.x1 ? 1 : -1;
        const a = m.x1 + dir * 6;
        const b = m.x2 - dir * 6;
        g.appendChild(rc.line(a, m.y, b, m.y, o));
        for (const d of [-0.42, 0.42]) g.appendChild(rc.line(b, m.y, b - dir * 12 * Math.cos(d), m.y - 12 * Math.sin(d), { ...o, strokeLineDash: undefined }));
        if (m.text) Object.assign(g.dataset, { label: m.text, x: String((a + b) / 2), y: String(m.y - 13) });
      }
      s.appendChild(g);
    });
  }, [item]);

  // Layout effect: the paths must exist before the canvas schedules them on the pen.
  useLayoutEffect(() => {
    if (item.type !== "graph" || !graphRef.current) return;
    const s = graphRef.current;
    s.replaceChildren();
    const rc = rough.svg(s);
    const W = 220,
      H = 130,
      P = 16;
    const seed = hash(item.id!) % 2_000_000;
    s.appendChild(rc.line(P, H - P, W - 6, H - P, { seed, stroke: INK, roughness: 1 }));
    s.appendChild(rc.line(P, H - P, P, 6, { seed: seed + 1, stroke: INK, roughness: 1 }));
    const pts = (item.points ?? []).filter((p) => Array.isArray(p) && p.length === 2);
    if (pts.length >= 2) {
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const sx = (x: number) => P + ((x - x0) / (x1 - x0 || 1)) * (W - P - 14);
      const sy = (y: number) => H - P - ((y - y0) / (y1 - y0 || 1)) * (H - P - 14);
      s.appendChild(rc.curve(pts.map(([x, y]) => [sx(x), sy(y)] as [number, number]), { seed: seed + 2, stroke: STROKES[item.color ?? "blue"] ?? STROKES.blue, strokeWidth: 2.4, roughness: 0.9 }));
    }
  }, [item]);

  const ink = item.type === "write" && item.color && STROKES[item.color] ? { color: STROKES[item.color] } : {};

  if (item.type === "icon") {
    const Ico = findIcon(item.icon) ?? findIcon(item.text);
    const col = item.color && STROKES[item.color] ? item.color : "blue";
    return (
      <div ref={refFn} data-id={item.id} className={`node icon-item${askCls}`} {...ask}>
        <div className="icon-badge" style={{ background: FILLS[col] }}>
          {Ico ? <Ico size={42} color={STROKES[col]} strokeWidth={1.9} /> : <span className="icon-missing">?</span>}
        </div>
        {item.text && <div className="icon-label">{item.text}</div>}
      </div>
    );
  }
  if (item.type === "code") {
    const lines = (item.text ?? "").replace(/\t/g, "  ").split("\n").slice(0, 18);
    const hl = new Set(item.highlight ?? []);
    return (
      <div ref={refFn} data-id={item.id} className={`node code${askCls}`} {...ask}>
        <div className="code-head">{item.lang || "code"}</div>
        <pre>
          {lines.map((l, i) => (
            <div key={i} className={`ln${hl.has(i + 1) ? " hl" : ""}`}>
              <span className="no">{i + 1}</span>
              <span className="tx">{l || " "}</span>
            </div>
          ))}
        </pre>
        {item.label && <div className="code-note">{item.label}</div>}
      </div>
    );
  }
  if (item.type === "sequence" && seq) {
    return (
      <div ref={refFn} data-id={item.id} className={`node sequence${askCls}`} style={{ width: seq.W }} {...ask}>
        <div className="seq-head">
          {seq.actors.map((a, i) => {
            const Ico = findIcon(a.icon) ?? findIcon(a.name) ?? findIcon("user");
            const col = a.color && STROKES[a.color] ? a.color : CYCLE[i % CYCLE.length];
            return (
              <div key={i} className="seq-actor" style={{ width: seq.colW }}>
                <div className="icon-badge small" style={{ background: FILLS[col] }}>
                  {Ico && <Ico size={28} color={STROKES[col]} strokeWidth={1.9} />}
                </div>
                <div className="seq-name">{a.name}</div>
              </div>
            );
          })}
        </div>
        <svg ref={seqRef} width={seq.W} height={seq.H} className="seq-body" />
        {item.text && <div className="graph-label">{item.text}</div>}
      </div>
    );
  }
  if (item.type === "model3d") return <Model3DNode item={item} refFn={refFn} onAsk={onAsk} />;
  if (item.type === "scene") return <SceneNode item={item} refFn={refFn} onAsk={onAsk} />;

  if (item.type === "formula") {
    let html = "";
    try {
      html = katex.renderToString(item.latex ?? item.text ?? "", { throwOnError: false, displayMode: false });
    } catch {
      html = item.latex ?? "";
    }
    return <div ref={refFn} data-id={item.id} className="node formula" dangerouslySetInnerHTML={{ __html: html }} />;
  }
  if (item.type === "graph") {
    return (
      <div ref={refFn} data-id={item.id} className="node graph">
        <svg ref={graphRef} width={220} height={130} />
        {item.text && <div className="graph-label">{item.text}</div>}
      </div>
    );
  }
  if (item.type === "table") {
    const rows = (item.rows ?? []).slice(0, 4).map((r) => (Array.isArray(r) ? r.slice(0, 4) : []));
    return (
      <table ref={refFn as (el: HTMLTableElement | null) => void} data-id={item.id} className="node table">
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, j) => (i === 0 ? <th key={j}>{String(c)}</th> : <td key={j}>{String(c)}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  const shape = item.type === "box" ? shapeOf(item) : null;
  const BoxIco = item.type === "box" && item.icon ? findIcon(item.icon) : null;
  const boxCol = item.color && STROKES[item.color] ? STROKES[item.color] : INK;
  return (
    <div
      ref={refFn}
      data-id={item.id}
      className={`node ${item.type}${shape ? ` shape-${shape}` : ""}${BoxIco ? " with-icon" : ""}${askCls}`}
      style={{ ...ink, ...(shape ? { padding: SHAPE_PADDING[shape] } : {}) }}
      {...ask}
    >
      {BoxIco && <BoxIco className="box-icon" size={30} color={boxCol} strokeWidth={1.9} />}
      {item.text}
    </div>
  );
}

// ---------------------------------------------------------------- sequence diagrams

type Actor = { name: string; icon?: string; color?: string };
function sequenceGeometry(item: BoardItem) {
  const actors: Actor[] = (item.actors ?? [])
    .slice(0, 5)
    .map((a) => (typeof a === "string" ? { name: a } : a))
    .filter((a): a is Actor => !!a && typeof a.name === "string");
  const col = (name?: string) => {
    if (!name) return -1;
    const n = name.toLowerCase();
    let i = actors.findIndex((a) => a.name.toLowerCase() === n);
    if (i < 0) i = actors.findIndex((a) => a.name.toLowerCase().includes(n) || n.includes(a.name.toLowerCase()));
    return i;
  };
  // Columns wide enough that every message label fits between its two lifelines.
  let colW = Math.max(132, ...actors.map((a) => a.name.length * 9 + 40));
  for (const st of (item.steps ?? []).slice(0, 14)) {
    if (st.note || !st.text) continue;
    const span = Math.abs(col(st.to) - col(st.from)) || 1;
    colW = Math.max(colW, (labelWidth(st.text, 14.5) + 34) / span);
  }
  colW = Math.min(colW, 300);
  const xs = actors.map((_, i) => i * colW + colW / 2);
  const ROW = 52;
  const msgs = (item.steps ?? []).slice(0, 14).flatMap((st, k) => {
    const y = 30 + k * ROW;
    if (st.note) {
      const i = Math.max(0, col(st.over ?? st.from));
      return [{ note: st.note, x1: xs[i] ?? colW / 2, x2: xs[i] ?? colW / 2, y, w: Math.min(colW * 1.6, Math.max(120, st.note.length * 7.5 + 26)), text: "", color: undefined as string | undefined, dashed: false }];
    }
    const a = col(st.from);
    const b = col(st.to);
    if (a < 0 || b < 0) return [];
    return [{ note: "", x1: xs[a], x2: xs[b], y, w: 0, text: st.text ?? "", color: st.color, dashed: !!st.dashed }];
  });
  const W = Math.max(colW * actors.length, 160);
  const H = 30 + Math.max(1, msgs.length) * ROW;
  return { actors, colW, xs, msgs, W, H };
}

// ---------------------------------------------------------------- 3D models

function Model3DNode({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem) => void }) {
  const host = useRef<HTMLDivElement & { __m3d?: Model3D }>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(item);
  latest.current = item;
  const ask = useRef(onAsk);
  ask.current = onAsk;
  // Built once per scene; the same scene sent again with more parts is updated in place.
  useEffect(() => {
    let dead = false;
    let m: Model3D | null = null;
    const h = host.current;
    const l = labels.current;
    if (!h || !l) return;
    void import("./model3d")
      .then(({ mountModel }) => mountModel(h, l, latest.current, (label) => ask.current?.({ type: "model3d", text: label })))
      .then((x) => {
        if (dead) return x.dispose();
        m = x;
        h.__m3d = x;
        x.update(latest.current);
        if (h.dataset.go) x.start(h.dataset.go === "now");
      })
      .catch(() => setFailed(true));
    return () => {
      dead = true;
      m?.dispose();
      if (h) h.__m3d = undefined;
    };
  }, [item.id]);
  useEffect(() => {
    host.current?.__m3d?.update(item);
  }, [item]);
  const big = (item.objects?.length ?? 0) > 5;
  return (
    <div ref={refFn} data-id={item.id} className="node model3d">
      <div className={`m3d${big ? " big" : ""}`} ref={host}>
        <div className="m3d-labels" ref={labels} />
        {failed && <div className="m3d-failed">3D isn't available here</div>}
      </div>
      {item.text && <div className="graph-label">{item.text}</div>}
      <div className="m3d-hint">drag to turn · click a part to ask</div>
    </div>
  );
}

// ---------------------------------------------------------------- cozy isometric scenes

function SceneNode({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem) => void }) {
  const host = useRef<HTMLDivElement & { __iso?: SceneHandle }>(null);
  const ask = useRef(onAsk);
  ask.current = onAsk;
  const steps = sceneSteps(item);
  const latest = useRef(steps);
  latest.current = steps;
  // inside a panel the card keeps to the panel's width
  const lim = item.in ? { maxW: 440, minW: 340, maxH: 440, minH: 260 } : { maxW: 820, maxH: 560 };
  const limRef = useRef(lim);
  limRef.current = lim;
  // Sized here, before the board measures it; the card only ever grows during a lesson.
  const grown = useRef({ w: 0, h: 0 });
  const want = useMemo(() => {
    try {
      return cardSize(solve(modelFrom(steps), canvasMeasure), lim);
    } catch {
      return { w: 420, h: 300 };
    }
  }, [steps, item.in]); // eslint-disable-line react-hooks/exhaustive-deps
  grown.current = { w: Math.max(grown.current.w, want.w), h: Math.max(grown.current.h, want.h) };
  useEffect(() => {
    const h = host.current;
    if (!h) return;
    let handle: SceneHandle | null = null;
    try {
      handle = mountScene(h, latest.current, {
        icon: iconMarkup,
        ownSize: false,
        ...limRef.current,
        onPick: (label) => ask.current?.({ type: "scene", text: label }),
      });
    } catch (e) {
      console.error("scene failed", e);
      h.textContent = "This picture couldn't be drawn.";
      return;
    }
    h.__iso = handle;
    if (h.dataset.go) handle.start(h.dataset.go === "now");
    return () => {
      handle?.dispose();
      if (h) h.__iso = undefined;
    };
  }, [item.id]);
  useEffect(() => {
    host.current?.__iso?.update(steps);
  }, [steps]);
  return (
    <div ref={refFn} data-id={item.id} className="node scene">
      <div className="iso-host" ref={host} style={{ width: grown.current.w, height: grown.current.h }} />
      <div className="m3d-hint">drag to turn · click a part to ask</div>
    </div>
  );
}
