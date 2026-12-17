// The pen: one timeline that every stroke is queued on, so a lesson draws like
// a person at a whiteboard. An outline is traced, its hatching sketched in line
// by line, then the label is written letter by letter (each glyph outline
// traced, then filled). A small pen tip rides on the line being drawn.
//
// Animation runs on our own frame loop (requestAnimationFrame with a timer
// backup) rather than the Web Animations API: Safari's engine, which the app
// uses, does not reliably animate stroke-dashoffset that way, so strokes would
// pop in at the end instead of being drawn.

import opentype from "opentype.js";
import fontUrl from "./fonts/excalifont-latin.ttf?url";
import { monoMeasure } from "./iso/frame";

let font: opentype.Font | null = null;
// The very same font file is also registered with the browser ("Excalifont
// Ink", used by board text). The invisible HTML text and the drawn letters then
// share one set of metrics, and nothing is written before both are ready.
// (Before, the HTML text could still be laid out with a fallback font while the
// web font loaded, so drawn letters landed at the wrong spacing: "me ssage".)
export const fontReady: Promise<void> = fetch(fontUrl)
  .then((r) => r.arrayBuffer())
  .then(async (b) => {
    try {
      const face = new FontFace("Excalifont Ink", b.slice(0), { display: "block" });
      await face.load();
      document.fonts.add(face);
    } catch {
      /* the CSS Excalifont still works */
    }
    font = opentype.parse(b);
  })
  .catch(() => {});

// Excalifont metrics (hhea): ascender 886, descender -374, 1000 units per em.
const ASCENT = 0.886;
// Plain letters only: opentype.js mangles some of Excalifont's ligatures (e.g. "ua").
const PLAIN = { kerning: true, features: {} } as unknown as opentype.RenderOptions;
const SVG = "http://www.w3.org/2000/svg";

/** SVG path data from glyph commands. (opentype.js's own toPathData can emit NaN.) */
function pathData(path: opentype.Path): string {
  const f = (n: number) => (Number.isFinite(n) ? n.toFixed(2) : "0");
  let d = "";
  for (const c of path.commands as any[]) {
    if (c.type === "M" || c.type === "L") d += `${c.type}${f(c.x)} ${f(c.y)}`;
    else if (c.type === "Q") d += `Q${f(c.x1)} ${f(c.y1)} ${f(c.x)} ${f(c.y)}`;
    else if (c.type === "C") d += `C${f(c.x1)} ${f(c.y1)} ${f(c.x2)} ${f(c.y2)} ${f(c.x)} ${f(c.y)}`;
    else if (c.type === "Z") d += "Z";
  }
  return d;
}

// ---------------------------------------------------------------- frame loop

type Job =
  | { kind: "stroke"; el: SVGGeometryElement; len: number; start: number; dur: number; tip: SVGElement | null; done?: () => void }
  | { kind: "fill"; el: SVGElement; start: number; dur: number }
  | { kind: "fade"; el: SVGElement | HTMLElement; start: number; dur: number }
  | { kind: "clip"; el: HTMLElement; start: number; dur: number }
  | { kind: "pop"; el: HTMLElement; start: number; dur: number; from: number };

const jobs: Job[] = [];
let looping = false;
let lastTick = 0;
/** Maven is paused: nothing on the timeline moves until it carries on (see holdDrawing). */
let heldAt: number | null = null;
const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
/** A little overshoot at the end: things land with a bounce. */
const backOut = (t: number) => {
  const c = 1.55;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
};

function finalize(j: Job) {
  if (j.kind === "stroke") {
    j.el.style.strokeDasharray = "";
    j.el.style.strokeDashoffset = "";
    j.done?.();
  } else if (j.kind === "fill") j.el.setAttribute("fill-opacity", "1");
  else if (j.kind === "fade") j.el.style.opacity = "";
  else if (j.kind === "pop") {
    j.el.style.opacity = "";
    j.el.style.scale = "";
  } else j.el.style.clipPath = "";
}

function tick() {
  if (heldAt !== null) {
    // paused: everything stays exactly where it is; holdDrawing(false) restarts the loop
    looping = false;
    for (const tip of tips) tip.style.opacity = "0";
    return;
  }
  const now = performance.now();
  lastTick = now;
  let tipJob: Extract<Job, { kind: "stroke" }> | null = null;
  for (let i = jobs.length - 1; i >= 0; i--) {
    const j = jobs[i];
    if (!j.el.isConnected) {
      jobs.splice(i, 1);
      continue;
    }
    const t = (now - j.start) / j.dur;
    if (t < 0) continue;
    if (t >= 1) {
      finalize(j);
      jobs.splice(i, 1);
      continue;
    }
    const k = ease(t);
    if (j.kind === "stroke") {
      j.el.style.strokeDashoffset = `${j.len * (1 - k)}`;
      if (j.tip && (!tipJob || j.start > tipJob.start)) tipJob = j;
    } else if (j.kind === "fill") j.el.setAttribute("fill-opacity", String(k));
    else if (j.kind === "fade") j.el.style.opacity = String(k);
    else if (j.kind === "pop") {
      j.el.style.opacity = String(Math.min(1, t * 2.4));
      j.el.style.scale = String(j.from + (1 - j.from) * backOut(t));
    } else j.el.style.clipPath = `inset(-8px ${(1 - k) * 100}% -8px 0)`;
  }
  // The pen tip sits on the end of whatever is being drawn right now.
  for (const tip of tips) {
    const mine = tipJob && tipJob.tip === tip ? tipJob : null;
    if (mine) {
      const k = ease(Math.min(1, (now - mine.start) / mine.dur));
      try {
        // Through screen space: the line may live in another SVG (an icon or
        // a sequence diagram inside a node, the back layer) than the tip does,
        // and their local coordinates differ. Mapping both through the screen
        // puts the tip exactly on the end of the line being drawn.
        const p = mine.el.getPointAtLength(mine.len * k);
        const m = mine.el.getScreenCTM();
        const owner = tip.ownerSVGElement?.getScreenCTM();
        const pt = m && owner ? new DOMPoint(p.x, p.y).matrixTransform(m).matrixTransform(owner.inverse()) : p;
        tip.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
        tip.style.opacity = "1";
      } catch {
        /* path not measurable yet */
      }
    } else tip.style.opacity = "0";
  }
  if (jobs.length) schedule();
  else {
    looping = false;
    for (const tip of tips) tip.style.opacity = "0";
  }
}

function schedule() {
  looping = true;
  requestAnimationFrame(tick);
  // Backup for when frames are throttled (window behind others): keep time moving.
  setTimeout(() => {
    if (looping && performance.now() - lastTick > 60) tick();
  }, 70);
}

function push(j: Job) {
  jobs.push(j);
  if (!looping && heldAt === null) schedule();
}

/**
 * Maven paused (or carries on): hold every drawing on the timeline where it
 * is, half-drawn strokes included, and when it carries on move everything
 * still to come later by the length of the pause, so it picks up from the
 * same point. `pen`: the timeline whose free time moves with it.
 */
export function holdDrawing(on: boolean, pen?: Pen) {
  const now = performance.now();
  if (on) {
    if (heldAt === null) heldAt = now;
    return;
  }
  if (heldAt === null) return;
  const from = heldAt;
  const d = now - from;
  heldAt = null;
  for (const j of jobs) j.start += d;
  pen?.shift(from, d);
  if (jobs.length && !looping) schedule();
}

/** Finish every pending animation inside `root` at once (restored boards). */
export function finishAll(root: Element) {
  for (let i = jobs.length - 1; i >= 0; i--) {
    if (root.contains(jobs[i].el)) {
      finalize(jobs[i]);
      jobs.splice(i, 1);
    }
  }
}

const tips = new Set<SVGElement>();
/**
 * A pen tip living in the given SVG layer: a small ink dot with a soft halo,
 * or (on the real screen) a Figma-style collaborator cursor with a name tag,
 * so it reads as "Maven is drawing here".
 */
export function makeTip(layer: SVGElement, cursor?: { label: string; color: string }): SVGElement {
  const g = document.createElementNS(SVG, "g");
  g.setAttribute("class", cursor ? "pen-tip cursor" : "pen-tip");
  g.style.opacity = "0";
  if (cursor) {
    // Rounded Figma-style arrow with its point at (0,0), then a name tag below-right of it.
    const d = "M0 0 L13.5 11.5 L5.2 11.7 L0 17 Z";
    const edge = document.createElementNS(SVG, "path");
    Object.entries({ d, fill: "#fff", stroke: "#fff", "stroke-width": "5", "stroke-linejoin": "round" }).forEach(([k, v]) => edge.setAttribute(k, v));
    edge.style.filter = "drop-shadow(0 1.5px 2.5px rgba(0,0,0,.3))";
    const arrow = document.createElementNS(SVG, "path");
    Object.entries({ d, fill: cursor.color, stroke: cursor.color, "stroke-width": "2.4", "stroke-linejoin": "round" }).forEach(([k, v]) => arrow.setAttribute(k, v));
    const w = cursor.label.length * 7.1 + 16;
    const tag = document.createElementNS(SVG, "rect");
    Object.entries({ x: "11", y: "19", width: String(w), height: "20", rx: "10", fill: cursor.color }).forEach(([k, v]) => tag.setAttribute(k, v));
    tag.style.filter = "drop-shadow(0 2px 4px rgba(0,0,0,.2))";
    const txt = document.createElementNS(SVG, "text");
    Object.entries({ x: String(11 + w / 2), y: "33", "text-anchor": "middle", fill: "#fff" }).forEach(([k, v]) => txt.setAttribute(k, v));
    txt.style.font = "600 11.5px -apple-system, system-ui, sans-serif";
    txt.textContent = cursor.label;
    g.append(edge, arrow, tag, txt);
  } else {
    const halo = document.createElementNS(SVG, "circle");
    halo.setAttribute("r", "9");
    halo.setAttribute("fill", "rgba(217,119,87,0.22)");
    const dot = document.createElementNS(SVG, "circle");
    dot.setAttribute("r", "3.4");
    dot.setAttribute("fill", "#d97757");
    g.append(halo, dot);
  }
  layer.appendChild(g);
  tips.add(g);
  return g;
}
export function dropTip(tip: SVGElement) {
  tips.delete(tip);
  tip.remove();
}

// ---------------------------------------------------------------- pen timeline

export class Pen {
  private free = 0;
  tip: SVGElement | null = null;
  reset() {
    this.free = 0;
  }
  /** Reserve `ms` on the timeline; returns [absolute start time, duration]. */
  slot(ms: number): [number, number] {
    const now = performance.now();
    const start = Math.max(now, this.free);
    const behind = start - now;
    const k = behind > 3500 ? 0.35 : behind > 2000 ? 0.6 : behind > 1000 ? 0.85 : 1;
    const dur = Math.max(30, ms * k);
    this.free = start + dur;
    return [start, dur];
  }
  pause(ms: number) {
    this.free = Math.max(performance.now(), this.free) + ms;
  }
  /** Maven was paused at `from` for `d` ms: what was still to come moves later with it. */
  shift(from: number, d: number) {
    if (this.free > from) this.free += d;
  }
  /** ms from now until the pen is free. */
  get busyFor() {
    return Math.max(0, this.free - performance.now());
  }
}

/** Trace a path like a pen stroke. `speed` is px per ms. Returns ms from now until it ends. */
export function stroke(pen: Pen, p: SVGGeometryElement, speed: number, minMs = 60, maxMs = 900, done?: () => void): number {
  let len = 0;
  try {
    len = p.getTotalLength();
  } catch {
    len = 0;
  }
  if (!len) {
    done?.();
    return pen.busyFor;
  }
  const [start, dur] = pen.slot(Math.min(maxMs, Math.max(minMs, len / speed)));
  p.style.strokeDasharray = `${len} ${len}`;
  p.style.strokeDashoffset = `${len}`;
  push({ kind: "stroke", el: p, len, start, dur, tip: pen.tip, done });
  return start + dur - performance.now();
}

export function fadeIn(pen: Pen, el: SVGElement | HTMLElement, ms = 160) {
  const [start, dur] = pen.slot(ms);
  el.style.opacity = "0";
  push({ kind: "fade", el, start, dur });
}

/**
 * Scale up into place (with a small bounce): for whatever appears on the board
 * without being drawn by the pen (widgets, 3D scenes, icons, cards, text).
 * Takes its own slot on the pen's timeline.
 */
export function popIn(pen: Pen, el: HTMLElement, ms = 340, from = 0.6) {
  const [start, dur] = pen.slot(ms);
  popAt(el, start, dur, from);
}

/** Scale up starting at an absolute time, without taking the pen's time (it rides along with other work). */
export function popAt(el: HTMLElement, start: number, dur = 380, from = 0.6) {
  el.style.opacity = "0";
  el.style.scale = String(from);
  push({ kind: "pop", el, start, dur, from });
}

function fillIn(el: SVGElement, at: number, ms = 140) {
  el.setAttribute("fill-opacity", "0");
  push({ kind: "fill", el, start: performance.now() + Math.max(0, at), dur: ms });
}

/** Draw a rough.js group: outline strokes first, then hatching line by line, then solid fills. */
export function drawGroup(pen: Pen, g: SVGGElement, outlineColor: string) {
  const paths = [...g.querySelectorAll<SVGPathElement>("path")];
  const solid = paths.filter((p) => (p.getAttribute("fill") ?? "none") !== "none");
  const lines = paths.filter((p) => !solid.includes(p));
  const outline = lines.filter((p) => p.getAttribute("stroke") === outlineColor);
  const hatch = lines.filter((p) => !outline.includes(p));
  for (const p of solid) p.style.opacity = "0";
  for (const p of outline) stroke(pen, p, 1.15, 160, 1100);
  // Hatching is quick, light work: about three times faster than outlines.
  for (const p of hatch) for (const piece of splitSubpaths(p)) stroke(pen, piece, 8, 9, 45);
  for (const p of solid) fadeIn(pen, p, 200);
}

/** Hatching comes as one path of many short lines; draw them one by one. */
function splitSubpaths(p: SVGPathElement): SVGPathElement[] {
  const d = p.getAttribute("d") ?? "";
  const parts = d.split(/(?=M)/).filter((s) => s.trim());
  if (parts.length < 2) return [p];
  const out: SVGPathElement[] = [];
  for (const part of parts) {
    const q = p.cloneNode(false) as SVGPathElement;
    q.setAttribute("d", part);
    p.parentNode?.insertBefore(q, p);
    out.push(q);
  }
  p.remove();
  return out;
}

/** Hand-write the text inside an HTML node: glyph outlines traced, then filled.
 *  The hand-written letters stay on the board; the real text stays underneath,
 *  invisible but selectable (for drill-down). `instant` draws them at once
 *  (restored boards). Falls back to a left-to-right reveal before the font loads. */
export function writeHtml(pen: Pen, node: HTMLElement, world: HTMLElement, layer: SVGElement, zoom: number, instant = false): SVGGElement | null {
  node.classList.remove("inked");
  const color = getComputedStyle(node).color;
  if (!font) {
    if (!instant) reveal(pen, node);
    return null;
  }
  const wr = world.getBoundingClientRect();
  const g = document.createElementNS(SVG, "g");
  g.setAttribute("class", "ink");
  layer.appendChild(g);
  node.classList.add("inked");
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement?.closest(".katex") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const range = document.createRange();
  const rectOf = (t: Text, i: number) => {
    range.setStart(t, i);
    range.setEnd(t, i + 1);
    return range.getBoundingClientRect();
  };
  const f = font;
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    const fs = parseFloat(getComputedStyle(t.parentElement!).fontSize) || 20;
    const txt = t.data;
    // Runs of letters that sit on one line: the browser decides where each run
    // starts (word positions, line breaks); inside a run, letters are spaced by
    // the font's own advances and kerning, so the shapes never overlap or gap.
    let i = 0;
    while (i < txt.length) {
      if (/\s/.test(txt[i])) {
        if (!instant) pen.pause(30);
        i++;
        continue;
      }
      const r0 = rectOf(t, i);
      let j = i + 1;
      while (j < txt.length && !/\s/.test(txt[j])) {
        const rj = rectOf(t, j);
        if (rj.width || rj.height) {
          if (Math.abs(rj.top - r0.top) > r0.height * 0.5) break; // the word wraps here
        }
        j++;
      }
      const run = txt.slice(i, j);
      i = j;
      if (!r0.width && !r0.height) continue;
      const x0 = (r0.left - wr.left) / zoom;
      const top = (r0.top - wr.top) / zoom;
      const baseline = top + (r0.height / zoom - fs * 1.26) / 2 + ASCENT * fs;
      const start = j - run.length;
      const missing = [...run].some((ch) => f.charToGlyph(ch).index === 0);
      // A symbol the handwriting font lacks: place every letter of this run where
      // the browser put it, and set the missing ones as ordinary text.
      const glyphs: [opentype.Glyph, number, number, number][] = [];
      if (missing) {
        for (let k = 0; k < run.length; k++) {
          const rk = rectOf(t, start + k);
          const gk = f.charToGlyph(run[k]);
          const gx = (rk.left - wr.left) / zoom;
          if (gk.index === 0) {
            const tx = document.createElementNS(SVG, "text");
            tx.setAttribute("x", String(gx));
            tx.setAttribute("y", String(baseline));
            tx.setAttribute("font-size", String(fs));
            tx.setAttribute("fill", color);
            tx.setAttribute("font-family", "Kalam, -apple-system, sans-serif");
            tx.textContent = run[k];
            g.appendChild(tx);
            if (!instant) fadeIn(pen, tx, 120);
          } else glyphs.push([gk, gx, baseline, fs]);
        }
      } else f.forEachGlyph(run, x0, baseline, fs, PLAIN, (glyph, gx, gy, gfs) => void glyphs.push([glyph, gx, gy, gfs]));
      for (const [glyph, gx, gy, gfs] of glyphs) {
        const d = pathData(glyph.getPath(gx, gy, gfs));
        if (!d) continue;
        const p = document.createElementNS(SVG, "path");
        p.setAttribute("d", d);
        p.setAttribute("fill", color);
        p.setAttribute("fill-opacity", instant ? "1" : "0");
        p.setAttribute("stroke", color);
        p.setAttribute("stroke-width", String(Math.max(0.7, fs / 26)));
        p.setAttribute("stroke-linejoin", "round");
        g.appendChild(p);
        if (instant) continue;
        const doneIn = stroke(pen, p, 1.5, 55, 260);
        fillIn(p, doneIn - 80, 160);
      }
    }
  }
  return g;
}

/** Left-to-right reveal on the pen's timeline (formulas, or before the font loads). */
export function reveal(pen: Pen, node: HTMLElement) {
  const w = node.offsetWidth || 100;
  const [start, dur] = pen.slot(Math.min(1600, 300 + w * 4));
  node.style.clipPath = "inset(-8px 100% -8px 0)";
  push({ kind: "clip", el: node, start, dur });
}

/** Reveal left to right over a set time (code lines typed in one by one). */
export function revealIn(pen: Pen, node: HTMLElement, ms: number) {
  const [start, dur] = pen.slot(ms);
  node.style.clipPath = "inset(-8px 100% -8px 0)";
  push({ kind: "clip", el: node, start, dur });
}

/** Handwritten label as glyph paths (arrow labels, group titles), centred at (cx, cy). */
export function writeLabel(pen: Pen, layer: SVGElement, text: string, cx: number, cy: number, size: number, color: string, halo = true): SVGGElement {
  const g = document.createElementNS(SVG, "g");
  layer.appendChild(g);
  if (!font) {
    const t = document.createElementNS(SVG, "text");
    t.setAttribute("x", String(cx));
    t.setAttribute("y", String(cy + size * 0.35));
    t.setAttribute("text-anchor", "middle");
    t.setAttribute("class", "svg-label");
    t.textContent = text;
    g.appendChild(t);
    fadeIn(pen, t);
    return g;
  }
  const width = font.getAdvanceWidth(text, size, PLAIN);
  const x0 = cx - width / 2;
  const baseline = cy + size * 0.32;
  if (halo) {
    const r = document.createElementNS(SVG, "rect");
    r.setAttribute("x", String(x0 - 5));
    r.setAttribute("y", String(cy - size * 0.66));
    r.setAttribute("width", String(width + 10));
    r.setAttribute("height", String(size * 1.32));
    r.setAttribute("rx", "5");
    r.setAttribute("fill", "#ffffff");
    g.appendChild(r);
  }
  for (const gp of font.getPaths(text, x0, baseline, size, PLAIN)) {
    const d = pathData(gp);
    if (!d) continue;
    const p = document.createElementNS(SVG, "path");
    p.setAttribute("d", d);
    p.setAttribute("fill", color);
    p.setAttribute("fill-opacity", "0");
    p.setAttribute("stroke", color);
    p.setAttribute("stroke-width", String(Math.max(0.55, size / 28)));
    g.appendChild(p);
    const doneIn = stroke(pen, p, 1.5, 45, 220);
    fillIn(p, doneIn - 70, 140);
  }
  return g;
}

/** Symbols the handwriting font doesn't have, written out the way a person would. */
const SPELL: Record<string, string> = {
  "→": "->", "←": "<-", "↔": "<->", "⇒": "=>", "⇐": "<=", "≈": "~", "≤": "<=", "≥": ">=", "≠": "!=", "×": "x", "÷": "/",
  "−": "-", "–": "-", "—": "-", "…": "...", "·": "*", "•": "*", "±": "+/-", "√": "sqrt", "∞": "inf", "π": "pi",
  "θ": "theta", "α": "alpha", "β": "beta", "γ": "gamma", "δ": "delta", "Δ": "delta", "λ": "lambda", "μ": "mu",
  "σ": "sigma", "Σ": "sum", "∑": "sum", "∫": "integral", "²": "^2", "³": "^3", "°": " deg", "“": '"', "”": '"', "‘": "'", "’": "'",
};

/** Text the handwriting can write: symbols it lacks are spelled out (an arrow as "->"). */
export function inkable(text: string): string {
  const f = font as unknown as { hasChar?: (c: string) => boolean } | null;
  if (!f?.hasChar) return text;
  let out = "";
  for (const ch of text) out += f.hasChar(ch) ? ch : (SPELL[ch] ?? ch);
  return out;
}

/** Width of a handwritten label, for layout. */
export function labelWidth(text: string, size: number) {
  return font ? font.getAdvanceWidth(text, size, PLAIN) : text.length * size * 0.5;
}

// ---------------------------------------------------------------- the board's clean style
//
// The whiteboard no longer hand-writes: words appear with a soft wipe, labels
// are small pills like the ones in the 3D scenes, and shapes are drawn as a
// clean outline that then fills in. (The screen overlay keeps the handwriting
// above.)

// What travels on an arrow is set like the scenes' link chips, in the code font
// (Recursive with its Mono and Casual axes: 0.6 em a character, so it is measured
// by count; a canvas can't set those axes). Titles and small caps are Fredoka.
export const PILL_FONT = '500 12px "Recursive Variable", ui-monospace, "SF Mono", Menlo, monospace';
export const CODE_AXES = '"MONO" 1, "CASL" 1';
export const CAPS_FONT = '600 10.5px "Fredoka Variable", "Fredoka", -apple-system, system-ui, sans-serif';
export const TITLE_FONT = '600 15px "Fredoka Variable", "Fredoka", -apple-system, system-ui, sans-serif';
const BOARD_INK = "#1f1d1b";
const BOARD_PAPER = "#fffdf8";

/** The board's fonts, loaded (labels are measured with them). */
export const boardFontsReady: Promise<void> = (() => {
  try {
    return Promise.all([PILL_FONT, CAPS_FONT, TITLE_FONT, '600 12px "Fredoka Variable"', '500 19px "Nunito Variable"'].map((f) => document.fonts.load(f).catch(() => []))).then(() => {});
  } catch {
    return Promise.resolve();
  }
})();

let measureCtx: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string, font: string): number {
  if (font === PILL_FONT) return monoMeasure(text, 12);
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return text.length * 7.3;
  measureCtx.font = font;
  return measureCtx.measureText(text).width;
}

export type LabelKind = "pill" | "title" | "caps" | "plain";
const KIND_FONT: Record<LabelKind, string> = { pill: PILL_FONT, title: TITLE_FONT, caps: CAPS_FONT, plain: PILL_FONT };
const CAPS_SPACING = 1.6;
const capsText = (t: string) => t.toUpperCase();
/** Labels stay short on the board: a long one is cut with an ellipsis. */
const LABEL_MAX = 44;
const clip = (t: string) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > LABEL_MAX ? s.slice(0, LABEL_MAX - 1).trimEnd() + "…" : s;
};

/** Width of a board label as drawn (a pill includes its padding and border). */
export function pillWidth(text0: string, kind: LabelKind = "pill"): number {
  const text = clip(text0);
  if (kind === "caps") return textWidth(capsText(text), CAPS_FONT) + text.length * CAPS_SPACING;
  const w = textWidth(text, KIND_FONT[kind]);
  return kind === "pill" ? w + 20 : w;
}

/** A clean label centred at (cx, cy) (or starting at cx with anchor "start"):
 *  a pill like the 3D scenes' link labels, a title, small caps, or plain text.
 *  Fades in on the pen's timeline; with no pen it is simply there. */
export function pillLabel(
  pen: Pen | null,
  layer: SVGElement,
  text: string,
  cx: number,
  cy: number,
  opts: { kind?: LabelKind; color?: string; fill?: string; anchor?: "middle" | "start" } = {},
): SVGGElement {
  const kind = opts.kind ?? "pill";
  const g = document.createElementNS(SVG, "g") as SVGGElement;
  g.setAttribute("class", `b-label b-${kind}`);
  layer.appendChild(g);
  const shown = kind === "caps" ? capsText(clip(text)) : clip(text);
  const w = pillWidth(text, kind);
  const left = opts.anchor === "start" ? cx : cx - w / 2;
  const set = (e: Element, a: Record<string, string | number>) => {
    for (const [k, v] of Object.entries(a)) e.setAttribute(k, String(v));
    return e;
  };
  if (kind === "pill") {
    const h = 22;
    const y = cy - h / 2;
    g.appendChild(set(document.createElementNS(SVG, "rect"), { x: left, y: y + 1.6, width: w, height: h, rx: h / 2, fill: BOARD_INK }));
    g.appendChild(set(document.createElementNS(SVG, "rect"), { x: left, y, width: w, height: h, rx: h / 2, fill: opts.fill ?? BOARD_PAPER, stroke: BOARD_INK, "stroke-width": 1.6 }));
  } else if (kind === "caps") {
    // a soft knock-out so a dashed line under the words doesn't run through them
    g.appendChild(set(document.createElementNS(SVG, "rect"), { x: left - 5, y: cy - 8, width: w + 10, height: 16, rx: 4, fill: opts.fill ?? "#f5f0e7" }));
  }
  const t = document.createElementNS(SVG, "text");
  set(t, {
    x: kind === "pill" ? left + w / 2 : opts.anchor === "start" ? left : cx,
    y: cy,
    "text-anchor": kind === "pill" || opts.anchor !== "start" ? "middle" : "start",
    "dominant-baseline": "central",
    fill: opts.color ?? BOARD_INK,
  });
  t.style.font = KIND_FONT[kind];
  if (KIND_FONT[kind] === PILL_FONT) t.style.fontVariationSettings = CODE_AXES;
  if (kind === "caps") t.style.letterSpacing = `${CAPS_SPACING}px`;
  t.textContent = shown;
  g.appendChild(t);
  if (shown !== text.trim()) {
    // the whole label on hover
    const tip = document.createElementNS(SVG, "title");
    tip.textContent = text;
    g.appendChild(tip);
  }
  if (pen) fadeIn(pen, g, kind === "title" ? 260 : 200);
  return g;
}

/** Words on the board appear with a soft left-to-right wipe, at about reading pace. */
export function typeHtml(pen: Pen, node: HTMLElement, instant = false) {
  node.classList.remove("inked");
  if (instant) return;
  const chars = (node.textContent ?? "").trim().length;
  revealIn(pen, node, Math.min(1400, 260 + chars * 18));
}

/** A clean shape: its outlines are drawn, then its fill (with its shadow) fades in. */
export function drawShape(pen: Pen, outlines: SVGGeometryElement[], solid: SVGElement | null, speed = 1.2) {
  if (solid) solid.style.opacity = "0";
  for (const p of outlines) stroke(pen, p, speed, 140, 900);
  if (solid) fadeIn(pen, solid, 220);
}
