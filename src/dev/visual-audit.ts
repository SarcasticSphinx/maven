// Dev-only: looks at the board as drawn in a real browser and lists what a
// learner would see as broken. Used by scripts/visual-check.mjs (one command:
// `pnpm check:visual`), which plays every sample lesson and calls
// window.__visualAudit() once the drawing has settled.
//
// * clipped: a word cut off by a box that hides overflow (a widget's own
//   picture, a card, a one-line label whose line box is too short for its
//   letters) or by the board's edge.
// * overlap: two pieces of text drawn on top of each other, or two parts of
//   the board (widgets, boxes, panels) covering each other.
// * empty: a board with nothing on it, or a part that drew nothing (no size,
//   or no visible marks; the pixel test is done by the runner).

export type Issue = { kind: "clipped" | "overlap" | "empty" | "note"; what: string; detail?: string };

type Box = { x0: number; y0: number; x1: number; y1: number };
type TextBox = Box & { el: Element; text: string; key: Element };

const TOL = 1.5; // px a glyph box may poke out (anti-aliasing, rounding)

const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const inter = (a: Box, b: Box): Box => ({ x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) });
const fromRect = (r: DOMRect): Box => ({ x0: r.left, y0: r.top, x1: r.right, y1: r.bottom });
const short = (s: string) => (s.length > 40 ? `${s.slice(0, 38)}…` : s);

/** Parts that are not the drawing: the zoom keys, the board number, the pen. */
const SKIP = ".canvas-tools, .board-no, .pen-tip, .katex-mathml, .m3d-hint, .keep-pill, script, style";

/** The element a piece of text belongs to, for "is this the same label". */
function keyOf(el: Element): Element {
  return el.closest(".katex") ?? el.closest("text") ?? el;
}

function visible(el: Element): boolean {
  let op = 1;
  for (let e: Element | null = el; e; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden") return false;
    op *= Number(cs.opacity || 1);
    if (op < 0.15) return false;
  }
  return true;
}

/** Every visible run of text on the board, as screen boxes. */
function texts(root: Element): TextBox[] {
  const out: TextBox[] = [];
  const seenSvgText = new Set<Element>();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = (n.textContent ?? "").trim();
    const el = n.parentElement ?? (n.parentNode as Element | null);
    if (!t || !el || el.closest(SKIP) || !visible(el)) continue;
    const svgText = el.closest("text");
    if (svgText) {
      // SVG text: measure the whole <text> once
      if (seenSvgText.has(svgText)) continue;
      seenSvgText.add(svgText);
      const r = svgText.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      out.push({ ...fromRect(r), el: svgText, text: (svgText.textContent ?? "").trim(), key: keyOf(svgText) });
      continue;
    }
    const range = document.createRange();
    range.selectNodeContents(n);
    for (const r of Array.from(range.getClientRects())) {
      if (r.width < 1 || r.height < 1) continue;
      out.push({ ...fromRect(r), el, text: t, key: keyOf(el) });
    }
  }
  return out;
}

/** The boxes that cut off what is inside them, from `el` up to the card. */
function clippers(el: Element, stop: Element): Element[] {
  const out: Element[] = [];
  for (let e = el.parentElement; e && e !== stop.parentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    const clips = cs.overflowX !== "visible" || cs.overflowY !== "visible" || (cs.clipPath && cs.clipPath !== "none");
    // a layer that is 1×1 with overflow visible is a drawing surface, not a box
    if (clips) out.push(e);
  }
  return out;
}

function describe(el: Element): string {
  const node = el.closest(".node");
  const cls = node ? Array.from(node.classList).filter((c) => c !== "node").join(".") : "";
  return cls ? `in .${cls}` : `in <${el.tagName.toLowerCase()}>`;
}

/** Audit what is on screen now. */
export function audit(atMax = { w: false, h: false }): { issues: Issue[]; nodes: { sel: string; box: Box }[]; stats: Record<string, number> } {
  const issues: Issue[] = [];
  const card = document.querySelector(".card");
  const board = document.querySelector(".card > .board, .board");
  if (!card || !board) return { issues: [{ kind: "empty", what: "no board on screen" }], nodes: [], stats: {} };
  const view = board.querySelector(".canvas") ?? board;
  const viewBox = fromRect(view.getBoundingClientRect());

  // The board grows up to the screen; past that it zooms out a little, then
  // pans to the newest part, so older parts past that edge are scrolled away
  // on purpose (the learner scrolls back). Only those are let off.
  const scrolledAway = (b: Box) =>
    (atMax.h && (b.y0 < viewBox.y0 - TOL || b.y1 > viewBox.y1 + TOL)) || (atMax.w && (b.x0 < viewBox.x0 - TOL || b.x1 > viewBox.x1 + TOL));

  // ---- empty
  const nodes = Array.from(board.querySelectorAll(".world .node")).filter((n) => visible(n));
  const offBoard = nodes.filter((n) => area(inter(fromRect(n.getBoundingClientRect()), viewBox)) === 0);
  if (offBoard.length && (atMax.w || atMax.h))
    issues.push({ kind: "note", what: `the drawing is bigger than the screen: ${offBoard.length} older part${offBoard.length > 1 ? "s" : ""} scrolled out of view` });
  if (!nodes.length) issues.push({ kind: "empty", what: "the board is blank (no parts drawn)" });
  for (const n of nodes) {
    const r = n.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) issues.push({ kind: "empty", what: `a part has no size ${describe(n.firstElementChild ?? n)}`, detail: `${Math.round(r.width)}×${Math.round(r.height)}` });
  }

  // a 3D model or scene that fell back to its "couldn't draw" message
  for (const f of Array.from(board.querySelectorAll(".m3d-failed"))) issues.push({ kind: "empty", what: `a 3D model failed to draw ("${(f.textContent ?? "").trim()}")` });
  for (const h of Array.from(board.querySelectorAll(".iso-host"))) if (/couldn't be drawn/.test(h.textContent ?? "")) issues.push({ kind: "empty", what: "a scene failed to draw" });

  // ---- clipped text
  const all = texts(board);
  const reported = new Set<Element>();
  for (const t of all) {
    if (reported.has(t.key)) continue;
    for (const c of clippers(t.el, card)) {
      const cb = fromRect(c.getBoundingClientRect());
      const cut = Math.max(cb.x0 - t.x0, cb.y0 - t.y0, t.x1 - cb.x1, t.y1 - cb.y1);
      if (cut > TOL) {
        // text fully outside a scrolled-away area is not "cut", it is elsewhere (pan): only the board edge cares
        const isBoard = c === view || c === board || c === card;
        const vis = area(inter(t, cb));
        if (!isBoard && vis === 0) continue;
        if (isBoard && scrolledAway(t)) continue;
        const side = t.x1 - cb.x1 > TOL ? "right" : t.x0 < cb.x0 - TOL ? "left" : t.y1 - cb.y1 > TOL ? "bottom" : "top";
        issues.push({
          kind: "clipped",
          what: `"${short(t.text)}" is cut off at the ${side} ${isBoard ? "edge of the board" : `of its box ${describe(t.el)}`}`,
          detail: `${cut.toFixed(1)}px past <${c.tagName.toLowerCase()} class="${c.getAttribute("class") ?? ""}">`,
        });
        reported.add(t.key);
        break;
      }
    }
  }
  // a label wider or taller than the pill drawn behind it (its width was guessed before the font loaded)
  for (const t of all) {
    if (reported.has(t.key) || t.el.tagName.toLowerCase() !== "text") continue;
    const pill = Array.from(t.el.parentElement?.children ?? []).find((c) => c.tagName.toLowerCase() === "rect" && visible(c));
    if (!pill) continue;
    const pb = fromRect(pill.getBoundingClientRect());
    if (area(inter(t, pb)) === 0) continue; // a rect beside the text, not behind it
    const cut = Math.max(pb.x0 - t.x0, pb.y0 - t.y0, t.x1 - pb.x1, t.y1 - pb.y1);
    if (cut > TOL) {
      issues.push({ kind: "clipped", what: `"${short(t.text)}" spills out of its label pill ${describe(t.el)}`, detail: `${cut.toFixed(1)}px` });
      reported.add(t.key);
    }
  }

  // text that is entirely outside the visible board (not cut by a box: just off screen)
  for (const t of all) {
    if (reported.has(t.key) || scrolledAway(t)) continue;
    const cut = Math.max(viewBox.x0 - t.x0, viewBox.y0 - t.y0, t.x1 - viewBox.x1, t.y1 - viewBox.y1);
    if (cut > TOL) {
      issues.push({ kind: "clipped", what: `"${short(t.text)}" runs past the edge of the board ${describe(t.el)}`, detail: `${cut.toFixed(1)}px` });
      reported.add(t.key);
    }
  }

  // ---- overlapping text
  const seenPair = new Set<string>();
  const ids = new Map<Element, number>();
  const idOf = (e: Element) => ids.get(e) ?? (ids.set(e, ids.size), ids.size - 1);
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i];
      const b = all[j];
      if (a.key === b.key || a.key.contains(b.key) || b.key.contains(a.key)) continue;
      const o = area(inter(a, b));
      if (o <= 0) continue;
      const small = Math.min(area(a), area(b));
      // touching line boxes overlap by a pixel or two; real collisions cover letters
      const oh = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const ow = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (oh < 3 || ow < 3 || o < Math.max(12, small * 0.08)) continue;
      const pair = [idOf(a.key), idOf(b.key)].sort().join("-");
      if (seenPair.has(pair)) continue;
      seenPair.add(pair);
      issues.push({ kind: "overlap", what: `"${short(a.text)}" and "${short(b.text)}" are drawn on top of each other`, detail: `${Math.round(ow)}×${Math.round(oh)}px ${describe(a.el)}` });
    }
  }

  // ---- overlapping parts (widgets, boxes, panels side by side must not cover each other)
  const top = nodes.filter((n) => !nodes.some((m) => m !== n && m.contains(n)) && !n.closest(".frame-body"));
  const nb = top.map((n) => ({ n, b: fromRect(n.getBoundingClientRect()) }));
  for (let i = 0; i < nb.length; i++) {
    for (let j = i + 1; j < nb.length; j++) {
      const r = inter(nb[i].b, nb[j].b);
      const ow = r.x1 - r.x0;
      const oh = r.y1 - r.y0;
      if (ow > 4 && oh > 4) {
        const label = (e: Element) => short((e.textContent ?? "").trim().split("\n")[0] || describe(e));
        issues.push({ kind: "overlap", what: `two parts cover each other: "${label(nb[i].n)}" and "${label(nb[j].n)}"`, detail: `${Math.round(ow)}×${Math.round(oh)}px` });
      }
    }
  }

  return {
    issues,
    nodes: nodes.filter((n) => !offBoard.includes(n)).map((n, i) => {
      n.setAttribute("data-vc", String(i));
      return { sel: `[data-vc="${i}"]`, box: fromRect(n.getBoundingClientRect()) };
    }),
    stats: { texts: all.length, nodes: nodes.length },
  };
}

/** How much the drawing still changes: a cheap fingerprint of where every part and word is. */
export function fingerprint(): string {
  const board = document.querySelector(".board");
  if (!board) return "none";
  let s = 0;
  let n = 0;
  // where the parts and words are (moving flow dots and shaking parts are left out: they never stop)
  for (const el of Array.from(board.querySelectorAll(".node, text, .w-line, .st-card, .pill"))) {
    const r = el.getBoundingClientRect();
    s += Math.round(r.x) * 3 + Math.round(r.y) * 7 + Math.round(r.width) * 11 + Math.round(r.height) * 13;
    n++;
  }
  // how far the pen has got along its strokes
  for (const el of Array.from(board.querySelectorAll<SVGElement>("path[style*='stroke-dashoffset']"))) s += Math.round(parseFloat(el.style.strokeDashoffset) || 0);
  return `${n}:${s}:${board.querySelectorAll("text").length}`;
}
