// The teaching board: a cozy, minimal whiteboard that is drawn live.
//
// * A warm paper board in the same family as the 3D scenes: soft cards with
//   an ink outline and a little shadow, smooth arrows with pill labels, real
//   3D library objects as icons. No grid, no clutter.
// * Nodes are placed in 2D, diagram-style, and never move once placed.
// * Everything is drawn on one pen timeline (see pen.ts): outlines drawn then
//   filled, words wiped in at reading pace, arrows line first then head and
//   label. Each item keeps its own SVG group, so a new step never redraws (or
//   interrupts) what is already on the board.
// * Shapes come from a small cached library (shapes.ts).
// * When the drawing outgrows the board, the board window grows; text is never
//   shrunk. Past the screen's size the view follows the newest drawing.

import { toPng } from "html-to-image";
import katex from "katex";
import { Component, forwardRef, type ReactNode, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { api, type BoardItem, type Picture } from "../lib/api";
import { Pen, boardFontsReady, drawGroup, drawShape, fadeIn, finishAll, holdDrawing, makeTip, pillLabel, pillWidth, popAt, popIn, reveal, revealIn, stroke, typeHtml } from "./pen";
import { CYCLE, FILLS, INK, PAPER, PATTERN_DEFS, RULE, SHAPE_PADDING, STROKES, fillStyleOf, isShape, outlineKind, roundRect, shapeArt, type Shape } from "./shapes";
import { findIcon } from "./icons";
import type { Model3D } from "./model3d";
import "./iso/iso.css";
import { iconMarkup } from "./iso/lucide";
import { canvasMeasure, mountScene, type SceneHandle } from "./iso/render";
import { stillObject } from "./iso/still";
import { cardSize, modelFrom, solve } from "./iso/solve";
import { describe as describeScene, type SceneIn } from "./iso/spec";
import { buildPlot, describeGraph, PLOT_H, PLOT_W, type GraphSpec } from "./plot";
import { normalizeItem } from "./normalize";
import { holdMotion, playOf, type Play } from "./motion";
import { describeWidget, mergeWidget, PlayBar, Sliders, slidersOf, useMotion, useParams, WIDGET_TYPES, WidgetNode } from "./widgets/Widgets";
import { describeStructure, type StructSpec } from "./widgets/structure";

const NODE_TYPES = new Set(["write", "formula", "box", "graph", "table", "icon", "code", "sequence", "model3d", "scene", "image", ...WIDGET_TYPES]);
/** The steps a scene has received so far (each step is the item as the lesson sent it). */
const sceneSteps = (it: BoardItem): SceneIn[] => (Array.isArray(it.history) && it.history.length ? (it.history as SceneIn[]) : [it as unknown as SceneIn]);
// Panels: a board can hold several "whiteboards" side by side, joined by wires.
const FRAME_W = 440;
const FRAME_GAP = 170;
const FRAME_TOP = 60;
const DECOR_TYPES = new Set(["circle", "arrow", "underline", "cross_out", "highlight", "check", "mark", "group", "focus3d"]);
export const KNOWN_TYPES = new Set([...NODE_TYPES, ...DECOR_TYPES, "frame", "clear"]);

// Layout, in board units (1 unit = 1 px at 100% zoom).
const WIDTH = 600; // preferred content width before wrapping to a new row
const GAP_X = 66;
const GAP_Y = 54;
const MARGIN = 16;
const FIT_MIN = 0.6; // smallest automatic zoom: past this, pan to the newest part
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
  /** Maven paused (true) or carries on (false): the drawing waits with it. */
  hold: (on: boolean) => void;
  /** Maven is working on a question about this item (in a scene: this part); null clears it. */
  busy: (id: string | null, part?: string) => void;
};

/** Where an item was clicked (on screen), and which part of a scene. */
export type AskAt = { x: number; y: number; part?: string };

let autoId = 0;
const hash = (s: string) => {
  let h = 7;
  for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
};
/** The board's paper, for snapshots and knock-outs. */
const BOARD_BG = "#f7f2ea";
/** An SVG element with attributes, appended to `parent`. */
function sv<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}
const overlaps = (a: Rect, b: Rect, m = MARGIN) => a.x < b.x + b.w + m && a.x + a.w + m > b.x && a.y < b.y + b.h + m && a.y + a.h + m > b.y;
const shapeOf = (it: BoardItem): Shape => (isShape(it.shape) ? it.shape : "rect");

export const Canvas = forwardRef<CanvasHandle, { onGrow?: (width: number, height: number) => void; onAsk?: (item: BoardItem, at?: AskAt) => void }>(function Canvas({ onGrow, onAsk }, ref) {
  const [items, setItems] = useState<BoardItem[]>([]);
  const itemsRef = useRef<BoardItem[]>([]);
  const viewport = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const back = useRef<SVGSVGElement>(null);
  const frames = useRef<SVGSVGElement>(null);
  const region = useRef(new Map<string, string>()); // node id -> frame id ("" = free)
  const seqDone = useRef(new Map<string, number>()); // sequence id -> parts already drawn
  const graphDone = useRef(new Map<string, Set<string>>()); // graph id -> curves and marks already drawn
  const front = useRef<SVGSVGElement>(null);
  const nodeEls = useRef(new Map<string, HTMLElement>());
  const busyItem = useRef<string | null>(null);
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
  // Maven paused: drawing waits, and scene starts or camera moves that come due meanwhile run when it carries on.
  const paused = useRef(false);
  const heldActions = useRef<(() => void)[]>([]);
  const whenPlaying = (fn: () => void) => (paused.current ? heldActions.current.push(fn) : fn());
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
    graphDone.current.clear();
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
    heldActions.current = [];
    manual.current = false;
    view.current = { x: 0, y: 0, z: 1 };
    applyView(false);
  };

  useImperativeHandle(ref, () => ({
    add(newItems) {
      let next = [...itemsRef.current];
      for (const given of newItems) {
        if (given && typeof given === "object" && given.type === "clear") {
          next = [];
          wipe();
          continue;
        }
        // Repaired where the meaning is clear (a "node" is a box, "latex" a formula…).
        const raw = normalizeItem(given, KNOWN_TYPES);
        if (!raw) continue;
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
        if (at >= 0 && WIDGET_TYPES.has(item.type) && next[at].type === item.type) {
          // A widget sent again moves to its new state (the next step of a sort,
          // one more line of a derivation); it animates the change itself.
          next[at] = mergeWidget(next[at], item);
          continue;
        }
        if (at >= 0 && item.type === "graph" && next[at].type === "graph") {
          // A graph sent again keeps its curves and adds the new ones (a curve
          // with the same name is replaced), so a lesson can add one curve per
          // step. Only the new curves are drawn live.
          const was = next[at];
          const add = Array.isArray(item.series) ? item.series : [];
          const names = new Set(add.map((s) => s.name).filter(Boolean));
          next[at] = {
            ...was,
            ...item,
            text: item.text ?? was.text,
            axes: { x: { ...was.axes?.x, ...item.axes?.x }, y: { ...was.axes?.y, ...item.axes?.y } },
            params: { ...was.params, ...item.params },
            series: [...(was.series ?? []).filter((s) => !s.name || !names.has(s.name)), ...add],
            marks: [...(was.marks ?? []), ...(item.marks ?? [])],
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
    hold(on) {
      if (paused.current === on) return;
      paused.current = on;
      holdDrawing(on, pen.current);
      holdMotion(on);
      for (const el of nodeEls.current.values()) el.querySelector<HTMLDivElement & { __iso?: SceneHandle }>(".iso-host")?.__iso?.pause(on);
      if (!on) {
        const due = heldActions.current;
        heldActions.current = [];
        for (const fn of due) fn();
      }
    },
    busy(id, part) {
      const sceneOf = (el?: HTMLElement) => el?.querySelector<HTMLDivElement & { __iso?: SceneHandle }>(".iso-host")?.__iso;
      if (busyItem.current) {
        const was = nodeEls.current.get(busyItem.current);
        was?.classList.remove("busy");
        sceneOf(was)?.busy(null);
      }
      busyItem.current = id;
      if (!id) return;
      const el = nodeEls.current.get(id);
      const scene = sceneOf(el);
      if (scene && part) scene.busy(part);
      else el?.classList.add("busy");
    },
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
          if (i.type === "image") return `${i.id}: picture of "${i.query ?? ""}"${i.text ? ` captioned "${i.text}"` : ""}`;
          if (i.type === "icon") return `${i.id}: icon ${i.icon ?? ""} "${i.text ?? ""}"${i.in ? ` in ${i.in}` : ""}`;
          if (i.type === "graph") return `${i.id}: ${describeGraph(i as GraphSpec)}`;
          if (i.type === "structure") return `${i.id}: ${describeStructure(i as unknown as StructSpec)}`;
          if (WIDGET_TYPES.has(i.type)) return `${i.id}: ${describeWidget(i)}`;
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
        backgroundColor: BOARD_BG,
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

  /** Centre the drawing at its current zoom (100% unless you zoomed). When the
   *  board can't grow enough (the screen's edge), zoom out just enough that the
   *  whole drawing shows, rather than cutting labels off at the edge. */
  const fit = (animate = true) => {
    const vp = viewport.current;
    const box = contentBox();
    if (!vp || !box) return;
    const vw = vp.clientWidth;
    const vh = vp.clientHeight;
    const z = manual.current ? view.current.z : Math.max(FIT_MIN, Math.min(1, vw / box.w, vh / box.h));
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
    return label ? Math.max(GAP_X, pillWidth(label) + 44) : GAP_X;
  };

  /** Vertical room below a parent: more when the arrow down to this item has a label (so the line still shows). */
  const gapYFor = (from: string, to: string) => {
    const a = arrows().find((x) => resolve(x.from) === from && x.to === to);
    return a?.text || a?.label ? GAP_Y + 30 : GAP_Y;
  };

  const place = (id: string, w: number, h: number): Rect => {
    const { x0, w: RW } = R.current;
    const RIGHT = x0 + RW;
    const parents = [...new Set(arrows().filter((a) => a.to === id).map((a) => resolve(a.from)).filter((p): p is string => !!p && p !== id && inRegion(p)))].map((p) => ({ id: p, r: pos.current.get(p)! }));
    if (parents.length >= 2) {
      const cx = parents.reduce((s, p) => s + p.r.x + p.r.w / 2, 0) / parents.length;
      return settle({ x: cx - w / 2, y: Math.max(...parents.map((p) => p.r.y + p.r.h + gapYFor(p.id, id))), w, h });
    }
    if (parents.length === 1) {
      const P = parents[0].r;
      const siblings = arrows()
        .filter((a) => resolve(a.from) === parents[0].id && a.to !== id && pos.current.has(a.to!) && inRegion(a.to!))
        .map((a) => pos.current.get(a.to!)!);
      const gx = gapFor(parents[0].id, id);
      if (!siblings.length) {
        if (P.x + P.w + gx + w <= RIGHT) return settle({ x: P.x + P.w + gx, y: P.y + P.h / 2 - h / 2, w, h });
        return settle({ x: P.x + P.w / 2 - w / 2, y: P.y + P.h + gapYFor(parents[0].id, id), w, h });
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
    if (b === null) return settle({ x: x0 + Math.max(0, (RW - w) / 2), y: R.current.y0, w, h });
    // A new row: centred under what is already there, so the board reads as one column.
    const mine = [...pos.current.entries()].filter(([pid]) => R.current.key === "" || inRegion(pid)).map(([, r]) => r);
    const lo = Math.min(...mine.map((r) => r.x));
    const hi = Math.max(...mine.map((r) => r.x + r.w));
    return settle({ x: Math.max(x0, lo + (hi - lo - w) / 2), y: b + GAP_Y * 0.8, w, h });
  };
  const flowMap = useRef(new Map<string, string>());

  const layout = (): boolean => {
    const nodes = itemsRef.current.filter((i) => NODE_TYPES.has(i.type));
    let placedAny = false;
    for (const it of nodes) {
      const el = nodeEls.current.get(it.id!);
      const r = pos.current.get(it.id!);
      if (el && r) {
        // a part that grew (a scene gains nodes, a structure cells) counts as
        // placed again, so the board grows and re-fits instead of cutting it off
        if (Math.abs(r.w - el.offsetWidth) > 1 || Math.abs(r.h - el.offsetHeight) > 1) placedAny = true;
        r.w = el.offsetWidth;
        r.h = el.offsetHeight;
      }
    }
    // Things grow after they're placed (a scene gains nodes, a graph a slider):
    // whatever was placed after them and now overlaps moves down out of the way,
    // so nothing ever sits on top of anything else.
    const placedIds = order.current.filter((id) => pos.current.has(id));
    for (let k = 1; k < placedIds.length; k++) {
      const r = pos.current.get(placedIds[k])!;
      for (let n = 0; n < 80; n++) {
        const hit = placedIds.slice(0, k).map((id) => pos.current.get(id)!).find((o) => overlaps(r, o));
        if (!hit) break;
        r.y = hit.y + hit.h + GAP_Y * 0.6;
        placedAny = true;
      }
      const it = nodes.find((x) => x.id === placedIds[k]);
      if (it) it.y = Math.round(r.y);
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

  const draw = () => {
    const bs = back.current;
    const fs = front.current;
    const frs = frames.current;
    const w = world.current;
    if (!bs || !fs || !w || !frs) return;
    if (!bs.querySelector("defs")) sv("defs", {}, bs).innerHTML = PATTERN_DEFS;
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
    /** A card: soft shadow and fill (faded in together), an ink outline (drawn), inner lines. */
    const card = (g: SVGGElement, d: string, fill: string, live: boolean, o: { shadow?: boolean; texture?: string; details?: string[]; width?: number; stroke?: string } = {}) => {
      const solid = sv("g", {}, g);
      if (o.shadow !== false) sv("path", { d, fill: INK, transform: "translate(0 3)" }, solid);
      sv("path", { d, fill }, solid);
      if (o.texture) sv("path", { d, fill: `url(#bp-${o.texture})` }, solid);
      const lines: SVGGeometryElement[] = [sv("path", { d, fill: "none", stroke: o.stroke ?? INK, "stroke-width": o.width ?? 1.8, "stroke-linejoin": "round" }, g)];
      for (const dd of o.details ?? []) lines.push(sv("path", { d: dd, fill: "none", stroke: o.stroke ?? INK, "stroke-width": 1.5, "stroke-linecap": "round", "stroke-linejoin": "round" }, g));
      if (live) drawShape(P, lines, solid);
    };

    for (const it of itemsRef.current) {
      const id = it.id!;

      if (it.type === "frame") {
        const fr = frameRect(id);
        if (!fr) continue;
        const k = fids.indexOf(id);
        const c = it.color && FILLS[it.color] ? it.color : CYCLE[k % CYCLE.length];
        keepGroup(id, `${fr.x},${fr.y},${fr.w},${fr.h}`, frs, (g, live) => {
          card(g, roundRect(fr.x, fr.y, fr.w, fr.h, 18), FILLS[c], live, { shadow: false, width: 1.5 });
          (g.firstChild as SVGElement | null)?.setAttribute("opacity", "0.55");
          const title = it.text ?? "";
          if (title) pillLabel(live ? P : null, g, title, fr.x + 22, fr.y + 26, { kind: "title", anchor: "start", color: STROKES[c] ?? INK });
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
          const style = fillStyleOf(it.fill);
          const fill = shape === "person" || style === "none" ? PAPER : FILLS[colour];
          keepGroup(id, `${r.x},${r.y},${r.w},${r.h},${shape},${fill},${style}`, bs, (g, live) => {
            g.setAttribute("transform", `translate(${r.x} ${r.y})`);
            const art = shapeArt(shape, r.w, r.h);
            card(g, art.outline, fill, live, { shadow: art.shadow, details: art.details, texture: style === "solid" || style === "none" ? undefined : style });
            if (live) traceIcon(el);
          });
        } else if (it.type === "table") {
          keepGroup(id, `${r.x},${r.y},${r.w},${r.h}`, bs, (g, live) => {
            const wr = w.getBoundingClientRect();
            const cells = [...el.querySelectorAll("td, th")].map((c) => c.getBoundingClientRect());
            if (!cells.length) return;
            const ys = [...new Set(cells.flatMap((c) => [Math.round((c.top - wr.top) / z), Math.round((c.bottom - wr.top) / z)]))].sort((a, b) => a - b);
            const x0 = r.x;
            const x1 = r.x + r.w;
            const y0 = ys[0];
            const y1 = ys[ys.length - 1];
            const head = Math.round((cells[0].bottom - wr.top) / z);
            const outline = roundRect(x0, y0, x1 - x0, y1 - y0, 12);
            const solid = sv("g", {}, g);
            sv("path", { d: outline, fill: INK, transform: "translate(0 3)" }, solid);
            sv("path", { d: outline, fill: PAPER }, solid);
            // the header row, tinted, inside the card's rounded top
            const clip = `bclip-${id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
            sv("clipPath", { id: clip }, solid).appendChild(sv("path", { d: outline }));
            sv("rect", { x: x0, y: y0, width: x1 - x0, height: head - y0, fill: FILLS.blue, "clip-path": `url(#${clip})` }, solid);
            const lines: SVGGeometryElement[] = [sv("path", { d: outline, fill: "none", stroke: INK, "stroke-width": 1.7 }, g)];
            for (const y of ys.slice(1, -1)) lines.push(sv("path", { d: `M${x0 + 1} ${y}H${x1 - 1}`, stroke: y === head ? INK : RULE, "stroke-width": y === head ? 1.4 : 1 }, g));
            if (live) drawShape(P, lines, solid, 2.2);
          });
        } else if (it.type === "graph") {
          // Axes first, then each curve with its dots and name, in order, then
          // the reference marks. A graph sent again draws only what is new.
          const instant = restored.current.has(id);
          if (!drawn.current.has(id)) {
            drawn.current.add(id);
            if (!instant) {
              el.querySelectorAll<SVGPathElement>("svg path.g-axis").forEach((p) => stroke(P, p, 2.4, 80, 420));
              el.querySelectorAll<SVGElement>("svg .g-grid, svg .g-ticks").forEach((d) => fadeIn(P, d, 160));
            }
          }
          const done = graphDone.current.get(id) ?? new Set<string>();
          graphDone.current.set(id, done);
          el.querySelectorAll<SVGGElement>("svg g.g-series, svg g.g-mark").forEach((g) => {
            const key = g.dataset.key ?? "";
            if (done.has(key)) return;
            done.add(key);
            if (instant) return;
            g.querySelectorAll<SVGPathElement>("path.g-line:not(.dashed)").forEach((p) => stroke(P, p, 1.3, 160, 1100));
            g.querySelectorAll<SVGElement>("path.g-line.dashed, path.g-markline, .g-dots").forEach((d) => fadeIn(P, d, 180));
            el.querySelectorAll<SVGElement>(`svg .g-labels [data-for="${CSS.escape(key)}"]`).forEach((d) => fadeIn(P, d, 180));
          });
        } else if (it.type === "icon" && !drawn.current.has(id)) {
          // The little object (or tile) pops in, then its name appears.
          drawn.current.add(id);
          const art = el.querySelector<HTMLElement>(".icon-art, .icon-tile");
          if (!restored.current.has(id) && art) popIn(P, art, 320, 0.4);
        } else if (it.type === "code" && !drawn.current.has(id)) {
          drawn.current.add(id);
          if (!restored.current.has(id)) {
            const head = el.querySelector<HTMLElement>(".code-head");
            popAt(el, performance.now() + P.busyFor, 360, 0.82);
            if (head) fadeIn(P, head, 140);
            el.querySelectorAll<HTMLElement>(".ln").forEach((ln) => revealIn(P, ln, Math.min(900, 160 + (ln.textContent?.length ?? 0) * 14)));
            const note = el.querySelector<HTMLElement>(".code-note");
            if (note) revealIn(P, note, 400);
          }
          written.current.add(id); // typed in, line by line
        } else if (it.type === "image" && !drawn.current.has(id)) {
          // The picture's frame pops in (the photo fades in as it arrives), then its caption.
          drawn.current.add(id);
          written.current.add(id);
          const instant = restored.current.has(id);
          if (!instant) popAt(el, performance.now() + P.busyFor, 420, 0.86);
          const cap = el.querySelector<HTMLElement>(".pic-caption");
          if (cap) typeHtml(P, cap, instant);
        } else if (it.type === "sequence" && !drawn.current.has(id)) {
          // Actors first, then each message in order with its label.
          drawn.current.add(id);
          written.current.add(id);
          // Re-sent with more messages: what was already drawn reappears at
          // once and only the new messages are drawn live.
          const done = restored.current.has(id) ? Infinity : seqDone.current.get(id) ?? 0;
          const fresh = done === 0;
          if (fresh) {
            el.querySelectorAll<HTMLElement>(".seq-actor").forEach((a) => popIn(P, a, 260, 0.5));
            const cap = el.querySelector<HTMLElement>(".graph-label");
            if (cap) typeHtml(P, cap);
          }
          const parts = [...el.querySelectorAll<SVGGElement>("g[data-part]")];
          parts.forEach((g, k) => {
            const live = k >= done;
            const col = g.dataset.color || INK;
            g.querySelectorAll(".b-label").forEach((l) => l.remove());
            if (live) drawGroup(P, g, col);
            const label = g.dataset.label;
            if (label) pillLabel(live ? P : null, g, label, Number(g.dataset.x), Number(g.dataset.y), { kind: g.dataset.kind === "note" ? "plain" : "pill" });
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
          if (!instantly) popAt(el, at, 460, 0.72);
          setTimeout(
            () =>
              whenPlaying(() => {
                if (!host) return;
                host.dataset.go = instantly ? "now" : "anim";
                host.__iso?.start(instantly);
              }),
            Math.max(0, at - performance.now()),
          );
        } else if (WIDGET_TYPES.has(it.type) && !started3d.current.has(id)) {
          // Widgets animate themselves; the pen only says when they start.
          // (Tracked like scenes, not by "drawn": a board restored with set()
          // marks everything drawn, and its widgets must still be started.)
          started3d.current.add(id);
          drawn.current.add(id);
          written.current.add(id);
          const instantly = restored.current.has(id);
          const [at] = instantly ? [performance.now()] : P.slot(650);
          // Widgets have no pen strokes of their own: they scale up into place.
          if (!instantly) popAt(el, at, 440, 0.6);
          setTimeout(
            () =>
              whenPlaying(() => {
                if (instantly) el.dataset.now = "1";
                el.dataset.go = "1";
              }),
            Math.max(0, at - performance.now()),
          );
        } else if (it.type === "model3d" && !started3d.current.has(id)) {
          started3d.current.add(id);
          drawn.current.add(id);
          written.current.add(id);
          const host = el.querySelector<HTMLDivElement & { __m3d?: Model3D }>(".m3d");
          const instantly = restored.current.has(id);
          const [at] = instantly ? [performance.now()] : P.slot(900 + (it.objects?.length ?? 0) * 140);
          if (!instantly) popAt(el, at, 460, 0.72);
          setTimeout(
            () =>
              whenPlaying(() => {
                if (!host) return;
                host.dataset.go = instantly ? "now" : "anim";
                host.__m3d?.start(instantly);
              }),
            Math.max(0, at - performance.now()),
          );
        }
        // Then the words, at reading pace.
        if (!written.current.has(id)) {
          written.current.add(id);
          // Words and formulas have no outline to draw: they scale up as they are written.
          if ((it.type === "write" || it.type === "formula") && !restored.current.has(id)) popAt(el, performance.now() + P.busyFor, 340, 0.78);
          if (it.type === "formula") reveal(P, el);
          else if (it.type === "icon") {
            const name = el.querySelector<HTMLElement>(".icon-label");
            if (name) typeHtml(P, name, restored.current.has(id));
          } else if (it.type === "graph") {
            // Only the caption is written; the plot itself was drawn above.
            const cap = el.querySelector<HTMLElement>(".graph-label");
            if (cap) typeHtml(P, cap, restored.current.has(id));
          } else typeHtml(P, el, restored.current.has(id));
          P.pause(90);
        }
        continue;
      }

      if (it.type === "group") {
        const members = (it.targets ?? []).map((t) => get(t)).filter((m): m is NonNullable<typeof m> => !!m);
        if (!members.length) continue;
        const x0 = Math.min(...members.map((m) => m.r.x)) - 20;
        const y0 = Math.min(...members.map((m) => m.r.y)) - 26;
        const x1 = Math.max(...members.map((m) => m.r.x + m.r.w)) + 20;
        const y1 = Math.max(...members.map((m) => m.r.y + m.r.h)) + 20;
        const col = STROKES[it.color ?? "gray"] ?? STROKES.gray;
        keepGroup(id, `${x0},${y0},${x1},${y1}`, bs, (g, live) => {
          const line = sv("path", { d: roundRect(x0, y0, x1 - x0, y1 - y0, 16), fill: "none", stroke: col, "stroke-width": 1.5, "stroke-dasharray": "7 6", "stroke-linecap": "round", opacity: 0.85 }, g);
          if (live) stroke(P, line, 1.6, 200, 1000);
          if (it.text) pillLabel(live ? P : null, g, it.text, x0 + 18, y0, { kind: "caps", anchor: "start", color: col, fill: BOARD_BG });
        });
        continue;
      }

      if (it.type === "arrow") {
        const a = endOf(it.from);
        const b = endOf(it.to);
        if (!a || !b || a.id === b.id) continue;
        const wire = a.item.type === "frame" || b.item.type === "frame";
        const col = STROKES[it.color ?? (wire ? "violet" : "black")] ?? INK;
        const dash: Record<string, string> = it.dashed ? { "stroke-dasharray": "7 6" } : {};
        if (wire) {
          // Panels are joined by a soft sagging wire with a plug at each end.
          keepGroup(id, `${a.r.x},${a.r.y},${a.r.w},${a.r.h}>${b.r.x},${b.r.y},${b.r.w},${b.r.h}`, frs, (g, live) => {
            const right = b.r.x > a.r.x;
            const y = Math.min(a.r.y + 120, a.r.y + a.r.h / 2);
            const p0: [number, number] = [right ? a.r.x + a.r.w : a.r.x, y];
            const p1: [number, number] = [right ? b.r.x : b.r.x + b.r.w, Math.min(b.r.y + 120, b.r.y + b.r.h / 2)];
            const mid: [number, number] = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2 + 26];
            const c: [number, number] = [2 * mid[0] - (p0[0] + p1[0]) / 2, 2 * mid[1] - (p0[1] + p1[1]) / 2];
            const line = sv("path", { d: `M${p0[0]} ${p0[1]}Q${c[0]} ${c[1]} ${p1[0]} ${p1[1]}`, fill: "none", stroke: col, "stroke-width": 2.6, "stroke-linecap": "round", ...dash }, g);
            const plugs = sv("g", {}, g);
            for (const pt of [p0, p1]) sv("circle", { cx: pt[0], cy: pt[1], r: 5.5, fill: col, stroke: PAPER, "stroke-width": 2 }, plugs);
            if (live) {
              stroke(P, line, 1.3, 200, 1000);
              fadeIn(P, plugs, 160);
            }
            const label = it.text || it.label;
            if (label) pillLabel(live ? P : null, g, label, mid[0], mid[1] - 18);
          });
          continue;
        }
        keepGroup(id, `${a.id}:${a.r.x},${a.r.y},${a.r.w},${a.r.h}>${b.id}:${b.r.x},${b.r.y},${b.r.w},${b.r.h}`, fs, (g, live) => {
          const geo = route(a, b, [...pos.current.entries()].filter(([k]) => k !== a.id && k !== b.id).map(([, r]) => r));
          // stop the line under the arrowhead, so the tip stays sharp
          const back = (tip: [number, number], ang: number, k = 7): [number, number] => [tip[0] - k * Math.cos(ang), tip[1] - k * Math.sin(ang)];
          const e1 = back(geo.p1, geo.angEnd);
          const e0 = it.both ? back(geo.p0, geo.angStart) : geo.p0;
          const d = geo.curve ? `M${e0[0]} ${e0[1]}Q${2 * geo.curve[0] - (geo.p0[0] + geo.p1[0]) / 2} ${2 * geo.curve[1] - (geo.p0[1] + geo.p1[1]) / 2} ${e1[0]} ${e1[1]}` : `M${e0[0]} ${e0[1]}L${e1[0]} ${e1[1]}`;
          const line = sv("path", { d, fill: "none", stroke: col, "stroke-width": 1.9, "stroke-linecap": "round", ...dash }, g);
          const heads = sv("g", {}, g);
          const head = (tip: [number, number], ang: number) => {
            const L = 11;
            const Wd = 5.6;
            const bx = tip[0] - L * Math.cos(ang);
            const by = tip[1] - L * Math.sin(ang);
            const px = -Math.sin(ang) * Wd;
            const py = Math.cos(ang) * Wd;
            sv("path", { d: `M${tip[0]} ${tip[1]}L${bx + px} ${by + py}L${bx - px} ${by - py}Z`, fill: col, stroke: col, "stroke-width": 1.6, "stroke-linejoin": "round" }, heads);
          };
          head(geo.p1, geo.angEnd);
          if (it.both) head(geo.p0, geo.angStart);
          if (live) {
            stroke(P, line, 1.25, 160, 1000);
            fadeIn(P, heads, 120);
          }
          const label = it.text || it.label;
          if (label) {
            // On the line when the line still shows around it; otherwise above a
            // flat arrow, or beside a short upright one.
            const len = Math.hypot(geo.p1[0] - geo.p0[0], geo.p1[1] - geo.p0[1]);
            const flat = Math.abs(geo.p1[1] - geo.p0[1]) < Math.abs(geo.p1[0] - geo.p0[0]);
            const pw = pillWidth(label);
            if (flat) pillLabel(live ? P : null, g, label, geo.mid[0], pw + 30 < len ? geo.mid[1] : geo.mid[1] - 18);
            else if (len >= 64) pillLabel(live ? P : null, g, label, geo.mid[0], geo.mid[1]);
            else pillLabel(live ? P : null, g, label, geo.mid[0] + pw / 2 + 9, geo.mid[1]);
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
          setTimeout(
            () =>
              whenPlaying(() => {
                host.__m3d?.focus(on);
                host.__iso?.focus(on);
              }),
            Math.max(0, at - performance.now()),
          );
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
            ? STROKES[it.color ?? "orange"] ?? STROKES.orange
            : it.type === "check"
              ? STROKES.green
              : it.type === "circle"
                ? STROKES[it.color ?? "red"] ?? STROKES.red
                : STROKES.red;
        keepGroup(id, key, fs, (g, live) => {
          const o = { fill: "none", stroke: col, "stroke-width": it.type === "circle" ? 2.2 : 2.8, "stroke-linecap": "round", "stroke-linejoin": "round" };
          const cy = tr.y + tr.h / 2;
          const marks: SVGGeometryElement[] = [];
          if (it.type === "circle") marks.push(sv("path", { d: roundRect(tr.x - 10, tr.y - 8, tr.w + 20, tr.h + 16, 16), ...o }, g));
          else if (kind === "underline") marks.push(sv("path", { d: `M${tr.x + 3} ${tr.y + tr.h + 5}L${tr.x + tr.w - 3} ${tr.y + tr.h + 5}`, ...o }, g));
          else if (it.type === "cross_out") marks.push(sv("path", { d: `M${tr.x - 4} ${cy + 5}L${tr.x + tr.w + 4} ${cy - 5}`, ...o }, g));
          else if (it.type === "check") {
            const x = tr.x + tr.w + 12;
            marks.push(sv("path", { d: `M${x} ${cy}L${x + 7} ${cy + 8}L${x + 21} ${cy - 11}`, ...o }, g));
          } else if (it.type === "mark") {
            const x = tr.x + tr.w + 12;
            marks.push(sv("path", { d: `M${x} ${cy - 8}L${x + 16} ${cy + 8}M${x + 16} ${cy - 8}L${x} ${cy + 8}`, ...o }, g));
          }
          if (live) for (const m of marks) stroke(P, m, 1.1, 160, 700);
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
    if (front.current && !pen.current.tip) pen.current.tip = makeTip(front.current);
    const vp = viewport.current;
    if (!vp) return;
    const ro = new ResizeObserver(() => {
      if (!manual.current) fit(false);
    });
    ro.observe(vp);
    // Sizes and label widths depend on the board's fonts: lay out again once they're in.
    void Promise.all([document.fonts?.ready, boardFontsReady]).then(() => relayout());
    return () => ro.disconnect();
  }, []);

  const nodes = items.filter((i) => NODE_TYPES.has(i.type));
  return (
    <div className="canvas" ref={viewport} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <div className="world" ref={world}>
        <svg className="layer frames" ref={frames} width="1" height="1" />
        <svg className="layer back" ref={back} width="1" height="1" />
        {nodes.map((it) => (
          <NodeGuard key={it.id} item={it}>
            <Node item={it} onAsk={onAsk} refFn={(el) => (el ? nodeEls.current.set(it.id!, el) : nodeEls.current.delete(it.id!))} />
          </NodeGuard>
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

/** A clicked item's name in a question about it, and where it sits. */
export function askName(it: BoardItem): string {
  if (it.type === "code") return `this code: ${(it.text ?? "").split("\n")[0].slice(0, 60)}`;
  return askLabel(it).slice(0, 80);
}
export const askWhere = (it: BoardItem, board = "the board") => (it.type === "model3d" || it.type === "scene" ? "the 3D scene" : board);

/**
 * A graph, drawn for real: titled axes with units and tick numbers, light
 * gridlines and a zero line, every curve computed from its formula (or drawn
 * through its points, as spikes for a spectrum or dots for samples) with its
 * name at its end, and labelled reference lines. Built by ./plot.
 */
function drawPlot(s: SVGSVGElement, spec: GraphSpec) {
  const m = buildPlot(spec);
  s.replaceChildren();
  s.setAttribute("width", String(m.W));
  s.setAttribute("height", String(m.H));
  s.setAttribute("viewBox", `0 0 ${m.W} ${m.H}`);
  const { x0, y0, x1, y1 } = m.box;
  const colour = (c: string, dflt: string) => STROKES[c] ?? (/^#[0-9a-f]{3,8}$/i.test(c) ? c : dflt);
  const words = (parent: Element, text: string, x: number, y: number, anchor: string, cls: string, fill?: string) => {
    const t = sv("text", { x, y, "text-anchor": anchor, class: cls, ...(fill ? { fill } : {}) }, parent);
    t.textContent = text;
    return t;
  };
  const grid = sv("g", { class: "g-grid" }, s);
  for (const t of m.yTicks) if (Math.abs(t.at - y1) > 0.5) sv("path", { d: `M${x0} ${t.at}H${x1}`, stroke: RULE, "stroke-width": 1 }, grid);
  if (m.zeroY !== null) sv("path", { d: `M${x0} ${m.zeroY}H${x1}`, stroke: "#a99c88", "stroke-width": 1.2, "stroke-dasharray": "5 4" }, grid);
  sv("path", { d: `M${x0} ${y0 - 6}V${y1}H${x1 + 6}`, class: "g-axis", fill: "none", stroke: INK, "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round" }, s);
  const ticks = sv("g", { class: "g-ticks" }, s);
  for (const t of m.xTicks) {
    sv("path", { d: `M${t.at} ${y1}v4`, stroke: INK, "stroke-width": 1.2 }, ticks);
    words(ticks, t.label, t.at, y1 + 16, "middle", "g-tick");
  }
  for (const t of m.yTicks) {
    sv("path", { d: `M${x0} ${t.at}h-4`, stroke: INK, "stroke-width": 1.2 }, ticks);
    words(ticks, t.label, x0 - 7, t.at + 3.5, "end", "g-tick");
  }
  if (m.xTitle) words(ticks, m.xTitle, (x0 + x1) / 2, m.H - 5, "middle", "g-title");
  if (m.yTitle) words(ticks, m.yTitle, 4, y0 - 11, "start", "g-title");
  m.series.forEach((sr, k) => {
    const col = colour(sr.color, STROKES.blue);
    const g = sv("g", { class: "g-series", "data-key": `s:${sr.name || k}` }, s);
    if (sr.d) {
      const attrs: Record<string, string | number> = { d: sr.d, class: `g-line${sr.dashed ? " dashed" : ""}`, fill: "none", stroke: col, "stroke-width": sr.style === "stems" ? 2 : 2.4, "stroke-linecap": "round", "stroke-linejoin": "round" };
      if (sr.dashed) attrs["stroke-dasharray"] = "6 5";
      sv("path", attrs, g);
    }
    if (sr.dots.length) {
      const dots = sv("g", { class: "g-dots" }, g);
      for (const [x, y] of sr.dots) sv("circle", { cx: x, cy: y, r: sr.style === "line" ? 3 : 3.6, fill: sr.style === "stems" ? col : PAPER, stroke: col, "stroke-width": 1.8 }, dots);
    }
  });
  m.marks.forEach((mk, k) => {
    const col = colour(mk.color, STROKES.gray);
    const g = sv("g", { class: "g-mark", "data-key": `m:${mk.label?.text ?? k}` }, s);
    sv("path", { d: mk.d, class: "g-markline", stroke: col, "stroke-width": 1.4, "stroke-dasharray": "3 4", fill: "none" }, g);
  });
  // Every name on top of every curve, so no curve hides a label.
  const names = sv("g", { class: "g-labels" }, s);
  m.series.forEach((sr, k) => {
    if (sr.label) words(names, sr.label.text, sr.label.x, sr.label.y, sr.label.anchor, "g-name", colour(sr.color, STROKES.blue)).setAttribute("data-for", `s:${sr.name || k}`);
  });
  m.marks.forEach((mk, k) => {
    if (mk.label) words(names, mk.label.text, mk.label.x, mk.label.y, mk.label.anchor, "g-name", colour(mk.color, STROKES.gray)).setAttribute("data-for", `m:${mk.label.text ?? k}`);
  });
  const riders = sv("g", { class: "g-follow" }, s);
  for (const f of m.follow) {
    const col = colour(f.color, STROKES.blue);
    const g = sv("g", {}, riders);
    sv("path", { class: "g-foot", stroke: col, "stroke-width": 1.4, "stroke-dasharray": "3 4", fill: "none", opacity: 0.7 }, g);
    sv("circle", { r: 6, fill: col, stroke: PAPER, "stroke-width": 2 }, g);
    if (f.text) words(g, f.text, 0, 0, "start", "g-name", col);
  }
  placeRiders(riders, m);
  if (m.errors.length && !m.series.length) words(s, `couldn't plot: ${m.errors[0]}`, (x0 + x1) / 2, (y0 + y1) / 2, "middle", "g-error");
}

/** Move the dots that ride on the curves to where they are now. */
function placeRiders(riders: Element, m: ReturnType<typeof buildPlot>) {
  Array.from(riders.children).forEach((g, i) => {
    const f = m.follow[i];
    (g as SVGGElement).style.display = f ? "" : "none";
    if (!f) return;
    const [x, y] = [f.x.toFixed(2), f.y.toFixed(2)];
    const [foot, dot, name] = Array.from(g.children);
    foot.setAttribute("d", `M${x} ${y}V${f.foot}`);
    dot.setAttribute("cx", x);
    dot.setAttribute("cy", y);
    if (!name) return;
    const left = f.x > (m.box.x0 + m.box.x1) / 2;
    name.setAttribute("text-anchor", left ? "end" : "start");
    name.setAttribute("x", (f.x + (left ? -11 : 11)).toFixed(1));
    name.setAttribute("y", Math.max(m.box.y0 + 10, f.y - 9).toFixed(1));
  });
}

/** The same graph a moment later: its curves, marks and dots move, everything else stands still. */
function movePlot(s: SVGSVGElement, m: ReturnType<typeof buildPlot>) {
  const series = s.querySelectorAll<SVGGElement>("g.g-series");
  m.series.forEach((sr, k) => {
    const g = series[k];
    const p = g?.querySelector<SVGPathElement>("path.g-line");
    // a curve the pen is still drawing is left to the pen
    if (!p || p.style.strokeDashoffset || p.getAttribute("d") === sr.d) return;
    p.setAttribute("d", sr.d);
    g.querySelectorAll("circle").forEach((c, i) => {
      if (!sr.dots[i]) return;
      c.setAttribute("cx", String(sr.dots[i][0]));
      c.setAttribute("cy", String(sr.dots[i][1]));
    });
  });
  const marks = s.querySelectorAll<SVGGElement>("g.g-mark");
  m.marks.forEach((mk, k) => marks[k]?.querySelector("path")?.setAttribute("d", mk.d));
  // names drift after their curves instead of hopping from one free spot to the next
  const names = s.querySelectorAll<SVGTextElement>("g.g-labels text");
  const want = [...m.series.filter((x) => x.label).map((x) => x.label!), ...m.marks.filter((x) => x.label).map((x) => x.label!)];
  if (names.length === want.length)
    want.forEach((l, i) => {
      const t = names[i];
      if (t.getAttribute("text-anchor") !== l.anchor) return;
      for (const [k, v] of [["x", l.x], ["y", l.y]] as const) {
        const at = Number(t.getAttribute(k));
        if (Math.abs(v - at) > 0.2) t.setAttribute(k, (at + (v - at) * 0.14).toFixed(2));
      }
    });
  const riders = s.querySelector("g.g-follow");
  if (riders) placeRiders(riders, m);
}

/** A graph at one moment of what it plays, on axes that hold for all of it. */
function playedGraph(item: BoardItem, params: Record<string, number>, play: Play | null): { at: (v: number) => GraphSpec; closed: boolean } {
  const spec = { ...item, params } as GraphSpec;
  if (!play) return { at: () => spec, closed: true };
  const y = spec.axes?.y;
  const models = Array.from({ length: 13 }, (_, i) => buildPlot({ ...spec, live: { name: play.name, v: play.from + ((play.to - play.from) * i) / 12 } }));
  const fixed = Number.isFinite(Number(y?.from ?? NaN)) && Number.isFinite(Number(y?.to ?? NaN));
  const axes = fixed ? spec.axes : { ...spec.axes, y: { ...y, from: Math.min(...models.map((m) => m.yRange[0])), to: Math.max(...models.map((m) => m.yRange[1])) } };
  const shape = (m: (typeof models)[number]) => JSON.stringify([m.series.map((s) => s.d), m.marks.map((k) => k.d), m.follow.map((f) => [Math.round(f.x), Math.round(f.y)])]);
  return { at: (v) => ({ ...spec, axes, live: { name: play.name, v } }), closed: shape(models[0]) === shape(models[12]) };
}

/**
 * One drawing that fails (a widget given data it can't use) must not take the
 * whole board down with it: it is left out and everything else stays.
 */
class NodeGuard extends Component<{ item: BoardItem; children: ReactNode }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { failed: String(e) };
  }
  componentDidCatch(e: unknown) {
    console.warn(`board item "${this.props.item.id}" (${this.props.item.type}) failed to draw:`, e);
  }
  componentDidUpdate(prev: { item: BoardItem }) {
    // Sent again (a new state of the same item): try drawing it again.
    if (this.state.failed && prev.item !== this.props.item) this.setState({ failed: null });
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Node({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem, at?: AskAt) => void }) {
  const graphRef = useRef<SVGSVGElement>(null);
  const seqRef = useRef<SVGSVGElement>(null);
  // a graph's params, moved live by its sliders
  const [graphParams, setGraphParam] = useParams(item);
  // ...or by itself, when the lesson plays one
  const graphHost = useRef<HTMLElement | null>(null);
  const graphNow = useRef<number | null>(null);
  const graphPlay = useMemo(() => (item.type === "graph" ? playOf(item, !!item.follow) : null), [item]);
  const graph = useMemo(() => (item.type === "graph" ? playedGraph(item, graphParams, graphPlay) : null), [item, graphParams, graphPlay]);
  // Click a drawing to ask about it (but not when selecting words to drill into).
  const ask = onAsk
    ? {
        onClick: (e: React.MouseEvent) => {
          if (window.getSelection()?.toString().trim()) return;
          onAsk(item, { x: e.clientX, y: e.clientY });
        },
        title: `Ask Maven about "${askLabel(item).slice(0, 60)}"`,
      }
    : {};
  const askCls = onAsk ? " askable" : "";

  // Sequence diagram body: dashed lifelines, then each message as a clean
  // arrow (its label is added by the canvas when the pen reaches it).
  const seq = item.type === "sequence" ? sequenceGeometry(item) : null;
  useLayoutEffect(() => {
    if (!seq || !seqRef.current) return;
    const s = seqRef.current;
    s.replaceChildren();
    const life = sv("g", {}, s);
    for (const x of seq.xs) sv("path", { d: `M${x} 0V${seq.H}`, stroke: RULE, "stroke-width": 1.4, "stroke-dasharray": "4 5", "stroke-linecap": "round" }, life);
    seq.msgs.forEach((m) => {
      const g = sv("g", {}, s);
      g.dataset.part = "msg";
      const col = STROKES[m.color ?? "black"] ?? INK;
      g.dataset.color = col;
      const line = { fill: "none", stroke: col, "stroke-width": 1.9, "stroke-linecap": "round", "stroke-linejoin": "round", ...(m.dashed ? { "stroke-dasharray": "7 6" } : {}) };
      const head = (tx: number, ty: number, ang: number) => {
        const bx = tx - 10.5 * Math.cos(ang);
        const by = ty - 10.5 * Math.sin(ang);
        const px = -Math.sin(ang) * 5.2;
        const py = Math.cos(ang) * 5.2;
        sv("path", { d: `M${tx} ${ty}L${bx + px} ${by + py}L${bx - px} ${by - py}Z`, fill: col, stroke: col, "stroke-width": 1.5, "stroke-linejoin": "round" }, g);
      };
      if (m.note) {
        // a sticky note over the lifeline
        g.dataset.kind = "note";
        g.dataset.color = INK;
        sv("path", { d: roundRect(m.x1 - m.w / 2, m.y - 15, m.w, 30, 8), fill: FILLS.yellow, stroke: INK, "stroke-width": 1.4 }, g);
        g.dataset.label = m.note;
        g.dataset.x = String(m.x1);
        g.dataset.y = String(m.y);
      } else if (m.x1 === m.x2) {
        // Message to itself: a small loop on the right.
        const x = m.x1;
        sv("path", { d: `M${x + 3} ${m.y - 6}C${x + 44} ${m.y - 6} ${x + 44} ${m.y + 16} ${x + 9} ${m.y + 16}`, ...line }, g);
        head(x + 3, m.y + 16, Math.PI);
        if (m.text) Object.assign(g.dataset, { label: m.text, x: String(x + 50 + pillWidth(m.text) / 2), y: String(m.y + 5) });
      } else {
        const dir = m.x2 > m.x1 ? 1 : -1;
        const a = m.x1 + dir * 6;
        const b = m.x2 - dir * 6;
        sv("path", { d: `M${a} ${m.y}L${b - dir * 7} ${m.y}`, ...line }, g);
        head(b, m.y, dir > 0 ? 0 : Math.PI);
        if (m.text) Object.assign(g.dataset, { label: m.text, x: String((a + b) / 2), y: String(m.y - 15) });
      }
    });
  }, [item]);

  // Layout effect: the paths must exist before the canvas schedules them on the pen.
  useLayoutEffect(() => {
    if (item.type !== "graph" || !graphRef.current) return;
    drawPlot(graphRef.current, graph!.at(graphNow.current ?? graphPlay?.from ?? 0));
  }, [item, graphParams]);
  useMotion(
    graphPlay,
    graph?.closed ?? true,
    graphHost,
    (m) => {
      graphNow.current = m.v;
      if (graphRef.current && graph) movePlot(graphRef.current, buildPlot(graph.at(m.v)));
    },
    // drawn in: the pen has finished every curve
    (el) => Array.from(el.querySelectorAll<SVGElement>("path.g-line, path.g-axis")).every((p) => !p.style.strokeDashoffset && !p.style.opacity),
  );

  const ink = item.type === "write" && item.color && STROKES[item.color] ? { color: STROKES[item.color] } : {};

  if (item.type === "icon") {
    // The scene library's own little 3D object (database, laptop, attacker…),
    // or a soft tile with a line icon when the library has none.
    const col = item.color && FILLS[item.color] ? item.color : undefined;
    const still = stillObject(item.icon, 78, iconMarkup, col) ?? stillObject(item.text, 78, iconMarkup, col);
    const Ico = still ? null : findIcon(item.icon) ?? findIcon(item.text);
    return (
      <div ref={refFn} data-id={item.id} className={`node icon-item${askCls}`} {...ask}>
        {still ? (
          <div className="icon-art" style={{ width: still.w, height: still.h }} dangerouslySetInnerHTML={{ __html: still.svg }} />
        ) : (
          <div className="icon-tile" style={{ background: FILLS[col ?? "blue"] }}>
            {Ico ? <Ico size={30} color={INK} strokeWidth={1.9} /> : <span className="icon-missing">?</span>}
          </div>
        )}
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
            const col = a.color && FILLS[a.color] ? a.color : undefined;
            const still = stillObject(a.icon, 50, iconMarkup, col) ?? stillObject(a.name, 50, iconMarkup, col);
            const Ico = still ? null : findIcon(a.icon) ?? findIcon(a.name) ?? findIcon("user");
            return (
              <div key={i} className="seq-actor" style={{ width: seq.colW }}>
                {still ? (
                  <div className="icon-art small" style={{ width: still.w, height: still.h }} dangerouslySetInnerHTML={{ __html: still.svg }} />
                ) : (
                  <div className="icon-tile small" style={{ background: FILLS[col ?? CYCLE[i % CYCLE.length]] }}>
                    {Ico && <Ico size={22} color={INK} strokeWidth={1.9} />}
                  </div>
                )}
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
  if (item.type === "image") return <PictureNode item={item} refFn={refFn} />;
  if (WIDGET_TYPES.has(item.type)) return <WidgetNode item={item} refFn={refFn} onAsk={onAsk} />;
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
      <div
        ref={(el) => {
          graphHost.current = el;
          refFn(el);
        }}
        data-id={item.id}
        className="node graph"
      >
        <svg ref={graphRef} width={PLOT_W} height={PLOT_H} />
        {graphPlay && <PlayBar play={graphPlay} />}
        <Sliders specs={slidersOf(item).filter((x) => x.name !== graphPlay?.name)} values={graphParams} onChange={setGraphParam} />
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

// ---------------------------------------------------------------- real pictures

/** Its frame has a fixed size, so the board lays it out before the photo arrives. */
const PIC_W = 300;
const PIC_H = 200;

/**
 * A real photo or diagram from Wikipedia / Wikimedia Commons, found by its
 * "query". Click it to open the page it came from; the page is also added to
 * the lesson's sources.
 */
function PictureNode({ item, refFn }: { item: BoardItem; refFn: (el: HTMLElement | null) => void }) {
  const [pic, setPic] = useState<Picture | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const query = (item.query ?? item.text ?? "").trim();
  useEffect(() => {
    let live = true;
    setPic(undefined);
    setLoaded(false);
    if (!query) {
      setPic(null);
      return;
    }
    api
      .findPicture(query)
      .then((p) => {
        if (!live) return;
        setPic(p ?? null);
        if (p) void emit("lesson:picture", { url: p.page, title: p.title, image: p.url, query, caption: item.text ?? "", credit: p.credit }).catch(() => {});
      })
      .catch(() => live && setPic(null));
    return () => {
      live = false;
    };
  }, [query]);
  return (
    <figure ref={refFn as (el: HTMLElement | null) => void} data-id={item.id} className={`node picture${pic ? " found" : ""}`} style={{ width: PIC_W }}>
      <div className="pic-frame" style={{ height: PIC_H }} onClick={() => pic && void api.openUrl(pic.page)} title={pic ? `Open ${pic.title}` : undefined}>
        {pic === undefined && <div className="pic-wait" />}
        {pic === null && <div className="pic-none">No picture found for “{query}”</div>}
        {pic && (
          <img src={pic.url} alt={item.text ?? query} crossOrigin="anonymous" referrerPolicy="no-referrer" className={loaded ? "in" : ""} onLoad={() => setLoaded(true)} onError={() => setPic(null)} draggable={false} />
        )}
      </div>
      {item.text && <figcaption className="pic-caption">{item.text}</figcaption>}
      {pic && <div className="pic-credit">{pic.credit}</div>}
    </figure>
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
  let colW = Math.max(132, ...actors.map((a) => pillWidth(a.name, "plain") + 40));
  for (const st of (item.steps ?? []).slice(0, 14)) {
    if (st.note || !st.text) continue;
    const span = Math.abs(col(st.to) - col(st.from)) || 1;
    colW = Math.max(colW, (pillWidth(st.text) + 30) / span);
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

function Model3DNode({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem, at?: AskAt) => void }) {
  const host = useRef<HTMLDivElement & { __m3d?: Model3D }>(null);
  const labels = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(item);
  latest.current = item;
  const ask = useRef(onAsk);
  ask.current = onAsk;
  // where the last press landed: the chat bubble opens there
  const pressed = useRef<AskAt>({ x: 0, y: 0 });
  // Built once per scene; the same scene sent again with more parts is updated in place.
  useEffect(() => {
    let dead = false;
    let m: Model3D | null = null;
    const h = host.current;
    const l = labels.current;
    if (!h || !l) return;
    void import("./model3d")
      .then(({ mountModel }) => mountModel(h, l, latest.current, (label) => ask.current?.({ type: "model3d", text: label, id: latest.current.id }, pressed.current)))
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
    <div ref={refFn} data-id={item.id} className="node model3d" onPointerDownCapture={(e) => (pressed.current = { x: e.clientX, y: e.clientY })}>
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

function SceneNode({ item, refFn, onAsk }: { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: (it: BoardItem, at?: AskAt) => void }) {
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
        onPick: (label, at) => ask.current?.({ type: "scene", text: label, id: item.id }, { x: at.x, y: at.y, part: at.id }),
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
      <div className="m3d-hint">drag to turn · pinch to zoom · click a part to ask</div>
    </div>
  );
}
