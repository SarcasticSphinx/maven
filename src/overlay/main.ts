// The screen layer: one transparent, always-on-top window per display.
//
// 1) Marks: Maven points at things on your real screen while it teaches.
//    Shapes arrive in global screen points and are drawn live with the same pen
//    as the board: a phrase is underlined, circled or boxed, an underline
//    is traced, an arrow is drawn shaft first, a note is hand-written.
// 2) Lasso (Ctrl+Option): the screen becomes a canvas. A glowing dot follows
//    the pointer and leaves a short fading trail while you circle something.
//    No selection outline. Let go and Maven captures what you circled.

import { getCurrentWindow } from "@tauri-apps/api/window";
import rough from "roughjs";
import { api, on } from "../lib/api";
import { Pen, drawGroup, finishAll, labelWidth, makeTip, stroke, writeLabel } from "../board/pen";

type Rect = { x: number; y: number; w: number; h: number };
type Shape = { type: string; rects: Rect[]; to?: Rect[]; label?: string; color?: string };

const ACCENT = "#d97757";
const SVGNS = "http://www.w3.org/2000/svg";

document.documentElement.style.background = "transparent";
document.body.style.cssText = "margin:0;background:transparent;overflow:hidden;font-family:-apple-system,system-ui,sans-serif";
const style = document.createElement("style");
style.textContent = `
  .layer { position: fixed; inset: 0; pointer-events: none }
  /* The canvas holds dpr x more pixels than the screen: pin its displayed size, or it shows at 2x and the trail drifts away from the cursor. */
  canvas.layer { width: 100vw; height: 100vh }
  #dim { background: rgba(20, 20, 19, 0); transition: background .35s ease }
  body.lasso { cursor: none }
  body.lasso #dim { background: rgba(20, 20, 19, 0.16) }
  /* Your pointer while circling: a rounded Figma-style arrow in your colour (Settings), tip exactly on the hotspot.
     The Mac's own arrow is hidden meanwhile, so this is the only pointer you see. */
  #dot { position: fixed; left: 0; top: 0; width: 22px; height: 24px; margin: -2.5px 0 0 -3px; pointer-events: none;
    transform-origin: 3px 2.5px; opacity: 0; transform: scale(.5); transition: opacity .15s, transform .22s cubic-bezier(.2,.9,.3,1.4);
    filter: drop-shadow(0 1.5px 2.5px rgba(0,0,0,.3)) }
  #dot svg { display: block; overflow: visible }
  #dot .edge { fill: #fff; stroke: #fff; stroke-width: 5; stroke-linejoin: round }
  #dot .ink { fill: var(--cur, #F24822); stroke: var(--cur, #F24822); stroke-width: 2.4; stroke-linejoin: round }
  body.lasso #dot { opacity: 1; transform: scale(1) }
  body.lasso.drawing #dot { transform: scale(.9) }
  /* Maven's own cursor rides on its pen while it marks your screen; it lingers between strokes. */
  .pen-tip.cursor { transition: opacity .35s ease .7s }
  .pen-tip.cursor[style*="opacity: 1"] { transition: opacity .12s ease 0s }
  #hint { position: fixed; left: 50%; top: 64px; translate: -50% -12px; padding: 9px 16px; border-radius: 999px;
    background: rgba(31, 30, 29, .92); color: #faf9f5; font: 500 13px -apple-system, system-ui, sans-serif; letter-spacing: -.01em;
    box-shadow: 0 10px 30px rgba(0,0,0,.25); opacity: 0; transition: opacity .25s, translate .35s cubic-bezier(.2,.9,.3,1.2); pointer-events: none; white-space: nowrap }
  #hint kbd { font: inherit; padding: 1px 6px; margin: 0 2px; border-radius: 5px; background: rgba(255,255,255,.14) }
  body.lasso #hint { opacity: 1; translate: -50% 0 }
  body.lasso.drawing #hint { opacity: 0 }
  #glow { position: fixed; border-radius: 18px; pointer-events: none; opacity: 0;
    box-shadow: 0 0 0 2px rgb(var(--cur-rgb) / .85), 0 0 26px 6px rgb(var(--cur-rgb) / .45), inset 0 0 30px rgb(var(--cur-rgb) / .18);
    transition: opacity .3s ease }
  #glow.on { opacity: 1; animation: breathe 1.3s ease-in-out infinite }
  @keyframes breathe { 50% { box-shadow: 0 0 0 2px rgb(var(--cur-rgb) / .5), 0 0 40px 10px rgb(var(--cur-rgb) / .3), inset 0 0 40px rgb(var(--cur-rgb) / .12) } }
`;
document.head.appendChild(style);

const dim = Object.assign(document.createElement("div"), { id: "dim", className: "layer" });
// Wires between Maven's boards live in their own layer: clearing screen marks never touches them.
const wiresSvg = document.createElementNS(SVGNS, "svg");
wiresSvg.setAttribute("class", "layer");
wiresSvg.setAttribute("width", "100%");
wiresSvg.setAttribute("height", "100%");
const svg = document.createElementNS(SVGNS, "svg");
svg.setAttribute("class", "layer");
svg.setAttribute("width", "100%");
svg.setAttribute("height", "100%");
const trail = Object.assign(document.createElement("canvas"), { className: "layer" });
const dot = Object.assign(document.createElement("div"), { id: "dot" });
dot.innerHTML = `<svg width="22" height="24" viewBox="0 0 22 24"><path class="edge" d="M3 2.5 L16.5 14 L8.2 14.2 L3 19.5 Z"/><path class="ink" d="M3 2.5 L16.5 14 L8.2 14.2 L3 19.5 Z"/></svg>`;
const hint = Object.assign(document.createElement("div"), { id: "hint" });
hint.innerHTML = "Ask out loud, or circle something <span style='opacity:.5'>&nbsp;·&nbsp;</span> <kbd>esc</kbd> to cancel";
const glow = Object.assign(document.createElement("div"), { id: "glow" });
document.body.append(dim, wiresSvg, svg, trail, glow, dot, hint);

const pen = new Pen();
pen.tip = makeTip(svg, { label: "Maven", color: ACCENT });

// ---------------------------------------------------------------- your cursor colour

let curRgb = "242 72 34";
function setCursorColor(c?: string) {
  const hex = /^#?([0-9a-f]{6})$/i.exec((c || "#F24822").trim())?.[1] ?? "F24822";
  const n = parseInt(hex, 16);
  curRgb = `${n >> 16} ${(n >> 8) & 255} ${n & 255}`;
  document.body.style.setProperty("--cur", `#${hex}`);
  document.body.style.setProperty("--cur-rgb", curRgb);
}
setCursorColor();
const loadCursorColor = () => void api.getSettings().then((s) => setCursorColor(s.cursor_color)).catch(() => {});
loadCursorColor();
void on<{ cursor_color?: string }>("settings:changed", (s) => setCursorColor(s.cursor_color));

let origin = { x: 0, y: 0 };
async function refreshOrigin() {
  const w = getCurrentWindow();
  const [pos, scale] = await Promise.all([w.outerPosition(), w.scaleFactor()]);
  origin = { x: pos.x / scale, y: pos.y / scale };
}
void refreshOrigin();

// ---------------------------------------------------------------- marks

const local = (r: Rect): Rect => ({ x: r.x - origin.x, y: r.y - origin.y, w: r.w, h: r.h });
const union = (rs: Rect[]): Rect => {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
};

function draw(shapes: Shape[]) {
  const rc = rough.svg(svg);
  for (const raw of shapes) {
    const s = raw.type === "highlight" ? { ...raw, type: "underline" } : raw; // no highlighter, ever
    const rects = (s.rects ?? []).map(local);
    if (!rects.length) continue;
    const u = union(rects);
    const o = { roughness: 1.1, bowing: 1, strokeWidth: 2.6, stroke: ACCENT };
    const g = document.createElementNS(SVGNS, "g");
    svg.insertBefore(g, pen.tip);
    if (s.type === "underline") {
      for (const r of rects) g.appendChild(rc.line(r.x, r.y + r.h + 3, r.x + r.w, r.y + r.h + 5, o));
      drawGroup(pen, g, ACCENT);
    } else if (s.type === "box") {
      g.appendChild(rc.ellipse(u.x + u.w / 2, u.y + u.h / 2, u.w + 36, u.h + 24, o));
      drawGroup(pen, g, ACCENT);
    } else if (s.type === "note") {
      // Written just above the end of the phrase, with a little hook down to it.
      const lw = labelWidth(s.label ?? "", 18);
      const cx = Math.min(innerWidth - lw / 2 - 12, Math.max(lw / 2 + 12, u.x + u.w - lw / 2 + 10));
      const cy = Math.max(16, u.y - 22);
      g.appendChild(rc.curve([[cx - lw / 2 + 6, cy + 10], [cx - lw / 2 - 4, cy + 18], [u.x + u.w - 6, u.y + 2]], { ...o, strokeWidth: 1.8 }));
      drawGroup(pen, g, ACCENT);
      writeLabel(pen, g, s.label ?? "", cx, cy, 18, "#1f1e1d");
    } else if (s.type === "arrow") {
      const to = (s.to ?? []).map(local);
      if (!to.length) {
        g.appendChild(rc.ellipse(u.x + u.w / 2, u.y + u.h / 2, u.w + 36, u.h + 24, o));
        drawGroup(pen, g, ACCENT);
        continue;
      }
      const v = union(to);
      const x1 = u.x + u.w / 2;
      const y1 = v.y > u.y ? u.y + u.h + 6 : u.y - 6;
      const x2 = v.x + v.w / 2;
      const y2 = v.y > u.y ? v.y - 6 : v.y + v.h + 6;
      const mx = (x1 + x2) / 2 + (y2 - y1) * 0.2;
      const my = (y1 + y2) / 2 - (x2 - x1) * 0.2;
      g.appendChild(rc.curve([[x1, y1], [mx, my], [x2, y2]], o));
      const ang = Math.atan2(y2 - my, x2 - mx);
      for (const d of [-0.45, 0.45]) g.appendChild(rc.line(x2, y2, x2 - 15 * Math.cos(ang + d), y2 - 15 * Math.sin(ang + d), o));
      drawGroup(pen, g, ACCENT);
      if (s.label) writeLabel(pen, g, s.label, mx, my - 14, 18, "#1f1e1d");
    }
    pen.pause(120);
  }
}

void on<{ shapes: Shape[] }>("overlay:draw", async (p) => {
  await refreshOrigin();
  draw(p.shapes);
});
// ---------------------------------------------------------------- wires between boards

type Wire = { key: string; a: Rect; b: Rect; text?: string; color?: string };
const WIRE_COLORS: Record<string, string> = { blue: "#1971c2", green: "#2f9e44", red: "#e03131", orange: "#e8590c", violet: "#6741d9", cyan: "#0c8599", gray: "#495057", yellow: "#f08c00" };
const wirePen = new Pen();
const wiresDrawn = new Set<string>();

function wireGeometry(a: Rect, b: Rect) {
  const out = 7; // plug sits just outside each window's edge
  const yOf = (r: Rect) => r.y + Math.min(r.h / 2, 120);
  const xOf = (r: Rect) => r.x + r.w / 2;
  let p0: [number, number];
  let p1: [number, number];
  let across = true;
  if (b.x >= a.x + a.w - 4) [p0, p1] = [[a.x + a.w + out, yOf(a)], [b.x - out, yOf(b)]];
  else if (a.x >= b.x + b.w - 4) [p0, p1] = [[a.x - out, yOf(a)], [b.x + b.w + out, yOf(b)]];
  else {
    across = false;
    [p0, p1] = b.y >= a.y + a.h - 4 ? [[xOf(a), a.y + a.h + out], [xOf(b), b.y - out]] : [[xOf(a), a.y - out], [xOf(b), b.y + b.h + out]];
  }
  const mid: [number, number] = across ? [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2 + 26] : [(p0[0] + p1[0]) / 2 + 26, (p0[1] + p1[1]) / 2];
  return { p0, p1, mid, across };
}

function drawWires(list: Wire[], animate: boolean) {
  wiresSvg.replaceChildren();
  const rc = rough.svg(wiresSvg);
  for (const w of list) {
    const live = animate && !wiresDrawn.has(w.key);
    wiresDrawn.add(w.key);
    const col = WIRE_COLORS[w.color ?? ""] ?? WIRE_COLORS.violet;
    const { p0, p1, mid, across } = wireGeometry(local(w.a), local(w.b));
    const g = document.createElementNS(SVGNS, "g");
    wiresSvg.appendChild(g);
    const o = { seed: 7, stroke: col, strokeWidth: 3, roughness: 0.6, bowing: 0.6 };
    g.appendChild(rc.curve([p0, mid, p1], o));
    for (const pt of [p0, p1]) g.appendChild(rc.circle(pt[0], pt[1], 12, { ...o, strokeWidth: 2.2, fill: col, fillStyle: "solid" }));
    // A chevron at the middle shows the direction.
    const ang = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
    for (const d of [-0.6, 0.6]) g.appendChild(rc.line(mid[0], mid[1], mid[0] - 11 * Math.cos(ang + d), mid[1] - 11 * Math.sin(ang + d), { ...o, strokeWidth: 2.6 }));
    if (live) drawGroup(wirePen, g, col);
    if (w.text) {
      const lw = labelWidth(w.text, 16);
      const lx = across ? mid[0] : mid[0] + lw / 2 + 14;
      const ly = across ? mid[1] - 20 : mid[1];
      const lg = writeLabel(live ? wirePen : new Pen(), g, w.text, lx, ly, 16, col);
      if (!live) finishAll(lg); // redrawn while a board moves: no re-animation
    }
  }
}

void on<{ wires: Wire[]; animate: boolean }>("overlay:wires", async (p) => {
  await refreshOrigin();
  if (!p.wires.length) wiresDrawn.clear();
  drawWires(p.wires, p.animate);
});

void on("overlay:clear", () => {
  for (const g of [...svg.children]) if (g !== pen.tip) g.remove();
  pen.reset();
});

// ---------------------------------------------------------------- lasso

type Pt = { x: number; y: number; t: number };
let active = false;
let drawing = false;
let points: Pt[] = [];
let raf = 0;
const ctx = trail.getContext("2d")!;

function sizeCanvas() {
  const dpr = window.devicePixelRatio || 1;
  trail.width = innerWidth * dpr;
  trail.height = innerHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener("resize", sizeCanvas);
sizeCanvas();

/** A short comet tail behind the dot: bright at the head, gone after ~0.45 s. */
function paint() {
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  const now = performance.now();
  const LIFE = 380;
  const live = points.filter((p) => now - p.t < LIFE);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (let i = 1; i < live.length; i++) {
    const a = live[i - 1];
    const b = live[i];
    const k = 1 - (now - b.t) / LIFE;
    ctx.strokeStyle = `rgb(${curRgb} / ${(0.8 * k).toFixed(3)})`;
    ctx.shadowColor = `rgb(${curRgb} / 0.7)`;
    ctx.shadowBlur = 6 * k;
    ctx.lineWidth = 0.8 + 2.4 * k;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  if (active || live.length) raf = requestAnimationFrame(paint);
}

function moveDot(x: number, y: number) {
  dot.style.transform = "";
  dot.style.left = `${x}px`;
  dot.style.top = `${y}px`;
}

let logged = 0;
const log = (line: string) => void api.lassoLog(line).catch(() => {});

// Pointer input comes from macOS itself (the helper reports the real cursor in
// global points), so the dot and the circle sit exactly under the cursor. The
// page's own pointer events are only a fallback if that stream is missing.
let fromMac = false;

function onMove(x: number, y: number) {
  moveDot(x, y);
  if (drawing) points.push({ x, y, t: performance.now() });
}
function onDown(x: number, y: number) {
  drawing = true;
  document.body.classList.add("drawing");
  points = [{ x, y, t: performance.now() }];
  moveDot(x, y);
}
function onUp(x: number, y: number) {
  if (!drawing) return;
  points.push({ x, y, t: performance.now() });
  finish();
}

function start() {
  loadCursorColor();
  logged = 0;
  fromMac = false;
  active = true;
  drawing = false;
  points = [];
  glow.classList.remove("on");
  document.body.classList.add("lasso");
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(paint);
  void refreshOrigin().then(() =>
    log(`start inner=${innerWidth}x${innerHeight} origin=(${origin.x},${origin.y}) win.screen=(${window.screenX},${window.screenY}) screen=${screen.width}x${screen.height} dpr=${devicePixelRatio}`),
  );
}

function stop() {
  active = false;
  drawing = false;
  document.body.classList.remove("lasso", "drawing");
}

void on<{ kind: string; x: number; y: number }>("lasso:ptr", (p) => {
  if (!active) return;
  fromMac = true;
  const x = p.x - origin.x;
  const y = p.y - origin.y;
  if (logged < 8 || (p.kind !== "move" && p.kind !== "drag")) {
    logged++;
    log(`mac ${p.kind} global=(${p.x.toFixed(0)},${p.y.toFixed(0)}) client=(${x.toFixed(0)},${y.toFixed(0)})`);
  }
  if (p.kind === "down") onDown(x, y);
  else if (p.kind === "up") onUp(x, y);
  else if (p.kind === "cancel") cancel();
  else onMove(x, y);
});

const domWhere = (e: PointerEvent) =>
  `client=(${e.clientX.toFixed(0)},${e.clientY.toFixed(0)}) screen=(${e.screenX},${e.screenY}) origin+client=(${(origin.x + e.clientX).toFixed(0)},${(origin.y + e.clientY).toFixed(0)})`;
addEventListener("pointermove", (e) => {
  if (!active) return;
  if (logged < 12) {
    logged++;
    log(`dom move ${domWhere(e)}`);
  }
  if (!fromMac) onMove(e.clientX, e.clientY);
});
addEventListener("pointerdown", (e) => {
  if (!active) return;
  log(`dom down ${domWhere(e)}`);
  if (e.button === 2) return cancel();
  if (!fromMac) onDown(e.clientX, e.clientY);
});
addEventListener("pointerup", (e) => {
  if (!active) return;
  log(`dom up ${domWhere(e)}`);
  if (!fromMac) onUp(e.clientX, e.clientY);
});
addEventListener("contextmenu", (e) => e.preventDefault());
addEventListener("keydown", (e) => {
  if (active && e.key === "Escape") cancel();
});

function finish() {
  const all = points;
  let travel = 0;
  for (let i = 1; i < all.length; i++) travel += Math.hypot(all[i].x - all[i - 1].x, all[i].y - all[i - 1].y);
  if (travel < 14) {
    // A click, not a circle: never guess what you meant. Keep the layer up so
    // you can still circle (or just talk); Esc, right-click or Control + Option
    // again cancels.
    drawing = false;
    document.body.classList.remove("drawing");
    points = [];
    log("tap ignored");
    return;
  }
  let r: Rect;
  {
    const xs = all.map((p) => p.x);
    const ys = all.map((p) => p.y);
    const pad = 12;
    r = { x: Math.min(...xs) - pad, y: Math.min(...ys) - pad, w: Math.max(...xs) - Math.min(...xs) + pad * 2, h: Math.max(...ys) - Math.min(...ys) + pad * 2 };
  }
  r = { x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(innerWidth, r.x + r.w) - Math.max(0, r.x), h: Math.min(innerHeight, r.y + r.h) - Math.max(0, r.y) };
  stop();
  // A soft breathing glow around what was circled while Maven reads it.
  Object.assign(glow.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  glow.classList.add("on");
  setTimeout(() => glow.classList.remove("on"), 2600);
  const poly: [number, number][] = all.filter((_, i) => i % 2 === 0).map((p) => [p.x + origin.x, p.y + origin.y]);
  void api.lassoDone({ x: r.x + origin.x, y: r.y + origin.y, w: r.w, h: r.h }, poly).catch(() => {});
}

function cancel() {
  stop();
  points = [];
  void api.lassoCancel().catch(() => {});
}

void on("lasso:start", start);
void on("lasso:cancel", () => {
  stop();
  points = [];
});
