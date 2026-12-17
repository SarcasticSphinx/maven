// Preview of Maven's screen marks on a textbook-like page (marks-preview.html,
// `pnpm dev` then /marks-preview.html; ?dark=1 for a dark page). The page's
// words are measured the way the helper's screen read reports them (one box a
// line, words inside), every kind of mark is drawn on them through the real
// screen layer, and window.__scroll(dy) scrolls the page the way the tracker
// reports it, so the marks can be seen riding along.

import "./mock";
import "../overlay/main";
import { finishAll } from "../board/pen";
import type { Mark, Rect } from "../overlay/marks";

type Line = { id: number; text: string; r: Rect; words: { text: string; r: Rect }[] };
const emit = (event: string, payload: unknown) => (window as unknown as { __mavenEmitEvent: (e: string, p: unknown) => void }).__mavenEmitEvent(event, payload);
const dark = new URLSearchParams(location.search).has("dark");
if (dark) document.body.classList.add("dark");

const union = (rs: Rect[]): Rect => {
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y };
};

/** The page's text as numbered lines with word boxes (page space = where they are unscrolled). */
function readPage(): Line[] {
  const lines: Line[] = [];
  let id = 1;
  for (const b of document.querySelectorAll<HTMLElement>("#page .sheet h1, #page .sheet h2, #page .sheet p, #page .sheet .eq")) {
    let cur: Line | null = null;
    const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
      const re = /\S+/g;
      for (let mm = re.exec(t.data); mm; mm = re.exec(t.data)) {
        const range = document.createRange();
        range.setStart(t, mm.index);
        range.setEnd(t, mm.index + mm[0].length);
        const c = range.getClientRects()[0];
        if (!c) continue;
        // A screen read's box hugs the letters more tightly than the line box.
        const r = { x: c.left, y: c.top + c.height * 0.12, w: c.width, h: c.height * 0.78 };
        if (!cur || Math.abs(r.y - cur.r.y) > r.h * 0.5) {
          cur = { id: id++, text: "", r: { ...r }, words: [] };
          lines.push(cur);
        }
        cur.words.push({ text: mm[0], r });
        cur.text += (cur.text ? " " : "") + mm[0];
        cur.r = union([cur.r, r]);
      }
    }
  }
  return lines;
}

const norm = (w: string) => w.toLowerCase().replace(/^[^\w(]+|[^\w)]+$/g, "");

/** Boxes of the quoted words (one a line they're on), searching from line `from`. */
function find(lines: Line[], quote: string, from = 1): { rects: Rect[]; lineRects: Rect[] } {
  const q = quote.split(/\s+/).map(norm);
  const all = lines.filter((l) => l.id >= from).flatMap((l) => l.words.map((w) => ({ ...w, line: l })));
  for (let i = 0; i + q.length <= all.length; i++) {
    if (q.every((w, k) => norm(all[i + k].text) === w)) {
      const hit = all.slice(i, i + q.length);
      const byLine = new Map<Line, Rect[]>();
      for (const h of hit) byLine.set(h.line, [...(byLine.get(h.line) ?? []), h.r]);
      return { rects: [...byLine.values()].map(union), lineRects: [...byLine.keys()].map((l) => l.r) };
    }
  }
  throw new Error(`not on the page: ${quote}`);
}

const lineOf = (lines: Line[], start: string) => {
  const l = lines.find((x) => x.text.startsWith(start));
  if (!l) throw new Error(`no line starts with ${start}`);
  return l;
};

function run() {
  const lines = readPage();
  const fig = document.getElementById("fig")!.getBoundingClientRect();
  const figure: Rect = { x: fig.left, y: fig.top, w: fig.width, h: fig.height };
  const at = (quote: string, from = 1) => find(lines, quote, from);
  const L = (start: string) => lineOf(lines, start);
  const steps = [L("Set low"), L("While low"), L("If the middle")];
  let i = 0;
  const mk = (m: Omit<Mark, "id">): Mark => ({ id: `m1-${i++}`, ...m });
  const shapes: Mark[] = [
    mk({ type: "highlight", ...at("finds a target value in a sorted array") }),
    mk({ type: "underline", ...at("throws away the half where the target cannot be"), color: "blue" }),
    mk({ type: "circle", ...at("log2 n") }),
    mk({ type: "box", ...at("T(n) = T(n/2) + O(1) = O(log n)") }),
    ...steps.map((l, k) => mk({ type: "number", rects: [l.r], lineRects: [l.r], n: k + 1 })),
    mk({ type: "bracket", rects: steps.map((l) => l.r), lineRects: steps.map((l) => l.r), label: "the loop" }),
    mk({ type: "circle", rects: [figure], figure: 1, at: [0.45, 0.42], size: 0.16, color: "red" }),
    mk({ type: "arrow", ...at("middle element"), to: [{ x: figure.x + figure.w * 0.45 - 20, y: figure.y + figure.h * 0.42 - 20, w: 40, h: 40 }], label: "this one", color: "purple" }),
    mk({ type: "strike", ...at("(low + high) / 2 in a language") }),
    mk({ type: "cross", rects: [L("A common mistake").r], lineRects: [L("A common mistake").r] }),
    mk({ type: "tick", ...at("Writing low + (high - low) / 2") }),
    mk({ type: "write", ...at("the sum can overflow."), label: "2^31 - 1 + 1 → negative!", color: "red" }),
    mk({ type: "note", ...at("only works on sorted data"), label: "sort first, or it can miss", color: "blue" }),
    mk({ type: "highlight", ...at("about 20 comparisons"), color: "green" }),
    mk({ type: "sticky", ...at("about 20 comparisons"), label: "log2(1,000,000) ≈ 20: each step halves it" }),
    mk({ type: "arrow", ...at("git bisect"), label: "same idea!", color: "green" }),
  ];
  const area: Rect = { x: 0, y: 0, w: innerWidth, h: innerHeight };
  emit("overlay:draw", {
    gen: 1,
    shapes,
    obstacles: lines.map((l) => l.r),
    figures: [figure],
    area,
    delta: { x: 0, y: 0 },
    background: dark ? 31 : 255,
  });
  const w = window as unknown as Record<string, unknown>;
  w.__lines = lines.map((l) => `[${l.id}] ${l.text}`).join("\n");
  w.__finish = () => finishAll(document.body);
  const page = document.getElementById("page")!;
  w.__scroll = (dy: number, holes: number[][] = []) => {
    page.scrollTop += dy;
    emit("overlay:track", { dx: 0, dy: -page.scrollTop, clip: [area.x, area.y, area.w, area.h], holes, show: true });
  };
  w.__ready = true;
}

void document.fonts.ready.then(() => setTimeout(run, 300));
