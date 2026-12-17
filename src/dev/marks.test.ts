// Tests for where screen notes go (src/overlay/layout.ts; runs in Node, no DOM):
//   esbuild src/dev/marks.test.ts --bundle --platform=node --format=esm --outfile=/tmp/marks-test.mjs && node /tmp/marks-test.mjs [count]
// * a note never covers the page's words, pictures or other marks when there
//   is free room, stays inside the visible area, and sits close to its words;
// * on thousands of random pages (columns of text lines, pictures, marks)
//   every placement keeps those promises whenever a clear spot exists;
// * room after a phrase: none when the line goes on after it.

import { type Rect, bottom, covered, gap, inside, overlap, place, right, roomAfter } from "../overlay/layout";

const proc = (globalThis as unknown as { process: { argv: string[]; exit: (c: number) => never } }).process;
const N = Number(proc.argv[2] ?? 2000);
const fails: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok && fails.length < 40) fails.push(what);
};

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** A page: a text column of lines (some short), maybe a picture, in a window area. */
function page(r: () => number) {
  const area: Rect = { x: 0, y: 0, w: 900 + r() * 500, h: 600 + r() * 300 };
  const left = 60 + r() * 220;
  const width = 360 + r() * 260;
  const lh = 16 + r() * 8;
  const lines: Rect[] = [];
  let y = 30;
  let pic: Rect | null = null;
  while (y < area.h - 40) {
    if (!pic && r() < 0.06) {
      pic = { x: left, y, w: width * (0.5 + r() * 0.5), h: 120 + r() * 80 };
      y += pic.h + 20;
      continue;
    }
    const short = r() < 0.2;
    lines.push({ x: left, y, w: short ? width * (0.2 + r() * 0.5) : width, h: lh * 0.8 });
    y += lh * (r() < 0.15 ? 2 : 1.3);
  }
  return { area, lines, pics: pic ? [pic] : [] };
}

// ---------------------------------------------------------------- one clear case

{
  const area: Rect = { x: 0, y: 0, w: 1200, h: 800 };
  const lines: Rect[] = [];
  for (let i = 0; i < 20; i++) lines.push({ x: 200, y: 40 + i * 26, w: 560, h: 18 });
  const near = { x: 600, y: 40 + 5 * 26, w: 120, h: 18 };
  const p = place(180, 40, near, { obstacles: lines, figures: [], taken: [], area });
  check(p.clear, "a clear spot is found beside a text column");
  check(p.box.x >= 760 || right(p.box) <= 200, `it is in a margin (x ${p.box.x.toFixed(0)})`);
  check(Math.abs(p.box.y + p.box.h / 2 - (near.y + near.h / 2)) < 60, "level with the words");
  check(gap(p.box, near) < 80, "close to them");
  // The line goes on after the words: no room after them; at its end there is.
  check(roomAfter(near, { obstacles: lines, figures: [], taken: [], area }) <= 0, "no room after words in mid-line");
  const end = { x: 700, y: near.y, w: 60, h: 18 };
  check(roomAfter(end, { obstacles: lines, figures: [], taken: [], area }) > 300, "room after the words that end a line");
}

// ---------------------------------------------------------------- random pages

let clearFound = 0;
for (let t = 0; t < N; t++) {
  const r = rng(t + 1);
  const { area, lines, pics } = page(r);
  const taken: Rect[] = [];
  for (let k = 0; k < 6; k++) {
    const target = lines[Math.floor(r() * lines.length)];
    if (!target) break;
    const near = { x: target.x + r() * target.w * 0.6, y: target.y, w: 40 + r() * 100, h: target.h };
    const w = 80 + r() * 160, h = 20 + r() * 50;
    const p = place(w, h, near, { obstacles: lines, figures: pics, taken, area });
    const b = p.box;
    check(Number.isFinite(b.x) && Number.isFinite(b.y) && b.w === w && b.h === h, `page ${t}: a real box`);
    check(inside(b, area) || !p.clear, `page ${t}: inside the area when clear`);
    if (p.clear) {
      clearFound++;
      check(![...lines, ...pics, ...taken].some((o) => covered(b, o) > 0), `page ${t}: clear means nothing covered`);
      check(overlap(b, near) === 0, `page ${t}: never on its own words`);
    }
    // When there's a clear spot in a margin beside the words, it is used.
    const marginRight = area.w - Math.max(...lines.map(right)) - 12;
    const fitsRight = marginRight > w + 20 && !taken.some((o) => o.x > Math.max(...lines.map(right)) && o.y < near.y + h && bottom(o) > near.y - h);
    if (fitsRight) check(p.clear, `page ${t}: a free right margin was there but the note covers something`);
    taken.push(b, near);
  }
}

if (fails.length) {
  console.log(fails.join("\n"));
  proc.exit(1);
}
console.log(`ok: ${N} pages, ${clearFound} notes placed clear`);
