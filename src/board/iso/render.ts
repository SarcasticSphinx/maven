// Draws a scene into a card: SVG for the 3D objects (crisp at any zoom),
// HTML for words (the board's own fonts), and a light animation loop for the
// camera, objects popping in, and packets running along the links.

import { f, makeView, type Op, type P2, type V3 } from "./geom";
import { buildFrame, hitTest, monoMeasure, PILL_FS, type Anim, type Frame, type Measure, type PillOut } from "./frame";
import type { Layout } from "./layout";
import { FLOW, INK, tones } from "./palette";
import { cardSize, modelFrom, solve, type CardSize, type Solved } from "./solve";
import { paceReveal } from "./pace";
import { str, type SceneIn, type SModel } from "./spec";

export type IconFn = (name: string) => string | null; // inner markup of a 24x24 stroke icon

/**
 * Real text widths from the browser (the same fonts the labels use, emoji and
 * all), cached. Falls back to the monospace model where there is no canvas.
 */
const widthCache = new Map<string, number>();
let ctx2d: CanvasRenderingContext2D | null | undefined;
/** Width of a scene label as set: names (bold) in Fredoka, measured on a canvas;
 *  everything else in the code font, monospaced at 0.6 em (monoMeasure, exact,
 *  since a canvas can't set Recursive's Mono axis). */
export const canvasMeasure: Measure & { key?: string } = (t, px, bold) => {
  if (!bold) return monoMeasure(t, px);
  if (ctx2d === undefined) {
    try {
      ctx2d = typeof document !== "undefined" ? document.createElement("canvas").getContext("2d") : null;
    } catch {
      ctx2d = null;
    }
  }
  if (!ctx2d) return monoMeasure(t, px, bold);
  const k = `${px}|${bold ? 1 : 0}|${t}`;
  let w = widthCache.get(k);
  if (w === undefined) {
    ctx2d.font = `600 ${px}px "Fredoka Variable", "Fredoka", -apple-system, system-ui, sans-serif`;
    // a hair of slack for rounding; never absurdly narrow (a font that hasn't arrived)
    w = Math.max(ctx2d.measureText(t).width * 1.02 + 1, monoMeasure(t, px) * 0.6);
    if (widthCache.size > 5000) widthCache.clear();
    widthCache.set(k, w);
  }
  return w;
};
canvasMeasure.key = "canvas";
// widths taken before the label font arrived are retaken once it has
if (typeof document !== "undefined" && document.fonts?.ready) void document.fonts.ready.then(() => widthCache.clear());
/** Where a part was clicked: its id and the pointer's place on screen. */
export type PickAt = { id: string; x: number; y: number };
export type SceneOpts = { onPick?: (label: string, at: PickAt) => void; icon: IconFn; maxW?: number; maxH?: number; minW?: number; minH?: number; measure?: Measure; ownSize?: boolean };
export type SceneHandle = {
  start: (instant: boolean) => void;
  /** Maven paused: parts still to come wait (true) until it carries on (false). */
  pause: (on: boolean) => void;
  update: (steps: SceneIn[]) => void;
  focus: (on?: string | string[] | null) => void;
  /** Maven is working on this part (a question about it): a marching ring around it; null clears it. */
  busy: (id: string | null) => void;
  turn: (by: number) => void;
  size: () => CardSize;
  frame: () => Frame | null;
  dispose: () => void;
};

const SVGNS = "http://www.w3.org/2000/svg";
let mounts = 0;
const REDUCED = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const poly = (pts: P2[], closed = true) => {
  if (!pts.length) return "";
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length; i++) d += `L${f(pts[i][0])} ${f(pts[i][1])}`;
  return closed ? d + "Z" : d;
};
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const clamp01 = (n: number) => (n < 0 ? 0 : n > 1 ? 1 : n);
const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
/** A soft overshoot, so things land with a little bounce. */
const pop = (t: number) => {
  const x = clamp01(t);
  const c1 = 1.5;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};

/** SVG markup for a list of draw ops (shared with still pictures of single objects). */
export function opsToSvg(ops: Op[], gid: string): string {
  let defs = "";
  let body = "";
  let k = 0;
  for (const o of ops) {
    const op = o.op !== undefined && o.op < 0.999 ? ` opacity="${o.op.toFixed(2)}"` : "";
    switch (o.t) {
      case "poly":
        if (o.pts.length < 3) break;
        body += `<path d="${poly(o.pts)}" fill="${o.fill}"${o.seam ? ` stroke="${o.fill}" stroke-width=".8" stroke-linejoin="round"` : ""}${op}/>`;
        break;
      case "hgrad": {
        if (o.pts.length < 3 || !o.stops.length) break;
        const id = `${gid}h${k++}`;
        const x0 = o.stops[0].x;
        const x1 = o.stops[o.stops.length - 1].x;
        const span = Math.abs(x1 - x0) < 0.01 ? 0 : x1 - x0;
        if (!span) {
          body += `<path d="${poly(o.pts)}" fill="${o.stops[0].c}"${op}/>`;
          break;
        }
        let last = 0;
        const stops = o.stops
          .map((s) => {
            const off = Math.max(last, clamp01((s.x - x0) / span));
            last = off;
            return `<stop offset="${off.toFixed(4)}" stop-color="${s.c}"/>`;
          })
          .join("");
        defs += `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${f(x0)}" y1="0" x2="${f(x1)}" y2="0">${stops}</linearGradient>`;
        body += `<path d="${poly(o.pts)}" fill="url(#${id})" stroke="url(#${id})" stroke-width=".6"${op}/>`;
        break;
      }
      case "vgrad": {
        if (o.pts.length < 3) break;
        const id = `${gid}v${k++}`;
        const span = o.y1 - o.y0;
        if (span < 0.5) {
          body += `<path d="${poly(o.pts)}" fill="${o.c1}"${op}/>`;
          break;
        }
        defs += `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${f(o.y0)}" x2="0" y2="${f(o.y1)}"><stop offset="0" stop-color="${o.c0}"/><stop offset=".55" stop-color="${o.c1}"/><stop offset="1" stop-color="${o.c1}"/></linearGradient>`;
        body += `<path d="${poly(o.pts)}" fill="url(#${id})"${op}/>`;
        break;
      }
      case "rgrad": {
        const id = `${gid}r${k++}`;
        defs += `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${f(o.cx)}" cy="${f(o.cy)}" r="${f(Math.max(0.5, o.r * 1.15))}" fx="${f(o.hx)}" fy="${f(o.hy)}"><stop offset="0" stop-color="${o.c0}"/><stop offset="1" stop-color="${o.c1}"/></radialGradient>`;
        body += o.pts && o.pts.length > 2 ? `<path d="${poly(o.pts)}" fill="url(#${id})"${op}/>` : `<circle cx="${f(o.cx)}" cy="${f(o.cy)}" r="${f(Math.max(0.3, o.r))}" fill="url(#${id})"${op}/>`;
        break;
      }
      case "line":
        if (o.pts.length < 2) break;
        body += `<path d="${poly(o.pts, !!o.closed)}" fill="none" stroke="${o.stroke}" stroke-width="${f(o.sw)}" stroke-linecap="${o.cap ?? "round"}" stroke-linejoin="round"${o.dash ? ` stroke-dasharray="${o.dash}"` : ""}${op}/>`;
        break;
      case "outline":
        if (o.pts.length < 2) break;
        body += `<path d="${poly(o.pts)}" fill="none" stroke="${INK}" stroke-width="${f(o.sw)}" stroke-linejoin="round"${o.dash ? ` stroke-dasharray="${o.dash}"` : ""}${op}/>`;
        break;
      case "circle":
        body += `<circle cx="${f(o.cx)}" cy="${f(o.cy)}" r="${f(Math.max(0.2, o.r))}" fill="${o.fill}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${f(o.sw ?? 1.5)}"` : ""}${op}/>`;
        break;
      case "path":
        body += `<path d="${o.d}" fill="${o.fill}"${o.stroke ? ` stroke="${o.stroke}" stroke-width="${f(o.sw ?? 1.5)}" stroke-linejoin="round"` : ""}${op}/>`;
        break;
    }
  }
  return (defs ? `<defs>${defs}</defs>` : "") + body;
}

/**
 * Fade something in with a CSS animation, then drop the animation so the end
 * state never depends on animation frames (a hidden window may not run them).
 */
const fadeIn = (x: Element & ElementCSSInlineStyle, delay = 0, dur = 0.3) => {
  x.style.animation = `iso-in ${dur}s ${delay}s ease both`;
  setTimeout(() => (x.style.animation = ""), (delay + dur) * 1000 + 80);
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: Element) => {
  const e = document.createElement(tag);
  e.className = cls;
  parent?.appendChild(e);
  return e;
};
const sv = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, parent?: Element) => {
  const e = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  parent?.appendChild(e);
  return e;
};

export function mountScene(host: HTMLElement, steps0: SceneIn[], opts: SceneOpts): SceneHandle {
  const uid = `iso${++mounts}`;
  const measure = opts.measure ?? canvasMeasure;
  const iconCache = new Map<string, string>();
  const iconSvg = (name: string, px: number, stroke = 2) => {
    const key = name;
    let inner = iconCache.get(key);
    if (inner === undefined) {
      inner = opts.icon(name) ?? opts.icon("box") ?? "";
      iconCache.set(key, inner);
    }
    return inner ? `<svg viewBox="0 0 24 24" width="${f(px)}" height="${f(px)}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>` : "";
  };

  // ---------------------------------------------------------------- DOM
  host.classList.add("iso");
  host.replaceChildren();
  const stage = el("div", "iso-stage", host);
  const svg = sv("svg", { class: "iso-svg", "aria-hidden": "true" }, stage);
  const defs = sv("defs", {}, svg);
  defs.innerHTML =
    `<filter id="${uid}-blur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="3.2"/></filter>` +
    // the floor grid fades out toward every edge, so a scene melts into the board
    `<radialGradient id="${uid}-fadeG" cx=".5" cy=".55" r=".56"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset=".6" stop-color="#fff" stop-opacity=".85"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>` +
    `<mask id="${uid}-fade" maskUnits="userSpaceOnUse" x="-10000" y="-10000" width="20000" height="20000"><rect x="-10000" y="-10000" width="20000" height="20000" fill="url(#${uid}-fadeG)"/></mask>`;
  const fadeRect = defs.querySelector("rect")!;
  const gridWrap = sv("g", { mask: `url(#${uid}-fade)` }, svg);
  const gridCam = sv("g", {}, gridWrap);
  const grid = sv("path", { class: "iso-grid", fill: "none", "vector-effect": "non-scaling-stroke" }, gridCam);
  const cam = sv("g", { class: "iso-cam" }, svg);
  const lGround = sv("g", { class: "iso-ground" }, cam);
  const busyRing = sv("path", { class: "iso-busy", fill: "none", "vector-effect": "non-scaling-stroke" }, lGround);
  busyRing.style.display = "none";
  const lShadow = sv("g", { class: "iso-shadow", filter: `url(#${uid}-blur)` }, cam);
  const lLinks = sv("g", { class: "iso-links" }, cam);
  const lPackets = sv("g", { class: "iso-packets" }, cam);
  const lZoneText = sv("g", { class: "iso-zone-titles" }, cam);
  const lObjs = sv("g", { class: "iso-objs" }, cam);
  const lFront = sv("g", { class: "iso-links-front" }, cam);
  const lLeaders = sv("path", { class: "iso-leaders", fill: "none" }, cam);
  const lLeaderDots = sv("path", { class: "iso-leader-dots" }, cam);
  const labels = el("div", "iso-labels", stage);
  const hud = el("div", "iso-hud", host);
  const caption = el("div", "iso-caption", hud);
  const metricsEl = el("div", "iso-metrics", hud);
  const infoEl = el("div", "iso-info", hud);
  const legendEl = el("div", "iso-legend", hud);
  const tools = el("div", "iso-tools", hud);
  const btnOut = el("button", "iso-btn", tools);
  const btnIn = el("button", "iso-btn", tools);
  const btnFit = el("button", "iso-btn iso-fit", tools);
  btnOut.title = "Zoom out";
  btnIn.title = "Zoom in (or pinch)";
  btnFit.title = "Show the whole picture";
  btnOut.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14"/></svg>`;
  btnIn.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M5 12h14M12 5v14"/></svg>`;
  btnFit.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>`;
  btnFit.style.display = "none";
  const btnL = el("button", "iso-btn", tools);
  const btnR = el("button", "iso-btn", tools);
  btnL.title = "Turn left";
  btnR.title = "Turn right";
  btnL.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>`;
  btnR.innerHTML = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/></svg>`;

  // ---------------------------------------------------------------- state
  let steps = steps0.slice();
  let solved: Solved = solve(modelFrom(steps), measure);
  let model: SModel = solved.model;
  let layout: Layout = solved.layout;
  let size: CardSize = cardSize(solved, opts);
  let started = false;
  let alive = true;
  let frame: Frame | null = null;
  let yaw = 0;
  let yawGoal = 0;
  let dirty = true;
  let focusSet: Set<string> | null = null;
  /** The part Maven is answering a question about (marked with a ring), if any. */
  let busyId: string | null = null;
  /** A view the learner zoomed or moved by hand; null: the camera shows the whole picture. */
  let userCam: { x: number; y: number; z: number } | null = null;
  /** The zoom that shows the whole picture (from the last aim). */
  let fitZ = 1;
  /** When Maven was paused (parts due after it wait), or null while it talks. */
  let pausedAt: number | null = null;
  /** The build's clock: it stands still while Maven is paused. */
  const buildNow = () => pausedAt ?? performance.now();
  /** The focus that applies now: requested ids that are in the scene (a step may ask before its nodes arrive). */
  const liveFocus = (): Set<string> | null => {
    if (!focusSet) return null;
    const s = new Set([...focusSet].filter((id) => model.nodes.some((n) => n.id === id)));
    return s.size ? s : null;
  };
  const anim = new Map<string, Anim & { born: number; moveT: number; mx: number; my: number }>();
  const camNow = { x: 0, y: 0, z: 1 };
  const camGoal = { x: 0, y: 0, z: 1 };
  let camInit = false;
  const nodeEls = new Map<string, { g: SVGGElement; html: string; op: string }>();
  const shadowEls = new Map<string, SVGPathElement>();
  const tintEls = new Map<string, SVGPathElement>();
  const linkEls = new Map<string, { path: SVGPathElement; head: SVGPathElement; tail: SVGPathElement; born: number }>();
  const zoneEls = new Map<string, { path: SVGPathElement; text: SVGTextElement; knock: SVGPathElement }>();
  const faceEls = new Map<string, { div: HTMLDivElement; key: string }>();
  const pillEls = new Map<string, { div: HTMLDivElement; key: string }>();
  const packets = new Map<string, SVGElement[]>();
  let lastT = performance.now();

  const setSize = () => {
    if (opts.ownSize === false) return; // the board component sizes the card itself
    host.style.width = `${size.w}px`;
    host.style.height = `${size.h}px`;
  };
  setSize();

  // ---------------------------------------------------------------- HUD
  let hudKey = "";
  const drawHud = () => {
    const m = model;
    const flows = [...new Set(m.links.flatMap((l) => (l.flow === "both" ? ["request", "response"] : l.flow ? [l.flow] : [])))];
    const key = JSON.stringify([m.title, m.metrics, m.card, flows, m.legend]);
    if (key === hudKey) return;
    const prevVals = new Map([...metricsEl.querySelectorAll<HTMLElement>(".iso-chip")].map((c) => [c.dataset.k ?? "", c.dataset.v ?? ""]));
    hudKey = key;
    caption.textContent = m.title;
    caption.style.display = m.title ? "" : "none";
    metricsEl.style.top = m.title ? "34px" : "12px";
    metricsEl.innerHTML = m.metrics
      .map((mt) => {
        const st = /^(bad|red|error|slow|high|fail)/.test(mt.state) ? "bad" : /^(good|ok|green|fast|low)/.test(mt.state) ? "good" : /^(warn|hot|medium|mid)/.test(mt.state) ? "warn" : "";
        return `<div class="iso-chip${st ? ` iso-${st}` : ""}" data-k="${esc(mt.label)}" data-v="${esc(mt.value)}"><span class="iso-k">${esc(mt.label)}</span><span class="iso-v">${esc(mt.value)}</span></div>`;
      })
      .join("");
    metricsEl.querySelectorAll<HTMLElement>(".iso-chip").forEach((c) => {
      const before = prevVals.get(c.dataset.k ?? "");
      if (before !== undefined && before !== c.dataset.v) c.classList.add("iso-changed");
    });
    if (m.card) {
      const c = m.card;
      infoEl.style.display = "";
      infoEl.innerHTML =
        (c.title ? `<div class="iso-t">${iconSvg("info", 12, 2.4)}<span>${esc(c.title)}</span></div>` : "") +
        c.rows
          .map((r, i) => {
            const third = (r[2] ?? "").toLowerCase();
            const word = /^(good|ok|yes|pass|fast|win|best)$/.test(third) ? "good" : /^(bad|no|fail|slow|lose|worst|error)$/.test(third) ? "bad" : "";
            const cls = c.good.includes(i + 1) || word === "good" ? "iso-good" : c.bad.includes(i + 1) || word === "bad" ? "iso-bad" : "";
            const rest = word ? r.slice(1, 2) : r.slice(1);
            return `<div class="iso-r ${cls}"><span>${esc(r[0] ?? "")}</span><span>${esc(rest.filter(Boolean).join(" · "))}</span></div>`;
          })
          .join("");
    } else infoEl.style.display = "none";
    if (m.legend && flows.length) {
      legendEl.style.display = "";
      legendEl.innerHTML = flows
        .slice(0, 6)
        .map((k) => {
          const fl = FLOW[k] ?? FLOW.request;
          const dot = fl.ring ? `<i style="border-color:${fl.fill};background:transparent"></i>` : fl.shape === "square" ? `<i class="iso-sq" style="background:${fl.fill}"></i>` : `<i style="background:${fl.fill}"></i>`;
          return `<span>${dot}${esc(fl.label)}</span>`;
        })
        .join("");
    } else legendEl.style.display = "none";
  };

  // ---------------------------------------------------------------- camera

  /** Where the picture may go: the card minus the caption, chips and buttons; the info card takes a free corner. */
  let infoCorner = "";
  const fitBox = (b: { x0: number; y0: number; x1: number; y1: number }, maxZ: number, fr: Frame | null) => {
    const W = host.clientWidth || size.w;
    const H = host.clientHeight || size.h;
    const bw = Math.max(1, b.x1 - b.x0);
    const bh = Math.max(1, b.y1 - b.y0);
    const top = size.top;
    const bottom = size.bottom;
    const side = size.side;
    const tryArea = (ax0: number, ay0: number, ax1: number, ay1: number) => {
      const aw = Math.max(40, ax1 - ax0);
      const ah = Math.max(40, ay1 - ay0);
      const z = Math.max(0.3, Math.min(maxZ, aw / bw, ah / bh));
      return { z, x: ax0 + (aw - bw * z) / 2 - b.x0 * z, y: ay0 + (ah - bh * z) / 2 - b.y0 * z };
    };
    const full = tryArea(side, top, W - side, H - bottom);
    if (!model.card || !infoEl.offsetWidth || !fr) {
      setInfoCorner("tr");
      return full;
    }
    const iw = infoEl.offsetWidth;
    const ih = infoEl.offsetHeight;
    const y0 = Math.max(12, top - 6);
    const corners: Record<string, { x: number; y: number }> = {
      tr: { x: W - 14 - iw, y: y0 },
      tl: { x: 14, y: y0 },
      br: { x: W - 14 - iw, y: H - 38 - ih },
      bl: { x: 14, y: H - 38 - ih },
    };
    // what the picture covers, in card pixels, at a given camera
    const covers = (c: { x: number; y: number; z: number }, r: { x: number; y: number }) => {
      const R = { x0: r.x - 8, y0: r.y - 8, x1: r.x + iw + 8, y1: r.y + ih + 8 };
      const hit = (x0: number, y0: number, x1: number, y1: number) => {
        const a = x0 * c.z + c.x, b2 = y0 * c.z + c.y, cc = x1 * c.z + c.x, d = y1 * c.z + c.y;
        return a < R.x1 && cc > R.x0 && b2 < R.y1 && d > R.y0;
      };
      for (const n of fr.nodes) if (hit(n.bb.x0, n.bb.y0, n.bb.x1, n.bb.y1)) return true;
      for (const p of fr.pills) if (hit(p.rect.x, p.rect.y, p.rect.x + p.rect.w, p.rect.y + p.rect.h)) return true;
      for (const l of fr.links)
        for (let i = 0; i + 1 < l.pts.length; i++) {
          const [p, q] = [l.pts[i], l.pts[i + 1]];
          if (hit(Math.min(p[0], q[0]), Math.min(p[1], q[1]), Math.max(p[0], q[0]), Math.max(p[1], q[1]))) return true;
        }
      return false;
    };
    for (const k of ["tr", "tl", "br", "bl"]) {
      if (!covers(full, corners[k])) {
        setInfoCorner(k);
        return full;
      }
    }
    // no free corner: give the info card its own column or row
    const leftOf = tryArea(side, top, W - side - iw - 16, H - bottom);
    const below = tryArea(side, y0 + ih + 10, W - side, H - bottom);
    setInfoCorner("tr");
    return leftOf.z >= below.z ? leftOf : below;
  };
  const setInfoCorner = (k: string) => {
    if (k === infoCorner) return;
    infoCorner = k;
    const y0 = `${Math.max(12, size.top - 6)}px`;
    infoEl.style.top = k[0] === "t" ? y0 : "";
    infoEl.style.bottom = k[0] === "b" ? "38px" : "";
    infoEl.style.left = k[1] === "l" ? "14px" : "";
    infoEl.style.right = k[1] === "r" ? "14px" : "";
  };
  let rest: { key: string; f: Frame } | null = null;
  /** The picture as it will look once everything has landed (what the camera frames). */
  const restFrame = () => {
    const lf = liveFocus();
    // What is (or is about to be) on the floor; before anything has appeared, the first part to come.
    const now = buildNow();
    let shown = model.nodes.filter((n) => {
      const a = anim.get(n.id);
      return !started || !a || a.born === -Infinity || a.born <= now + 150;
    });
    if (!shown.length && model.nodes.length) {
      const first = model.nodes.reduce((b, n) => ((anim.get(n.id)?.born ?? 0) < (anim.get(b.id)?.born ?? 0) ? n : b));
      shown = [first];
    }
    const hidden = new Map(model.nodes.filter((n) => !shown.includes(n)).map((n) => [n.id, { s: 0, op: 0, dx: 0, dy: 0, dim: false }]));
    const key = `${yawGoal}|${steps.length}|${lf ? [...lf].join(",") : ""}|${solved.gap}|${shown.map((n) => n.id).join(",")}`;
    if (!rest || rest.key !== key) rest = { key, f: buildFrame(model, layout, makeView(yawGoal), measure, hidden, { focus: lf }) };
    return rest.f;
  };
  /** Keep a hand-set view on the picture: part of it always stays in the card. */
  const clampView = (c: { x: number; y: number; z: number }) => {
    const b = restFrame().bounds;
    const W = host.clientWidth || size.w;
    const H = host.clientHeight || size.h;
    const z = Math.min(fitZ * 3.5, Math.max(fitZ * 0.85, c.z));
    let { x, y } = c;
    const m = Math.min(120, W / 3, H / 3);
    const x0 = x + b.x0 * z;
    const x1 = x + b.x1 * z;
    const y0 = y + b.y0 * z;
    const y1 = y + b.y1 * z;
    if (x1 < m) x += m - x1;
    if (x0 > W - m) x -= x0 - (W - m);
    if (y1 < m) y += m - y1;
    if (y0 > H - m) y -= y0 - (H - m);
    return { x, y, z };
  };
  const aimCamera = (snap: boolean) => {
    const fr = restFrame();
    // Always the whole picture. A focus dims everything else instead of zooming
    // past it, so nothing is ever cut off at the card's edge; a closer look is
    // the learner's own zoom (pinch, Command-scroll, or the + key).
    const c = fitBox(fr.bounds, 1.45, fr);
    fitZ = c.z;
    const goal = userCam ? (userCam = clampView(userCam)) : c;
    camGoal.x = goal.x;
    camGoal.y = goal.y;
    camGoal.z = goal.z;
    if (snap || !camInit) {
      camNow.x = goal.x;
      camNow.y = goal.y;
      camNow.z = goal.z;
      camInit = true;
    }
  };
  const applyCam = () => {
    const t = `translate(${f(camNow.x)} ${f(camNow.y)}) scale(${camNow.z.toFixed(4)})`;
    cam.setAttribute("transform", t);
    gridCam.setAttribute("transform", t);
    labels.style.transform = `translate(${camNow.x.toFixed(2)}px, ${camNow.y.toFixed(2)}px) scale(${camNow.z.toFixed(4)})`;
    fadeRect.setAttribute("y", "0");
    fadeRect.setAttribute("height", String(host.clientHeight || size.h));
    fadeRect.setAttribute("x", "0");
    fadeRect.setAttribute("width", String(host.clientWidth || size.w));
  };

  // ---------------------------------------------------------------- drawing

  const drawGrid = () => {
    const v = makeView(yaw);
    const b = layout.bounds;
    const pad = 14;
    const x0 = Math.floor(b.x0) - pad;
    const x1 = Math.ceil(b.x1) + pad;
    const y0 = Math.floor(b.y0) - pad;
    const y1 = Math.ceil(b.y1) + pad;
    let d = "";
    const P = (x: number, y: number) => {
      const xr = x * v.c - y * v.s;
      const yr = x * v.s + y * v.c;
      return `${f((xr - yr) * 0.8660254 * v.S)} ${f(((xr + yr) * 0.5) * v.S)}`;
    };
    for (let x = x0; x <= x1; x++) d += `M${P(x, y0)}L${P(x, y1)}`;
    for (let y = y0; y <= y1; y++) d += `M${P(x0, y)}L${P(x1, y)}`;
    grid.setAttribute("d", d);
  };

  const pillHtml = (p: PillOut) => {
    if (p.kind === "meter") {
      const v = p.meter ?? 0;
      const col = v > 85 ? "#e7766b" : v > 65 ? "#efb25a" : "#8fca7d";
      return `${iconSvg("cpu", 13, 2.2)}<span class="iso-bar"><i style="width:${v}%;background:${col}"></i></span><span>${v}%</span>`;
    }
    if (p.kind === "link" && p.flow) {
      // the same dot as the packets on this link (and the legend); both ways: half and half
      if (p.flow === "both") return `<i class="iso-fd" style="background:linear-gradient(90deg, ${FLOW.request.fill} 50%, ${FLOW.response.fill} 50%)"></i><span>${esc(p.text)}</span>`;
      const fl = FLOW[p.flow] ?? FLOW.request;
      const dot = fl.ring ? `<i class="iso-fd" style="border-color:${fl.fill};background:transparent"></i>` : `<i class="iso-fd${fl.shape === "square" ? " iso-sq" : ""}" style="background:${fl.fill}"></i>`;
      return `${dot}<span>${esc(p.text)}</span>`;
    }
    return `${p.icon ? iconSvg(p.icon, 13, 2.4) : ""}<span>${esc(p.text)}</span>`;
  };

  const draw = (fr: Frame, now: number) => {
    // objects, back to front
    const want = new Set(fr.nodes.map((n) => n.id));
    for (const [id, e] of nodeEls)
      if (!want.has(id)) {
        e.g.style.transition = "opacity .3s";
        e.g.style.opacity = "0";
        const g = e.g;
        setTimeout(() => g.remove(), 320);
        nodeEls.delete(id);
        shadowEls.get(id)?.remove();
        shadowEls.delete(id);
        tintEls.get(id)?.remove();
        tintEls.delete(id);
      }
    let prev: Element | null = null;
    fr.nodes.forEach((n, i) => {
      let e = nodeEls.get(n.id);
      if (!e) {
        const g = sv("g", { "data-id": n.id });
        e = { g, html: "", op: "" };
        nodeEls.set(n.id, e);
      }
      const html = opsToSvg(n.ops, `${uid}-${i}-${n.id.replace(/[^a-zA-Z0-9_-]/g, "_")}-`);
      if (html !== e.html) {
        e.html = html;
        e.g.innerHTML = html;
      }
      const op = n.op < 0.999 ? n.op.toFixed(3) : "";
      if (op !== e.op) {
        e.op = op;
        if (op) e.g.setAttribute("opacity", op);
        else e.g.removeAttribute("opacity");
      }
      const next: Element | null = prev ? prev.nextElementSibling : lObjs.firstElementChild;
      if (next !== e.g) lObjs.insertBefore(e.g, next);
      prev = e.g;
      // shadow and state glow on the floor
      if (n.shadow) {
        let s = shadowEls.get(n.id);
        if (!s) {
          s = sv("path", { fill: INK }, lShadow);
          shadowEls.set(n.id, s);
        }
        s.setAttribute("d", poly(n.shadow));
        s.setAttribute("opacity", (0.13 * n.op).toFixed(3));
      } else {
        shadowEls.get(n.id)?.remove();
        shadowEls.delete(n.id);
      }
      if (n.tint) {
        let t = tintEls.get(n.id);
        if (!t) {
          t = sv("path", {}, lGround);
          tintEls.set(n.id, t);
        }
        t.setAttribute("d", poly(n.tint.pts));
        t.setAttribute("fill", n.tint.color);
        t.setAttribute("fill-opacity", (0.42 * n.op).toFixed(3));
        t.setAttribute("stroke", n.tint.color);
        t.setAttribute("stroke-width", "2");
        t.setAttribute("stroke-opacity", (0.95 * n.op).toFixed(3));
        t.setAttribute("stroke-linejoin", "round");
      } else {
        tintEls.get(n.id)?.remove();
        tintEls.delete(n.id);
      }
    });
    // the part Maven is thinking about: a marching ring on the floor around it
    const bn = busyId ? fr.nodes.find((n) => n.id === busyId) : null;
    if (bn) {
      let ring: P2[];
      if (bn.shadow && bn.shadow.length > 2) {
        const cx = bn.shadow.reduce((t, p) => t + p[0], 0) / bn.shadow.length;
        const cy = bn.shadow.reduce((t, p) => t + p[1], 0) / bn.shadow.length;
        ring = bn.shadow.map(([x, y]) => [cx + (x - cx) * 1.3, cy + (y - cy) * 1.3] as P2);
      } else
        ring = [
          [bn.bb.x0 - 8, bn.bb.y0 - 8],
          [bn.bb.x1 + 8, bn.bb.y0 - 8],
          [bn.bb.x1 + 8, bn.bb.y1 + 8],
          [bn.bb.x0 - 8, bn.bb.y1 + 8],
        ];
      busyRing.setAttribute("d", poly(ring));
      busyRing.style.display = "";
      if (lGround.lastElementChild !== busyRing) lGround.appendChild(busyRing);
    } else busyRing.style.display = "none";

    // zones
    const zWant = new Set(fr.zones.map((z) => z.key));
    for (const [k, z] of zoneEls)
      if (!zWant.has(k)) {
        z.path.remove();
        z.text.remove();
        z.knock.remove();
        zoneEls.delete(k);
      }
    for (const z of fr.zones) {
      let e = zoneEls.get(z.key);
      if (!e) {
        e = { path: sv("path", { class: "iso-zone" }, lGround), knock: sv("path", { class: "iso-zone-k" }, lZoneText), text: sv("text", { class: "iso-zone-t" }, lZoneText) };
        lGround.insertBefore(e.path, lGround.firstChild);
        zoneEls.set(z.key, e);
      }
      e.path.setAttribute("d", poly(z.pts));
      const col = z.color ? tones(z.color).right : "#8c8478";
      e.path.setAttribute("stroke", col);
      e.path.setAttribute("fill", z.color ? tones(z.color).top : "none");
      e.path.setAttribute("fill-opacity", z.color ? "0.35" : "0");
      if (z.text) {
        const k = z.text.size / 10;
        const [a, b, c, d, ex, ey] = z.text.matrix;
        e.text.setAttribute("transform", `matrix(${(a * k).toFixed(4)} ${(b * k).toFixed(4)} ${(c * k).toFixed(4)} ${(d * k).toFixed(4)} ${f(ex)} ${f(ey)})`);
        e.text.textContent = z.text.s;
        e.text.setAttribute("fill", col);
        e.text.style.display = "";
        // a soft knockout under the title so lines crossing it never hide letters
        const q = z.text.quad;
        const cx = (q[0][0] + q[2][0]) / 2;
        const cy = (q[0][1] + q[2][1]) / 2;
        const grow = (p: P2): P2 => {
          const dx = p[0] - cx;
          const dy = p[1] - cy;
          const l = Math.hypot(dx, dy) || 1;
          return [p[0] + (dx / l) * 4, p[1] + (dy / l) * 3];
        };
        e.knock.setAttribute("d", poly(q.map(grow)));
        e.knock.style.display = "";
      } else {
        e.text.style.display = "none";
        e.knock.style.display = "none";
      }
    }

    // links
    const lWant = new Set(fr.links.map((l) => l.key));
    for (const [k, e] of linkEls)
      if (!lWant.has(k)) {
        e.path.remove();
        e.head.remove();
        e.tail.remove();
        linkEls.delete(k);
        packets.get(k)?.forEach((p) => p.remove());
        packets.delete(k);
      }
    for (const l of fr.links) {
      let e = linkEls.get(l.key);
      const fresh = !e;
      if (!e) {
        const layer = l.vertical ? lFront : lLinks;
        e = { path: sv("path", { class: "iso-wire", fill: "none" }, layer), head: sv("path", { class: "iso-head" }, layer), tail: sv("path", { class: "iso-head" }, layer), born: now };
        e.path.setAttribute("pathLength", "100");
        linkEls.set(l.key, e);
      }
      const pts = l.pts.slice();
      const col = l.color ? tones(l.color).right : l.dashed ? "#8c8478" : INK;
      // arrowheads: the line stops at the head's base so the tip stays sharp
      const head = (tip: P2, from: P2) => {
        const dx = tip[0] - from[0];
        const dy = tip[1] - from[1];
        const len = Math.hypot(dx, dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const L = Math.min(10, len * 0.6);
        const W = L * 0.52;
        const bx = tip[0] - ux * L;
        const by = tip[1] - uy * L;
        return { d: `M${f(tip[0])} ${f(tip[1])}L${f(bx - uy * W)} ${f(by + ux * W)}L${f(bx + uy * W)} ${f(by - ux * W)}Z`, base: [bx + ux * 1.5, by + uy * 1.5] as P2 };
      };
      const n = pts.length;
      if (n >= 2) {
        const h = head(pts[n - 1], pts[n - 2]);
        e.head.setAttribute("d", h.d);
        pts[n - 1] = h.base;
        if (l.both) {
          const t = head(pts[0], pts[1]);
          e.tail.setAttribute("d", t.d);
          pts[0] = t.base;
          e.tail.style.display = "";
        } else e.tail.style.display = "none";
      }
      e.path.setAttribute("d", poly(pts, false));
      e.path.setAttribute("stroke", col);
      e.path.setAttribute("stroke-width", l.dashed ? "1.8" : "2.1");
      e.head.setAttribute("fill", col);
      e.tail.setAttribute("fill", col);
      const op = l.dim ? "0.25" : "1";
      for (const x of [e.path, e.head, e.tail]) x.setAttribute("opacity", op);
      if (fresh) {
        if (l.dashed || REDUCED) {
          if (l.dashed) e.path.setAttribute("stroke-dasharray", "4.5 4.5");
          fadeIn(e.path, 0, 0.45);
        } else {
          e.path.style.strokeDasharray = "100";
          e.path.style.strokeDashoffset = "100";
          e.path.getBoundingClientRect();
          e.path.style.transition = "stroke-dashoffset .5s ease-out";
          e.path.style.strokeDashoffset = "0";
          const p = e.path;
          setTimeout(() => {
            p.style.strokeDasharray = "";
            p.style.strokeDashoffset = "";
            p.style.transition = "";
          }, 560);
        }
        for (const x of [e.head, e.tail]) fadeIn(x, l.dashed || REDUCED ? 0.1 : 0.35, 0.25);
      } else if (l.dashed) e.path.setAttribute("stroke-dasharray", "4.5 4.5");
    }

    // words on blocks
    const fWant = new Set<string>();
    for (const n of fr.nodes) {
      if (!n.face) continue;
      fWant.add(n.id);
      let e = faceEls.get(n.id);
      if (!e) {
        e = { div: el("div", "iso-face", labels), key: "" };
        faceEls.set(n.id, e);
      }
      const fc = n.face;
      const key = JSON.stringify([fc.lines, fc.sub, fc.icon, fc.fs.toFixed(1), fc.iconPx.toFixed(0), fc.iconOnly]);
      if (key !== e.key) {
        e.key = key;
        e.div.innerHTML =
          (fc.icon ? `<span class="iso-ic">${iconSvg(fc.icon, fc.iconPx, fc.iconOnly ? 2.2 : 2.1)}</span>` : "") +
          fc.lines.map((l) => `<b style="font-size:${fc.fs.toFixed(1)}px">${esc(l)}</b>`).join("") +
          (fc.sub ? `<span class="iso-sub" style="font-size:${fc.subFs.toFixed(1)}px">${esc(fc.sub)}</span>` : "");
      }
      e.div.style.transform = `translate(${f(fc.x)}px, ${f(fc.y)}px) translate(-50%, -50%)`;
      e.div.style.opacity = n.op.toFixed(3);
    }
    for (const [id, e] of faceEls)
      if (!fWant.has(id)) {
        e.div.remove();
        faceEls.delete(id);
      }

    // leader lines for labels that had to sit further out
    let ld = "";
    let dots = "";
    for (const p of fr.pills)
      if (p.leader) {
        const [[ax, ay], [bx, by]] = p.leader;
        ld += `M${f(ax)} ${f(ay)}L${f(bx)} ${f(by)}`;
        dots += `M${f(ax - 2.2)} ${f(ay)}a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0 -4.4 0`;
      }
    lLeaders.setAttribute("d", ld);
    lLeaderDots.setAttribute("d", dots);

    // label pills
    const pWant = new Set<string>();
    for (const p of fr.pills) {
      pWant.add(p.key);
      let e = pillEls.get(p.key);
      if (!e) {
        e = { div: el("div", `iso-pill iso-${p.kind}`, labels), key: "" };
        pillEls.set(p.key, e);
        fadeIn(e.div, 0.05, 0.35);
      }
      const key = JSON.stringify([p.text, p.icon, p.meter, p.state, p.flow]);
      if (key !== e.key) {
        e.key = key;
        e.div.innerHTML = pillHtml(p);
        // a link label is edged in its flow's colour
        if (p.kind === "link" && p.flow) e.div.style.setProperty("--iso-edge", p.flow === "both" ? "#b9ae9e" : (FLOW[p.flow] ?? FLOW.request).fill);
        else e.div.style.removeProperty("--iso-edge");
        if (p.full !== p.text) e.div.title = p.full;
        else e.div.removeAttribute("title");
      }
      e.div.className = `iso-pill iso-${p.kind}${p.state && /^(bad|down|error|failed|attack|danger)$/.test(p.state) ? " iso-bad" : /^(ok|good|healthy|active|selected)$/.test(p.state) && p.kind === "label" ? " iso-good" : ""}${p.dim ? " iso-dim" : ""}`;
      e.div.style.width = `${p.rect.w}px`;
      e.div.style.transform = `translate(${f(p.rect.x)}px, ${f(p.rect.y)}px)`;
    }
    for (const [k, e] of pillEls)
      if (!pWant.has(k)) {
        const d = e.div;
        d.style.opacity = "0";
        setTimeout(() => d.remove(), 300);
        pillEls.delete(k);
      }
  };

  // ---------------------------------------------------------------- packets

  const placePackets = (now: number) => {
    if (!frame) return;
    const v = makeView(yaw);
    for (const l of frame.links) {
      const link = model.links.find((x) => x.key === l.key);
      const e = linkEls.get(l.key);
      if (!link || !link.flow || !e || now - e.born < 450 || l.world.length < 2) {
        packets.get(l.key)?.forEach((p) => p.remove());
        packets.delete(l.key);
        continue;
      }
      const kinds = link.flow === "both" ? ["request", "response"] : [link.flow, link.flow];
      let list = packets.get(l.key);
      if (!list) {
        list = kinds.map((k) => {
          const fl = FLOW[k] ?? FLOW.request;
          const g = sv("g", { class: "iso-pk" }, l.vertical ? lFront : lPackets);
          if (fl.shape === "square") sv("rect", { x: "-4.2", y: "-4.2", width: "8.4", height: "8.4", rx: "1.6", fill: fl.fill, stroke: INK, "stroke-width": "1.4" }, g);
          else if (fl.shape === "cross") {
            sv("circle", { r: "5.4", fill: fl.fill, stroke: INK, "stroke-width": "1.4" }, g);
            sv("path", { d: "M-2.2 -2.2L2.2 2.2M2.2 -2.2L-2.2 2.2", stroke: "#fff", "stroke-width": "1.6", "stroke-linecap": "round" }, g);
          } else if (fl.ring) sv("circle", { r: "4.6", fill: "#f4eee5", stroke: fl.fill, "stroke-width": "2.2" }, g);
          else sv("circle", { r: "5", fill: fl.fill, stroke: INK, "stroke-width": "1.4" }, g);
          return g;
        });
        packets.set(l.key, list);
      }
      // arc length along the floor route
      const W = l.world;
      const segs: number[] = [];
      let total = 0;
      for (let i = 0; i + 1 < W.length; i++) {
        const d = Math.hypot(W[i + 1][0] - W[i][0], W[i + 1][1] - W[i][1], W[i + 1][2] - W[i][2]);
        segs.push(d);
        total += d;
      }
      if (total < 0.05) continue;
      const speed = 1.5; // floor tiles per second
      const period = Math.max(1.2, total / speed);
      list.forEach((g, i) => {
        const back = link.flow === "both" && i === 1;
        let t = REDUCED ? 0.5 : ((now / 1000 / period + i / list!.length) % 1 + 1) % 1;
        if (back) t = 1 - t;
        let d = t * total;
        let p: V3 = W[0];
        for (let k = 0; k < segs.length; k++) {
          if (d <= segs[k] || k === segs.length - 1) {
            const q = segs[k] ? Math.min(1, d / segs[k]) : 0;
            p = [W[k][0] + (W[k + 1][0] - W[k][0]) * q, W[k][1] + (W[k + 1][1] - W[k][1]) * q, W[k][2] + (W[k + 1][2] - W[k][2]) * q];
            break;
          }
          d -= segs[k];
        }
        const xr = p[0] * v.c - p[1] * v.s;
        const yr = p[0] * v.s + p[1] * v.c;
        const sx = (xr - yr) * 0.8660254 * v.S;
        const sy = ((xr + yr) * 0.5 - p[2]) * v.S;
        // fade in and out at the ends so packets never pop
        const edge = Math.min(t, 1 - t);
        g.setAttribute("transform", `translate(${f(sx)} ${f(sy)})`);
        g.setAttribute("opacity", (Math.min(1, edge * 9) * (l.dim ? 0.25 : 1)).toFixed(2));
      });
    }
    for (const [k, list] of packets)
      if (!frame.links.some((l) => l.key === k)) {
        list.forEach((p) => p.remove());
        packets.delete(k);
      }
  };

  // ---------------------------------------------------------------- loop

  let raf = 0;
  const animating = (now: number) => {
    for (const a of anim.values()) if (a.s < 1 || now < a.moveT) return true;
    return Math.abs(yaw - yawGoal) > 0.01;
  };
  /** One pass: advance animations, rebuild the picture if anything changed, move the camera and packets. */
  const step = () => {
    const now = performance.now();
    const dt = Math.min(64, Math.max(0, now - lastT));
    lastT = now;
    let changed = dirty;
    // objects popping in and sliding to new places
    for (const a of anim.values()) {
      if (!started || a.born === Infinity) continue;
      // until it has fully landed: the pop overshoots past 1 on the way, so
      // stopping at the first frame >= 1 would leave it stuck mid-bounce
      // (while paused, only parts already on their way finish landing)
      if (now >= a.born && (pausedAt === null || a.born <= pausedAt) && (a.s !== 1 || a.op !== 1)) {
        const t = (now - a.born) / 520;
        if (t >= 1) {
          a.s = 1;
          a.op = 1;
        } else {
          a.s = Math.max(0.0001, t <= 0 ? 0 : pop(t));
          a.op = clamp01((now - a.born) / 160);
        }
        changed = true;
      }
      if (a.moveT > 0) {
        const t = 1 - clamp01((a.moveT - now) / 600);
        const k = 1 - easeInOut(t);
        a.dx = a.mx * k;
        a.dy = a.my * k;
        if (t >= 1) {
          a.moveT = 0;
          a.dx = a.dy = 0;
        }
        changed = true;
      }
    }
    if (Math.abs(yaw - yawGoal) > 0.01) {
      const k = 1 - Math.exp(-dt / 90);
      yaw += (yawGoal - yaw) * k;
      if (Math.abs(yaw - yawGoal) < 0.05) yaw = yawGoal;
      changed = true;
      drawGrid();
    }
    if (changed) {
      dirty = false;
      frame = buildFrame(model, layout, makeView(yaw), measure, anim, { focus: liveFocus(), showLabels: true });
      draw(frame, now);
      if (!dragging) aimCamera(false);
    }
    // ease the camera
    const kc = 1 - Math.exp(-dt / 150);
    const dz = camGoal.z - camNow.z;
    const dxc = camGoal.x - camNow.x;
    const dyc = camGoal.y - camNow.y;
    if (Math.abs(dz) > 1e-4 || Math.abs(dxc) > 0.05 || Math.abs(dyc) > 0.05) {
      camNow.x += dxc * kc;
      camNow.y += dyc * kc;
      camNow.z += dz * kc;
      applyCam();
    }
    if (started && !document.hidden) placePackets(now);
  };
  let fallback: ReturnType<typeof setTimeout> | 0 = 0;
  const tick = () => {
    if (raf) cancelAnimationFrame(raf);
    if (fallback) clearTimeout(fallback);
    raf = 0;
    fallback = 0;
    if (!alive) return;
    if (host.isConnected) step();
    schedule();
  };
  /** Draw right away (a hidden or throttled window may not run animation frames), then keep animating. */
  const renderNow = () => {
    if (!alive) return;
    step();
    schedule();
  };
  const hasFlow = () => model.links.some((l) => l.flow);
  /**
   * Next pass on the next animation frame. A timer backs it up: some windows
   * (hidden panes, a board that is not on screen yet) pause animation frames,
   * and a turn or a pop-in must still finish. Packets alone never keep a
   * hidden window busy.
   */
  const schedule = () => {
    if (raf || fallback || !alive) return;
    const now = performance.now();
    const camMoving = Math.abs(camGoal.z - camNow.z) > 1e-4 || Math.abs(camGoal.x - camNow.x) > 0.05 || Math.abs(camGoal.y - camNow.y) > 0.05;
    const moving = dirty || animating(now) || camMoving;
    const packetsOnly = !moving && started && hasFlow();
    if (!moving && !packetsOnly) return;
    if (packetsOnly && (document.hidden || !host.isConnected)) return; // resumes on visibilitychange
    raf = requestAnimationFrame(tick);
    fallback = setTimeout(tick, packetsOnly ? 120 : 60);
  };
  const kick = () => {
    if (raf || fallback) return;
    lastT = performance.now();
    schedule();
    if (!raf && alive) {
      raf = requestAnimationFrame(tick);
      fallback = setTimeout(tick, 60);
    }
  };

  // ---------------------------------------------------------------- model changes

  /** Every node gets an entry: hidden until the lesson starts, then popping in one after another. */
  const bornAll = (instant: boolean) => {
    const now = buildNow();
    const fresh: SModel["nodes"] = [];
    for (const n of model.nodes) {
      let a = anim.get(n.id);
      if (!a) {
        a = { s: 0, op: 0, dx: 0, dy: 0, dim: false, born: Infinity, moveT: 0, mx: 0, my: 0 };
        anim.set(n.id, a);
      }
      if (started && a.born === Infinity) fresh.push(n);
    }
    if (!fresh.length) return;
    if (instant) {
      for (const n of fresh) {
        const a = anim.get(n.id)!;
        a.s = 1;
        a.op = 1;
        a.born = -Infinity;
      }
      return;
    }
    // Each part is timed by the step that brought it: that step's words, from
    // the moment they started, so the part appears when it is named. Steps that
    // reach the scene together (the board was still opening) keep their order.
    type Cue = SceneIn & { __say?: unknown; __rate?: unknown; __at?: unknown };
    const stepOf = new Map<string, number>();
    steps.forEach((st, k) => {
      const list = Array.isArray(st.nodes) ? st.nodes : Array.isArray(st.objects) ? st.objects : [];
      for (const raw of list) {
        const id = raw && typeof raw === "object" ? str((raw as { id?: unknown }).id, 40) : "";
        if (id && !stepOf.has(id)) stepOf.set(id, k);
      }
    });
    const groups = new Map<number, SModel["nodes"]>();
    for (const n of fresh) {
      const k = stepOf.get(n.id) ?? steps.length - 1;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(n);
    }
    let prev = now - 1;
    // The talk has moved on to a new step: parts an earlier step promised but
    // hasn't shown yet come first, quickly and in their order.
    const waiting = [...anim.entries()].filter(([id, a]) => a.born > now && a.born !== Infinity && !fresh.some((n) => n.id === id)).sort((x, y) => x[1].born - y[1].born);
    for (const [, a] of waiting) {
      a.born = Math.max(now, prev + 300);
      prev = a.born;
    }
    for (const k of [...groups.keys()].sort((a, b) => a - b)) {
      const cue = steps[k] as Cue;
      const say = typeof cue?.__say === "string" ? cue.__say : "";
      const rate = typeof cue?.__rate === "number" && cue.__rate > 0 ? cue.__rate : 1;
      const at = typeof cue?.__at === "number" && cue.__at <= now && now - cue.__at < 60000 ? cue.__at : now;
      const group = groups.get(k)!;
      // the kinds of thing already on the board ("server") can't tell a new part apart
      const onBoard = model.nodes.filter((m) => !fresh.includes(m)).flatMap((m) => [m.obj, m.word]);
      const times = paceReveal(group.map((n) => ({ id: n.id, label: n.label, word: n.word, obj: n.obj, on: n.on, seq: n.seq })), say, rate, 520, onBoard);
      for (const n of group.slice().sort((a, b) => (times.get(a.id) ?? 0) - (times.get(b.id) ?? 0))) {
        // speech that started a while ago: catch up, but still one part at a time
        const t = Math.max(at + (times.get(n.id) ?? 0), prev + 380);
        anim.get(n.id)!.born = t;
        prev = t;
      }
    }
  };

  const rebuild = (instant: boolean) => {
    const old = layout;
    solved = solve(modelFrom(steps), measure);
    model = solved.model;
    layout = solved.layout;
    const next = cardSize(solved, opts);
    // the card never shrinks during a lesson, so the board does not jump
    size = { ...next, w: Math.max(size.w, next.w), h: Math.max(size.h, next.h) };
    setSize();
    for (const id of [...anim.keys()]) if (!layout.cells.has(id)) anim.delete(id);
    // things that moved slide to their new place
    const now = performance.now();
    for (const [id, c] of layout.cells) {
      const was = old.cells.get(id);
      const a = anim.get(id);
      if (!was || !a || instant) continue;
      const mx = was.x + a.dx - c.x;
      const my = was.y + a.dy - c.y;
      if (Math.abs(mx) > 0.01 || Math.abs(my) > 0.01) {
        a.mx = mx;
        a.my = my;
        a.dx = mx;
        a.dy = my;
        a.moveT = now + 600;
      }
    }
    bornAll(instant);
    drawHud();
    drawGrid();
    dirty = true;
    renderNow();
  };

  // ---------------------------------------------------------------- interaction

  let dragging = false;
  let downX = 0;
  let downY = 0;
  let yaw0 = 0;
  let moved = 0;
  /** Zoomed in: a drag moves the view (from here) instead of turning the scene. */
  let panFrom: { x: number; y: number; sc: number } | null = null;
  const syncZoom = () => {
    host.classList.toggle("zoomed", !!userCam);
    btnFit.style.display = userCam ? "" : "none";
  };
  /** Zoom by `k`, keeping the card point (sx, sy) where it is. */
  const zoomAt = (k: number, sx: number, sy: number) => {
    const base = userCam ?? { x: camGoal.x, y: camGoal.y, z: camGoal.z };
    const z = Math.min(fitZ * 3.5, Math.max(fitZ * 0.85, base.z * k));
    const r = z / base.z;
    const next = { x: sx - (sx - base.x) * r, y: sy - (sy - base.y) * r, z };
    userCam = Math.abs(z - fitZ) / fitZ < 0.03 ? null : clampView(next);
    syncZoom();
    aimCamera(false);
    kick();
  };
  const moveView = (x: number, y: number) => {
    if (!userCam) return;
    userCam = clampView({ ...userCam, x, y });
    camGoal.x = camNow.x = userCam.x;
    camGoal.y = camNow.y = userCam.y;
    camGoal.z = camNow.z = userCam.z;
    applyCam();
  };
  const cardScale = () => {
    const r = host.getBoundingClientRect();
    return r.width / (host.offsetWidth || r.width || 1); // the board itself may be zoomed
  };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      // a pinch on the trackpad, or Command-scroll: zoom the scene at the pointer
      e.preventDefault();
      e.stopPropagation();
      const r = host.getBoundingClientRect();
      const sc = cardScale();
      zoomAt(Math.exp(-e.deltaY * 0.012), (e.clientX - r.left) / sc, (e.clientY - r.top) / sc);
    } else if (userCam) {
      // zoomed in: scrolling moves around the scene (otherwise the board scrolls)
      e.preventDefault();
      e.stopPropagation();
      const sc = cardScale();
      moveView(userCam.x - e.deltaX / sc, userCam.y - e.deltaY / sc);
    }
  };
  const toWorld2 = (e: PointerEvent): P2 => {
    const r = host.getBoundingClientRect();
    const sc = r.width / (host.offsetWidth || r.width || 1); // the board itself may be zoomed
    const x = (e.clientX - r.left) / sc;
    const y = (e.clientY - r.top) / sc;
    return [(x - camNow.x) / camNow.z, (y - camNow.y) / camNow.z];
  };
  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".iso-btn")) return;
    dragging = true;
    moved = 0;
    downX = e.clientX;
    downY = e.clientY;
    yaw0 = yawGoal;
    panFrom = userCam ? { x: userCam.x, y: userCam.y, sc: cardScale() } : null;
    try {
      host.setPointerCapture(e.pointerId);
    } catch {
      /* not capturable (synthetic event) */
    }
    e.stopPropagation();
  };
  const onMove = (e: PointerEvent) => {
    if (!dragging) {
      if (!frame || e.buttons) return;
      const [x, y] = toWorld2(e);
      host.style.cursor = hitTest(frame, x, y) ? "pointer" : "";
      return;
    }
    const dx = e.clientX - downX;
    moved = Math.max(moved, Math.abs(dx) + Math.abs(e.clientY - downY));
    if (moved > 4 && panFrom) {
      host.classList.add("turning");
      moveView(panFrom.x + dx / panFrom.sc, panFrom.y + (e.clientY - downY) / panFrom.sc);
      return;
    }
    if (moved > 4) {
      host.classList.add("turning");
      yawGoal = yaw0 - dx * 0.42;
      yaw = yawGoal;
      drawGrid();
      dirty = true;
      kick();
    }
  };
  const onUp = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    host.classList.remove("turning");
    if (moved > 4 && panFrom) return;
    if (moved > 4) {
      // settle on the nearest corner view
      yawGoal = Math.round(yawGoal / 90) * 90;
      dirty = true;
      kick();
      return;
    }
    if (!frame || !opts.onPick) return;
    const [x, y] = toWorld2(e);
    const hit = hitTest(frame, x, y);
    if (hit) opts.onPick(hit.node.label || hit.node.word || hit.node.obj || "this part", { id: hit.node.id, x: e.clientX, y: e.clientY });
  };
  const onCancel = () => {
    if (!dragging) return;
    dragging = false;
    host.classList.remove("turning");
    yawGoal = Math.round(yawGoal / 90) * 90;
    dirty = true;
    kick();
  };
  host.addEventListener("pointerdown", onDown);
  host.addEventListener("pointermove", onMove);
  host.addEventListener("pointerup", onUp);
  host.addEventListener("pointercancel", onCancel);
  host.addEventListener("wheel", onWheel, { passive: false });
  const turn = (by: number) => {
    // a new corner is a new picture: back to the whole view
    userCam = null;
    syncZoom();
    yawGoal = Math.round((yawGoal + by) / 90) * 90;
    dirty = true;
    renderNow();
  };
  btnL.addEventListener("click", (e) => {
    e.stopPropagation();
    turn(-90);
  });
  btnR.addEventListener("click", (e) => {
    e.stopPropagation();
    turn(90);
  });
  const centre = (): [number, number] => [(host.clientWidth || size.w) / 2, (host.clientHeight || size.h) / 2];
  btnIn.addEventListener("click", (e) => {
    e.stopPropagation();
    zoomAt(1.3, ...centre());
  });
  btnOut.addEventListener("click", (e) => {
    e.stopPropagation();
    zoomAt(1 / 1.3, ...centre());
  });
  btnFit.addEventListener("click", (e) => {
    e.stopPropagation();
    userCam = null;
    syncZoom();
    aimCamera(false);
    kick();
  });
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    aimCamera(true);
    applyCam();
  }) : null;
  ro?.observe(host);
  const onVis = () => kick();
  document.addEventListener("visibilitychange", onVis);

  // first paint: the empty floor and the card, ready for the lesson to start
  bornAll(false);
  drawHud();
  drawGrid();
  frame = buildFrame(model, layout, makeView(yaw), measure, anim);
  aimCamera(true);
  applyCam();
  draw(frame, performance.now());

  return {
    start(instant) {
      if (started) return;
      started = true;
      bornAll(instant);
      dirty = true;
      renderNow();
      if (instant) {
        aimCamera(true);
        applyCam();
      }
    },
    update(next) {
      if (!alive) return;
      const same = next.length === steps.length && next.every((s, i) => s === steps[i]);
      if (same) return;
      steps = next.slice();
      // the lesson moved on: show the whole picture again so nothing new is missed
      userCam = null;
      syncZoom();
      rebuild(false);
    },
    focus(on) {
      const ids = (Array.isArray(on) ? on : on ? [on] : []).filter((id) => typeof id === "string" && id && id !== "all");
      focusSet = ids.length ? new Set(ids) : null;
      dirty = true;
      renderNow();
    },
    busy(id) {
      busyId = id;
      dirty = true;
      renderNow();
    },
    pause(on) {
      const now = performance.now();
      if (on) {
        if (pausedAt === null) pausedAt = now;
        return;
      }
      if (pausedAt === null) return;
      // carry on: everything that was still to come moves later by the pause
      const from = pausedAt;
      const d = now - from;
      pausedAt = null;
      for (const a of anim.values()) if (Number.isFinite(a.born) && a.born > from) a.born += d;
      rest = null;
      dirty = true;
      renderNow();
    },
    turn,
    size: () => size,
    frame: () => frame,
    dispose() {
      alive = false;
      if (raf) cancelAnimationFrame(raf);
      if (fallback) clearTimeout(fallback);
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      host.removeEventListener("pointerdown", onDown);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerup", onUp);
      host.removeEventListener("pointercancel", onCancel);
      host.removeEventListener("wheel", onWheel);
      host.replaceChildren();
      host.classList.remove("iso");
    },
  };
}

export { PILL_FS };
