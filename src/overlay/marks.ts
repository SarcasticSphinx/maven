// Maven's marks on your real screen: a teacher's pen, highlighter and sticky
// notes on the page you're reading.
//
// Every mark is pinned to the page. It arrives in page space (global screen
// points as they were when the page was read) and the whole layer is moved
// with the page as it scrolls (the helper follows the window frame by frame),
// clipped to the part of the window that shows the page, with holes where
// other windows cover it. A read after scrolling can move a mark (the page
// reflowed), lose it (its words are gone) or find it again.
//
// The marks: highlight (a marker sweep), underline, circle (a hand-drawn loop
// that overshoots its start), box, strike, bracket (a brace in the margin with
// a label), tick and cross, number (a circled step number), note (handwriting
// in the margin with a line to the words), sticky (a paper note stuck beside
// it), write (handwriting on the page itself) and arrow (from one thing to
// another, or from a label to the thing).

import { Pen, fadeIn, finishAll, fontReady, inkable, labelWidth, stroke, writeLabel } from "../board/pen";
import { type Rect, type Room, bottom, cx, cy, gap, inflate, nearestPoint, overlap, place, right, roomAfter, union } from "./layout";

export type { Rect } from "./layout";

export type Mark = {
  id: string;
  type: string;
  /** The words (or the picture) it marks, page space. */
  rects?: Rect[] | null;
  /** The whole lines those words are on. */
  lineRects?: Rect[] | null;
  /** The picture's number when it marks a picture. */
  figure?: number | null;
  /** Where an arrow points. */
  to?: Rect[] | null;
  toLines?: Rect[] | null;
  label?: string | null;
  color?: string | null;
  /** A spot inside the picture (fractions of its width and height). */
  at?: [number, number] | null;
  size?: number | null;
  /** A number mark's number. */
  n?: number | null;
};

export type DrawMsg = {
  gen?: number;
  shapes: Mark[];
  obstacles?: Rect[] | null;
  figures?: Rect[] | null;
  area?: Rect | null;
  delta?: { x: number; y: number } | null;
  /** The page's background, 0 (black) to 255 (white). */
  background?: number | null;
};

/** Where the page is now (global points): the helper's tracker. */
export type TrackMsg = { dx: number; dy: number; clip?: number[] | null; holes?: number[][] | null; show?: boolean; stopped?: boolean };

/** What a read after scrolling found. */
export type MarksNews = { moved?: { id: string; rects: Rect[] }[]; lost?: string[]; found?: string[] };

const SVGNS = "http://www.w3.org/2000/svg";
/** More than this and the oldest fade away: a page full of marks teaches nothing. */
const MAX_MARKS = 18;

// ---------------------------------------------------------------- inks

const PEN_LIGHT: Record<string, string> = {
  accent: "#d9603b", red: "#e03131", green: "#2b8a3e", blue: "#1971c2", purple: "#7048e8", orange: "#e8590c", yellow: "#e67700", pink: "#d6336c", black: "#212529",
};
const PEN_DARK: Record<string, string> = {
  accent: "#f4a582", red: "#ff6b6b", green: "#69db7c", blue: "#74c0fc", purple: "#b197fc", orange: "#ffa94d", yellow: "#ffd43b", pink: "#faa2c1", black: "#f1f3f5",
};
const MARKER: Record<string, string> = {
  accent: "#ffb38a", red: "#ff8787", green: "#69db7c", blue: "#74c0fc", purple: "#b197fc", orange: "#ffa94d", yellow: "#ffe14d", pink: "#f783ac", black: "#adb5bd",
};
const PAPER: Record<string, string> = {
  accent: "#ffe3d3", red: "#ffd6d6", green: "#d8f5dd", blue: "#d6ecff", purple: "#e9e0ff", orange: "#ffe3c4", yellow: "#fff1a3", pink: "#ffd8e8", black: "#eef0f2",
};
const ALIAS: Record<string, string> = {
  violet: "purple", magenta: "pink", gold: "yellow", amber: "yellow", teal: "blue", cyan: "blue", navy: "blue", sky: "blue", lime: "green",
  gray: "black", grey: "black", dark: "black", maven: "accent", brand: "accent", default: "",
};
/** A teacher's habits: the highlighter is yellow, a mistake is red, a tick green, notes in blue ink. */
const DEFAULT_COLOR: Record<string, string> = {
  highlight: "yellow", underline: "accent", circle: "accent", box: "accent", strike: "red", bracket: "accent", arrow: "accent",
  note: "blue", sticky: "yellow", write: "blue", tick: "green", cross: "red", number: "accent",
};
const STICKY_INK = "#2b2f33";

// ---------------------------------------------------------------- drawing helpers

type P = [number, number];
const f = (n: number) => (Number.isFinite(n) ? n.toFixed(1) : "0");

/** A smooth line through the points (Catmull-Rom as cubic Béziers). */
function through(pts: P[], closed = false): string {
  if (pts.length < 2) return "";
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  const at = (i: number) => (closed ? pts[(i + pts.length) % pts.length] : pts[Math.max(0, Math.min(pts.length - 1, i))]);
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    d += `C${f(p1[0] + (p2[0] - p0[0]) / 6)} ${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)} ${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])} ${f(p2[1])}`;
  }
  return d;
}

/** A seeded random (the same mark always wobbles the same way when it is drawn again). */
function seeded(s: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A hand-drawn straight line: a few points nudged off the line, smoothed. */
function handLine(a: P, b: P, rnd: () => number, amp: number): string {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const n = Math.max(2, Math.round(len / 70));
  const nx = -(b[1] - a[1]) / len, ny = (b[0] - a[0]) / len;
  const pts: P[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const j = (rnd() * 2 - 1) * amp * (i === 0 || i === n ? 0.4 : 1);
    pts.push([a[0] + (b[0] - a[0]) * t + nx * j, a[1] + (b[1] - a[1]) * t + ny * j]);
  }
  return through(pts);
}

/**
 * A loop around (x, y) with radii (rx, ry), the way a hand circles a word:
 * it starts up on the left, goes all the way round and runs on past where it
 * started, a little wider on the second pass.
 */
function handLoop(x: number, y: number, rx: number, ry: number, rnd: () => number): string {
  const start = -2.5 + rnd() * 0.5;
  const over = 0.45 + rnd() * 0.3;
  const tilt = (rnd() - 0.5) * 0.07;
  const phase = rnd() * 6.28;
  const steps = 30;
  const pts: P[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const a = start + t * (Math.PI * 2 + over);
    const grow = 1 + 0.07 * t + 0.025 * Math.sin(a * 2 + phase);
    const px = Math.cos(a) * rx * grow, py = Math.sin(a) * ry * grow;
    pts.push([x + px * Math.cos(tilt) - py * Math.sin(tilt), y + px * Math.sin(tilt) + py * Math.cos(tilt)]);
  }
  return through(pts);
}

/** A hand-drawn rectangle: four slightly bowed sides, the last one running past the first corner. */
function handBox(r: Rect, rnd: () => number): string {
  const j = () => (rnd() - 0.5) * 2.2;
  const tl: P = [r.x + j(), r.y + j()], tr: P = [right(r) + j(), r.y + j()];
  const br: P = [right(r) + j(), bottom(r) + j()], bl: P = [r.x + j(), bottom(r) + j()];
  const side = (a: P, b: P) => {
    const m: P = [(a[0] + b[0]) / 2 + j() * 0.8, (a[1] + b[1]) / 2 + j() * 0.8];
    return `Q${f(m[0])} ${f(m[1])} ${f(b[0])} ${f(b[1])}`;
  };
  const past: P = [tl[0] + Math.min(16, r.w * 0.25), tl[1] + j() * 0.5];
  return `M${f(tl[0] - 3)} ${f(tl[1] + 1)} L${f(tl[0])} ${f(tl[1])} ${side(tl, tr)} ${side(tr, br)} ${side(br, bl)} ${side(bl, tl)} L${f(past[0])} ${f(past[1])}`;
}

/** A curly brace from y0 to y1 at x, its point toward `dir` (-1 left, 1 right). */
function brace(x: number, y0: number, y1: number, dir: number): string {
  const d = 7 * dir;
  const m = (y0 + y1) / 2;
  const c = Math.min(8, (y1 - y0) / 4);
  return (
    `M${f(x - d * 0.2)} ${f(y0)} Q${f(x + d * 0.45)} ${f(y0)} ${f(x + d * 0.45)} ${f(y0 + c)} ` +
    `L${f(x + d * 0.45)} ${f(m - c)} Q${f(x + d * 0.45)} ${f(m)} ${f(x + d * 1.1)} ${f(m)} ` +
    `Q${f(x + d * 0.45)} ${f(m)} ${f(x + d * 0.45)} ${f(m + c)} L${f(x + d * 0.45)} ${f(y1 - c)} ` +
    `Q${f(x + d * 0.45)} ${f(y1)} ${f(x - d * 0.2)} ${f(y1)}`
  );
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

const valid = (r: Rect | null | undefined): r is Rect => !!r && [r.x, r.y, r.w, r.h].every(Number.isFinite) && r.w > 0 && r.h > 0;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Words wrapped to lines no wider than maxW at this size, evened out so the last line isn't a lone word. */
function wrap(text: string, size: number, maxW: number): string[] {
  const words = inkable(text).replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const fill = (limit: number) => {
    const lines: string[] = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && labelWidth(next, size) > limit) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) lines.push(cur);
    return lines;
  };
  let lines = fill(maxW);
  // Narrower until one more line would be needed: the lines come out about even.
  for (let w = maxW - 8; lines.length > 1 && w > maxW * 0.5; w -= 8) {
    const t = fill(w);
    if (t.length > lines.length) break;
    lines = t;
  }
  return lines.slice(0, 6);
}

// ---------------------------------------------------------------- the layer

/** One mark: its SVG, the words it marks, and what it drew around them (notes keep off both). */
type Item = { mark: Mark; g: SVGGElement; words: Rect[]; drawn: Rect[]; lost: boolean };

export class Marks {
  /** Clipped to the page's part of the window, with holes where other windows cover it. */
  readonly view: SVGGElement;
  /** Rides with the page. */
  private move: SVGGElement;
  /** Highlighter ink goes under the pen's marks. */
  private under: SVGGElement;
  private over: SVGGElement;
  private clipRect: SVGRectElement;
  private maskEl: SVGMaskElement;
  private items = new Map<string, Item>();
  private room: Room = { obstacles: [], figures: [], taken: [], area: null };
  private bg = 250;
  private delta = { x: 0, y: 0 };
  private origin = { x: 0, y: 0 };
  /** Global points (from the tracker, or the area the page was read in). */
  private clip: Rect | null = null;
  private holes: Rect[] = [];
  private holesKey = "";
  private shown = true;
  private tracking = false;
  private unnamed = 0;
  private uid = `mk${Math.random().toString(36).slice(2, 8)}`;

  constructor(
    svg: SVGSVGElement,
    before: Element | null,
    private pen: Pen,
  ) {
    const defs = el("defs", {});
    const cp = el("clipPath", { id: `${this.uid}-clip`, clipPathUnits: "userSpaceOnUse" }, defs);
    this.clipRect = el("rect", { x: -1e5, y: -1e5, width: 2e5, height: 2e5 }, cp);
    this.maskEl = el("mask", { id: `${this.uid}-holes`, maskUnits: "userSpaceOnUse", x: -1e5, y: -1e5, width: 2e5, height: 2e5 }, defs);
    // A soft shadow under sticky notes.
    const sh = el("filter", { id: `${this.uid}-shadow`, x: "-20%", y: "-20%", width: "150%", height: "160%" }, defs);
    el("feGaussianBlur", { in: "SourceAlpha", stdDeviation: 3.2, result: "b" }, sh);
    el("feOffset", { in: "b", dx: 0, dy: 3, result: "o" }, sh);
    el("feComponentTransfer", { in: "o", result: "s" }, sh).appendChild(el("feFuncA", { type: "linear", slope: 0.28 }));
    const merge = el("feMerge", {}, sh);
    el("feMergeNode", { in: "s" }, merge);
    el("feMergeNode", { in: "SourceGraphic" }, merge);
    this.view = el("g", { class: "marks" });
    this.view.style.transition = "opacity .18s ease";
    this.move = el("g", {}, this.view);
    this.under = el("g", {}, this.move);
    this.over = el("g", {}, this.move);
    svg.insertBefore(defs, svg.firstChild);
    svg.insertBefore(this.view, before);
  }

  get count() {
    return this.items.size;
  }

  /** Where this overlay window sits (global points). */
  setOrigin(o: { x: number; y: number }) {
    this.origin = o;
    this.apply();
  }

  private get dark() {
    return this.bg < 110;
  }

  /** Draw new marks with the pen, one after another. */
  async draw(msg: DrawMsg) {
    await fontReady;
    if (msg.delta && !this.tracking) this.delta = { x: msg.delta.x, y: msg.delta.y };
    if (msg.area && valid(msg.area)) {
      this.room.area = msg.area;
      if (!this.tracking) this.clip = { ...msg.area, x: msg.area.x + this.delta.x, y: msg.area.y + this.delta.y };
    }
    if (msg.obstacles) this.room.obstacles = msg.obstacles.filter(valid);
    if (msg.figures) this.room.figures = msg.figures.filter(valid);
    if (typeof msg.background === "number") this.bg = msg.background;
    this.apply();
    for (const m0 of msg.shapes ?? []) {
      if (!m0 || typeof m0.type !== "string") continue;
      const m = this.tidy(m0.id ? m0 : { ...m0, id: `x${++this.unnamed}` });
      if (!m) continue;
      this.items.get(m.id)?.g.remove();
      const item = this.render(m, this.pen);
      if (!item) continue;
      this.items.set(m.id, item);
      this.retake();
      this.pen.pause(140);
    }
    // Too many: the oldest fade away.
    while (this.items.size > MAX_MARKS) {
      const [id, old] = this.items.entries().next().value as [string, Item];
      this.items.delete(id);
      old.g.style.transition = "opacity .6s ease";
      old.g.style.opacity = "0";
      setTimeout(() => old.g.remove(), 700);
    }
  }

  /**
   * A teacher's restraint: words already marked aren't marked again the same
   * way (a highlight over a highlight just muddies them), and a whole passage
   * gets a bracket in the margin rather than lines of marker or underline.
   */
  private tidy(m: Mark): Mark | null {
    const plain = ["highlight", "underline", "circle", "box"];
    const words = (m.rects ?? []).filter(valid);
    if (!words.length || m.figure != null) return m;
    if (plain.includes(m.type)) {
      const area = words.reduce((a, r) => a + r.w * r.h, 0);
      for (const it of this.items.values()) {
        if (!plain.includes(it.mark.type) || it.mark.id === m.id) continue;
        const shared = words.reduce((a, r) => a + it.words.reduce((b, o) => b + overlap(r, o), 0), 0);
        if (area > 0 && shared / area > 0.6) return null;
      }
    }
    // How many text lines it runs over.
    const rows: number[] = [];
    for (const r of words) if (!rows.some((y) => Math.abs(y - cy(r)) < r.h * 0.6)) rows.push(cy(r));
    if ((m.type === "highlight" || m.type === "underline") && rows.length > 2) return { ...m, type: "bracket" };
    return m;
  }

  /** The page moved (or can't be seen right now). */
  track(t: TrackMsg) {
    if (t.stopped) {
      // Not followed any more (a new page, or the lesson ended): marks would point at the wrong thing.
      this.clear();
      return;
    }
    this.tracking = true;
    this.delta = { x: t.dx, y: t.dy };
    if (t.clip && t.clip.length === 4) this.clip = { x: t.clip[0], y: t.clip[1], w: t.clip[2], h: t.clip[3] };
    this.holes = (t.holes ?? []).filter((h) => h.length === 4).map((h) => ({ x: h[0], y: h[1], w: h[2], h: h[3] }));
    this.shown = t.show !== false;
    this.apply();
  }

  /** A read after scrolling: marks moved onto their words, gone, or back. */
  news(n: MarksNews) {
    for (const mv of n.moved ?? []) {
      const isTo = mv.id.endsWith(":to");
      const item = this.items.get(isTo ? mv.id.slice(0, -3) : mv.id);
      const rects = (mv.rects ?? []).filter(valid);
      if (!item || !rects.length) continue;
      const mark = isTo ? { ...item.mark, to: rects } : { ...item.mark, rects, lineRects: rects };
      this.redraw(item, mark);
    }
    for (const id of n.lost ?? []) this.setLost(id.replace(/:to$/, ""), true);
    for (const id of n.found ?? []) this.setLost(id.replace(/:to$/, ""), false);
  }

  clear() {
    for (const it of this.items.values()) it.g.remove();
    this.items.clear();
    this.under.replaceChildren();
    this.over.replaceChildren();
    this.room = { obstacles: [], figures: [], taken: [], area: null };
    this.tracking = false;
    this.delta = { x: 0, y: 0 };
    this.clip = null;
    this.holes = [];
    this.shown = true;
    this.apply();
  }

  private setLost(id: string, lost: boolean) {
    const it = this.items.get(id);
    if (!it || it.lost === lost) return;
    it.lost = lost;
    it.g.style.transition = "opacity .25s ease";
    it.g.style.opacity = lost ? "0" : "";
  }

  private redraw(item: Item, mark: Mark) {
    const pen = new Pen();
    const next = this.render(mark, pen, item.g);
    if (!next) return;
    finishAll(next.g);
    item.g.remove();
    this.items.set(mark.id, { ...next, lost: item.lost });
    if (item.lost) next.g.style.opacity = "0";
    this.retake();
  }

  /** What notes must keep off: every mark and the words it marks. */
  private retake() {
    this.room.taken = [...this.items.values()].flatMap((it) => [...it.words, ...it.drawn].map((r) => inflate(r, 3)));
  }

  /** What other marks drew beside these lines (step numbers, ticks, notes), not the words themselves. */
  private drawnNear(y0: number, y1: number): Rect[] {
    return [...this.items.values()].flatMap((it) => it.drawn).filter((t) => t.y < y1 && bottom(t) > y0);
  }

  private apply() {
    const tx = this.delta.x - this.origin.x, ty = this.delta.y - this.origin.y;
    this.move.setAttribute("transform", `translate(${tx.toFixed(2)} ${ty.toFixed(2)})`);
    if (this.clip) {
      const c = this.clip;
      this.clipRect.setAttribute("x", f(c.x - this.origin.x));
      this.clipRect.setAttribute("y", f(c.y - this.origin.y));
      this.clipRect.setAttribute("width", f(c.w));
      this.clipRect.setAttribute("height", f(c.h));
      this.view.setAttribute("clip-path", `url(#${this.uid}-clip)`);
    } else this.view.removeAttribute("clip-path");
    const key = JSON.stringify(this.holes) + `${this.origin.x},${this.origin.y}`;
    if (key !== this.holesKey) {
      this.holesKey = key;
      this.maskEl.replaceChildren();
      if (this.holes.length) {
        el("rect", { x: -1e5, y: -1e5, width: 2e5, height: 2e5, fill: "#fff" }, this.maskEl);
        for (const h of this.holes) el("rect", { x: f(h.x - this.origin.x), y: f(h.y - this.origin.y), width: f(h.w), height: f(h.h), fill: "#000" }, this.maskEl);
        this.view.setAttribute("mask", `url(#${this.uid}-holes)`);
      } else this.view.removeAttribute("mask");
    }
    this.view.style.opacity = this.shown ? "1" : "0";
  }

  // ---------------------------------------------------------------- one mark

  private colorOf(m: Mark): { pen: string; marker: string; paper: string } {
    const raw = (m.color ?? "").toLowerCase().trim();
    if (/^#[0-9a-f]{6}$/.test(raw)) return { pen: raw, marker: raw, paper: PAPER.yellow };
    let name = raw in ALIAS ? ALIAS[raw] : raw;
    if (!(name in PEN_LIGHT)) name = DEFAULT_COLOR[m.type] ?? "accent";
    return { pen: (this.dark ? PEN_DARK : PEN_LIGHT)[name], marker: MARKER[name], paper: PAPER[name] };
  }

  /** The page's own background, for halos behind handwriting that sits over text. */
  private get paperBehind() {
    const v = Math.round(this.bg);
    return `rgb(${v} ${v} ${v})`;
  }

  /** Mark → SVG, drawn with `pen` (instantly when it is a throwaway pen that is finished at once). */
  private render(m: Mark, pen: Pen, replacing?: SVGGElement): Item | null {
    const rnd = seeded(m.id);
    const words = (m.rects ?? []).filter(valid);
    const lines = (m.lineRects ?? []).filter(valid);
    const to = (m.to ?? []).filter(valid);
    let kind = m.type;
    if (!words.length && kind !== "sticky") return null;
    // A picture isn't highlighted or struck through like words: it is boxed.
    if (m.figure != null && !m.at && ["highlight", "underline", "strike"].includes(kind)) kind = "box";
    // A note or writing with nothing to say: just point at the words.
    if ((kind === "note" || kind === "write") && !(m.label ?? "").trim()) kind = "underline";
    const g = el("g", { "data-id": m.id });
    (kind === "highlight" ? this.under : this.over).insertBefore(g, replacing?.parentNode === (kind === "highlight" ? this.under : this.over) ? replacing.nextSibling : null);
    const ink = this.colorOf(m);
    // The marked spot: a spot inside a picture, or the words.
    let target = words.length ? union(words) : null;
    if (target && m.figure != null && Array.isArray(m.at) && m.at.length === 2) {
      const fx = clamp(Number(m.at[0]), 0, 1), fy = clamp(Number(m.at[1]), 0, 1);
      const r = clamp((Number(m.size) || 0.12) * Math.min(target.w, target.h), 12, 140);
      target = { x: target.x + fx * target.w - r, y: target.y + fy * target.h - r, w: 2 * r, h: 2 * r };
    }
    const lineH = clamp(words.length ? Math.min(...words.map((r) => r.h)) : 18, 10, 48);
    const sw = clamp(lineH * 0.14, 2, 3.4);
    const penPath = (d: string, color = ink.pen, width = sw) =>
      el("path", { d, fill: "none", stroke: color, "stroke-width": f(width), "stroke-linecap": "round", "stroke-linejoin": "round" }, g);
    const boxes: Rect[] = [];
    const finish = (group: SVGGElement, bs: Rect[]): Item => ({ mark: m, g: group, words: target ? [...words, target] : words, drawn: bs, lost: false });

    switch (kind) {
      case "highlight": {
        for (const r of words) {
          const reach = Math.min(4, r.h * 0.25);
          const y = r.y + r.h * 0.54 + (rnd() - 0.5) * 0.8;
          const d = handLine([r.x - reach, y], [right(r) + reach, y + (rnd() - 0.5) * 1.4], rnd, r.h * 0.035);
          const p = el("path", { d, fill: "none", stroke: ink.marker, "stroke-width": f(r.h * 1.02), "stroke-opacity": this.dark ? 0.38 : 0.45, "stroke-linecap": "butt" }, g);
          stroke(pen, p, 0.9, 200, 800);
        }
        break;
      }
      case "underline": {
        for (const r of words) {
          const y = bottom(r) + Math.max(1.5, r.h * 0.08);
          stroke(pen, penPath(handLine([r.x - 2, y], [right(r) + 2, y + (rnd() - 0.5) * 1.6], rnd, 0.9)), 1.2, 150, 700);
        }
        break;
      }
      case "strike": {
        for (const r of words) {
          const y = r.y + r.h * 0.56;
          stroke(pen, penPath(handLine([r.x - 3, y + 0.8], [right(r) + 3, y - 1.2], rnd, 0.6)), 1.3, 140, 600);
        }
        break;
      }
      case "circle": {
        // Words that wrap onto the next line get a loop on each line, like a hand would.
        const pieces = m.at || words.length < 2 ? [target!] : words;
        for (const u of pieces) {
          const ry = u.h / 2 + Math.max(6, u.h * 0.42);
          const k = Math.sqrt(Math.max(0.2, 1 - Math.pow(u.h / 2 / ry, 2)));
          const rx = u.w / 2 / k + 4;
          stroke(pen, penPath(handLoop(cx(u), cy(u), rx, ry, rnd)), 1.05, 300, 1000);
          boxes.push({ x: cx(u) - rx - 3, y: cy(u) - ry - 3, w: 2 * rx + 6, h: 2 * ry + 6 });
        }
        break;
      }
      case "box": {
        const r = inflate(target!, 6, 4);
        stroke(pen, penPath(handBox(r, rnd)), 1.1, 300, 1000);
        boxes.push(r);
        break;
      }
      case "bracket": {
        const block = union(lines.length ? lines : words);
        const y0 = block.y - 2, y1 = bottom(block) + 2;
        // The text column's right edge around these lines (for the right margin).
        const rows = this.room.obstacles.filter((o) => o.y < y1 && bottom(o) > y0);
        const colRight = Math.max(right(block), ...rows.map(right));
        const area = this.room.area;
        const label = inkable((m.label ?? "").trim());
        const size = 16;
        const lw = label ? labelWidth(label, size) : 0;
        const leftRoom = area ? block.x - area.x : 200;
        const rightRoom = area ? right(area) - colRight : 200;
        const onLeft = leftRoom >= Math.min(lw + 34, 160) || leftRoom >= rightRoom;
        // Outside any marks already in that margin (step numbers, ticks).
        const beside = this.drawnNear(y0, y1);
        const leftOf = Math.min(block.x, ...beside.filter((t) => right(t) <= block.x + 6).map((t) => t.x));
        const rightOf = Math.max(colRight, ...beside.filter((t) => t.x >= colRight - 6).map(right));
        const x = onLeft ? leftOf - 9 : rightOf + 9;
        const dir = onLeft ? -1 : 1;
        stroke(pen, penPath(brace(x, y0, y1, dir)), 0.9, 250, 900);
        boxes.push({ x: Math.min(x, x + dir * 9) - 2, y: y0, w: 13, h: y1 - y0 });
        if (label) {
          const lines2 = wrap(label, size, onLeft ? clamp(leftRoom - 30, 70, 180) : clamp(rightRoom - 30, 70, 200));
          const tw = Math.max(...lines2.map((l) => labelWidth(l, size)));
          const th = lines2.length * size * 1.2;
          const tip: Rect = { x: x + dir * 8, y: (y0 + y1) / 2 - 1, w: 1, h: 2 };
          let box: Rect = { x: onLeft ? tip.x - 8 - tw : tip.x + 8, y: (y0 + y1) / 2 - th / 2, w: tw, h: th };
          if (area && (box.x < area.x + 2 || right(box) > right(area) - 2)) box = place(tw + 8, th + 4, inflate(block, 10, 0), this.room).box;
          this.writeLines(pen, g, lines2, box, size, ink.pen, !this.isClear(box));
          boxes.push(box);
        }
        break;
      }
      case "tick":
      case "cross": {
        const L = lines[0] ?? words[0];
        const s = clamp(L.h * 1.1, 13, 30);
        const after = roomAfter(L, this.room) >= s + 14;
        const area = this.room.area;
        const leftOk = !area || L.x - 12 - s >= area.x;
        const x = after || !leftOk ? right(L) + 10 : L.x - 10 - s;
        const y = cy(L) - s / 2;
        if (kind === "tick") {
          const d = through([[x, y + s * 0.55], [x + s * 0.18, y + s * 0.72], [x + s * 0.36, y + s], [x + s * 0.62, y + s * 0.45], [x + s, y - s * 0.05]]);
          stroke(pen, penPath(d, ink.pen, sw * 1.15), 0.7, 180, 420);
        } else {
          stroke(pen, penPath(handLine([x, y], [x + s, y + s], rnd, 0.8), ink.pen, sw * 1.15), 0.8, 120, 300);
          stroke(pen, penPath(handLine([x + s, y], [x, y + s], rnd, 0.8), ink.pen, sw * 1.15), 0.8, 120, 300);
        }
        boxes.push({ x: x - 2, y: y - 2, w: s + 4, h: s + 4 });
        break;
      }
      case "number": {
        const L = lines[0] ?? words[0];
        const r = clamp(L.h * 0.62, 9, 16);
        const area = this.room.area;
        const leftOk = !area || L.x - 10 - 2 * r >= area.x + 2;
        const ccx = leftOk ? L.x - 9 - r : right(L) + 9 + r;
        const ccy = cy(L);
        el("circle", { cx: f(ccx), cy: f(ccy), r: f(r), fill: this.dark ? "#25262b" : "#ffffff", "fill-opacity": 0.92 }, g);
        stroke(pen, penPath(handLoop(ccx, ccy, r, r, rnd), ink.pen, sw * 0.9), 0.9, 200, 450);
        const n = String(m.n ?? m.label ?? "1").slice(0, 2);
        writeLabel(pen, g, n, ccx, ccy, r * 1.25, ink.pen, false);
        boxes.push({ x: ccx - r - 2, y: ccy - r - 2, w: 2 * r + 4, h: 2 * r + 4 });
        break;
      }
      case "write": {
        const label = inkable((m.label ?? "").trim());
        const last = words[words.length - 1];
        const size = clamp(last.h * 1.05, 14, 24);
        const tw = labelWidth(label, size);
        let box: Rect;
        if (roomAfter(last, this.room) >= tw + 18) {
          // Right after the words, on their line, as if written there.
          box = { x: right(last) + 10, y: cy(last) - size * 0.6, w: tw, h: size * 1.2 };
        } else {
          // Just above the words, between the lines, if that's free; otherwise wherever there is room.
          box = { x: cx(last) - tw / 2, y: last.y - size * 1.05, w: tw, h: size * 1.1 };
          const area = this.room.area;
          const blocked = this.room.obstacles.some((o) => overlap(box, o) > 4) || (area && (box.y < area.y || box.x < area.x || right(box) > right(area)));
          if (blocked) box = place(tw + 6, size * 1.2, union(words), this.room, "above").box;
        }
        const lines2 = [label];
        this.writeLines(pen, g, lines2, box, size, ink.pen, !this.isClear(box));
        boxes.push(box);
        break;
      }
      case "note": {
        const label = (m.label ?? "").trim();
        const size = 17;
        const lines2 = wrap(label, size, 220);
        const tw = Math.max(...lines2.map((l) => labelWidth(l, size)));
        const th = lines2.length * size * 1.22;
        const spot = place(tw + 14, th + 8, target!, this.room);
        const box = inflate(spot.box, -7, -4);
        this.connector(pen, g, spot.box, target!, ink.pen, sw * 0.75, "dot", rnd);
        this.writeLines(pen, g, lines2, box, size, ink.pen, !spot.clear);
        boxes.push(spot.box);
        break;
      }
      case "sticky": {
        const label = (m.label ?? "").trim() || "!";
        const size = 16;
        const lines2 = wrap(label, size, 176);
        const tw = Math.max(...lines2.map((l) => labelWidth(l, size)));
        const w = Math.max(118, tw + 30), h = lines2.length * size * 1.28 + 30;
        const area = this.room.area;
        const near = target ?? (area ? { x: right(area) - 60, y: area.y + 30, w: 1, h: 1 } : { x: 200, y: 200, w: 1, h: 1 });
        const spot = place(w + 8, h + 10, near, this.room);
        const b = inflate(spot.box, -4, -5);
        const paper = el("g", {}, g);
        const ang = (rnd() - 0.5) * 4.5;
        paper.setAttribute("transform", `rotate(${ang.toFixed(2)} ${f(cx(b))} ${f(cy(b))})`);
        const fold = 13;
        const body = el(
          "path",
          {
            d: `M${f(b.x)} ${f(b.y)} L${f(right(b))} ${f(b.y)} L${f(right(b))} ${f(bottom(b) - fold)} L${f(right(b) - fold)} ${f(bottom(b))} L${f(b.x)} ${f(bottom(b))} Z`,
            fill: ink.paper,
            filter: `url(#${this.uid}-shadow)`,
          },
          paper,
        );
        const corner = el(
          "path",
          { d: `M${f(right(b) - fold)} ${f(bottom(b))} L${f(right(b))} ${f(bottom(b) - fold)} L${f(right(b) - fold + 1.5)} ${f(bottom(b) - fold + 1.5)} Z`, fill: "#000", "fill-opacity": 0.1 },
          paper,
        );
        // A strip of tape holds it on.
        const tape = el("rect", { x: f(cx(b) - 22), y: f(b.y - 7), width: 44, height: 14, rx: 2, fill: "#ffffff", "fill-opacity": 0.55, transform: `rotate(${(-ang * 1.6 - 3).toFixed(1)} ${f(cx(b))} ${f(b.y)})` }, paper);
        fadeIn(pen, body, 220);
        fadeIn(pen, corner, 60);
        fadeIn(pen, tape, 80);
        const text: Rect = { x: b.x + 15, y: b.y + 15, w: b.w - 30, h: b.h - 30 };
        this.writeLines(pen, paper, lines2, text, size, STICKY_INK, false, "left");
        if (target && gap(spot.box, target) > 16) {
          // The paper's colour is too pale for a line: the matching pen (Maven's own for yellow).
          const line = this.colorOf({ ...m, type: "arrow", color: !m.color || m.color === "yellow" ? "accent" : m.color }).pen;
          this.connector(pen, g, b, target, line, sw * 0.8, "arrow", rnd);
        }
        boxes.push(spot.box);
        break;
      }
      case "arrow": {
        const from = target!;
        const label = inkable((m.label ?? "").trim());
        if (to.length) {
          const dest = union(to);
          const p0 = this.edgeToward(from, dest, 4);
          const p1 = this.edgeToward(dest, from, 6);
          const mid = this.curveMid(p0, p1);
          const d = `M${f(p0[0])} ${f(p0[1])} Q${f(mid[0])} ${f(mid[1])} ${f(p1[0])} ${f(p1[1])}`;
          stroke(pen, penPath(d), 1.1, 260, 900);
          this.head(pen, g, mid, p1, ink.pen, sw);
          boxes.push(union([{ x: Math.min(p0[0], p1[0], mid[0]), y: Math.min(p0[1], p1[1], mid[1]), w: 1, h: 1 }, { x: Math.max(p0[0], p1[0], mid[0]), y: Math.max(p0[1], p1[1], mid[1]), w: 1, h: 1 }]));
          if (label) {
            const size = 16;
            const tw = labelWidth(label, size);
            // At the bend of the curve, kept off the words.
            const bend: Rect = { x: (p0[0] + 2 * mid[0] + p1[0]) / 4 - 1, y: (p0[1] + 2 * mid[1] + p1[1]) / 4 - 1, w: 2, h: 2 };
            const spot = place(tw + 10, size * 1.3, bend, this.room);
            this.writeLines(pen, g, [label], inflate(spot.box, -5, -2), size, ink.pen, !spot.clear);
            boxes.push(spot.box);
          }
        } else {
          // Nowhere to point to: the label sits in the margin and the arrow points from it to the words.
          const size = 17;
          const lines2 = label ? wrap(label, size, 200) : [];
          const tw = lines2.length ? Math.max(...lines2.map((l) => labelWidth(l, size))) : 24;
          const th = Math.max(1, lines2.length) * size * 1.22;
          const spot = place(tw + 14, th + 8, inflate(from, 26, 10), this.room);
          const p0 = this.edgeToward(spot.box, from, 2);
          const p1 = this.edgeToward(from, spot.box, 5);
          const mid = this.curveMid(p0, p1);
          if (lines2.length) this.writeLines(pen, g, lines2, inflate(spot.box, -7, -4), size, ink.pen, !spot.clear);
          stroke(pen, penPath(`M${f(p0[0])} ${f(p0[1])} Q${f(mid[0])} ${f(mid[1])} ${f(p1[0])} ${f(p1[1])}`), 1.1, 200, 700);
          this.head(pen, g, mid, p1, ink.pen, sw);
          boxes.push(spot.box);
        }
        break;
      }
      default: {
        for (const r of words) {
          const y = bottom(r) + 2;
          stroke(pen, penPath(handLine([r.x - 2, y], [right(r) + 2, y], rnd, 0.9)), 1.2, 150, 700);
        }
      }
    }
    return finish(g, boxes);
  }

  private isClear(b: Rect) {
    return !this.room.obstacles.some((o) => overlap(b, o) > 2) && !this.room.figures.some((o) => overlap(b, o) > 2);
  }

  /** Handwriting, line by line, inside box (on a soft patch of the page's own colour if it sits over text). */
  private writeLines(pen: Pen, g: SVGGElement, lines: string[], box: Rect, size: number, color: string, halo: boolean, align: "center" | "left" = "center") {
    const lh = size * 1.22;
    const top = box.y + (box.h - lines.length * lh) / 2 + lh / 2;
    if (halo) {
      const hb = inflate(box, 5, 3);
      el("rect", { x: f(hb.x), y: f(hb.y), width: f(hb.w), height: f(hb.h), rx: 6, fill: this.paperBehind, "fill-opacity": 0.9 }, g);
    }
    lines.forEach((line, i) => {
      const w = labelWidth(line, size);
      const x = align === "center" ? box.x + box.w / 2 : box.x + w / 2;
      writeLabel(pen, g, line, x, top + i * lh, size, color, false);
    });
  }

  /** The point on `a`'s edge (pushed out by pad) facing `b`. */
  private edgeToward(a: Rect, b: Rect, pad: number): P {
    const ra = inflate(a, pad);
    const [bx, by] = [cx(b), cy(b)];
    // Along the line between the centres, where it leaves `a`.
    const ax = cx(ra), ay = cy(ra);
    const dx = bx - ax, dy = by - ay;
    const sx = dx ? (ra.w / 2) / Math.abs(dx) : Infinity, sy = dy ? (ra.h / 2) / Math.abs(dy) : Infinity;
    const s = Math.min(sx, sy, 1);
    return [ax + dx * s, ay + dy * s];
  }

  /** A bend for a curve from p0 to p1, toward the side with fewer words in the way. */
  private curveMid(p0: P, p1: P): P {
    const mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
    const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    const nx = -(p1[1] - p0[1]) / len, ny = (p1[0] - p0[0]) / len;
    const off = clamp(len * 0.22, 12, 90);
    const cost = (s: number) => {
      const pt: Rect = { x: mx + nx * off * s - 8, y: my + ny * off * s - 8, w: 16, h: 16 };
      return this.room.obstacles.reduce((a, o) => a + overlap(pt, o), 0) + this.room.taken.reduce((a, o) => a + overlap(pt, o), 0) * 2;
    };
    const s = cost(1) <= cost(-1) ? 1 : -1;
    return [mx + nx * off * s, my + ny * off * s];
  }

  private head(pen: Pen, g: SVGGElement, from: P, tip: P, color: string, sw: number) {
    const ang = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
    const L = clamp(sw * 5, 10, 15);
    for (const d of [-0.48, 0.48]) {
      const p = el(
        "path",
        { d: `M${f(tip[0])} ${f(tip[1])} L${f(tip[0] - L * Math.cos(ang + d))} ${f(tip[1] - L * Math.sin(ang + d))}`, fill: "none", stroke: color, "stroke-width": f(sw), "stroke-linecap": "round" },
        g,
      );
      stroke(pen, p, 0.6, 60, 140);
    }
  }

  /** A light line from a note to what it is about: a curve ending in a dot (or an arrowhead) at the words. */
  private connector(pen: Pen, g: SVGGElement, from: Rect, to: Rect, color: string, sw: number, end: "dot" | "arrow", rnd: () => number) {
    if (gap(from, to) < 6) return;
    const p0 = this.edgeToward(from, to, 2);
    const [tx, ty] = nearestPoint(inflate(to, 3), p0[0], p0[1]);
    const p1: P = [tx, ty];
    const mid = this.curveMid(p0, p1);
    const bend: P = [(mid[0] * 0.6 + (p0[0] + p1[0]) * 0.2), (mid[1] * 0.6 + (p0[1] + p1[1]) * 0.2)];
    const p = el(
      "path",
      { d: `M${f(p0[0])} ${f(p0[1])} Q${f(bend[0] + (rnd() - 0.5) * 3)} ${f(bend[1] + (rnd() - 0.5) * 3)} ${f(p1[0])} ${f(p1[1])}`, fill: "none", stroke: color, "stroke-width": f(sw), "stroke-linecap": "round", "stroke-opacity": 0.85 },
      g,
    );
    stroke(pen, p, 1.2, 140, 500);
    if (end === "dot") {
      const dot = el("circle", { cx: f(p1[0]), cy: f(p1[1]), r: f(sw * 1.3), fill: color }, g);
      fadeIn(pen, dot, 80);
    } else this.head(pen, g, bend, p1, color, sw);
  }
}
