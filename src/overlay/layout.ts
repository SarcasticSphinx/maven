// Where a note goes on the real screen: free space near what it talks about
// (a margin, the gap after a short line, between paragraphs), never over the
// words or pictures on the page or over Maven's other marks, and inside the
// part of the window that shows the page.
//
// Everything here is in page space: global screen points as they were when
// the page was read (the screen layer moves it all with the page).

export type Rect = { x: number; y: number; w: number; h: number };

export const right = (r: Rect) => r.x + r.w;
export const bottom = (r: Rect) => r.y + r.h;
export const cx = (r: Rect) => r.x + r.w / 2;
export const cy = (r: Rect) => r.y + r.h / 2;

export function union(rs: Rect[]): Rect {
  if (!rs.length) return { x: 0, y: 0, w: 0, h: 0 };
  const x = Math.min(...rs.map((r) => r.x));
  const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map(right)) - x, h: Math.max(...rs.map(bottom)) - y };
}

export const inflate = (r: Rect, dx: number, dy = dx): Rect => ({ x: r.x - dx, y: r.y - dy, w: r.w + 2 * dx, h: r.h + 2 * dy });

/** Area the two share. */
export function overlap(a: Rect, b: Rect): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** How far apart they are (0 when they touch or overlap). */
export function gap(a: Rect, b: Rect): number {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(right(a), right(b)));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(bottom(a), bottom(b)));
  return Math.hypot(dx, dy);
}

export const inside = (r: Rect, area: Rect) => r.x >= area.x && r.y >= area.y && right(r) <= right(area) && bottom(r) <= bottom(area);

/** The nearest point of `r` to point (x, y). */
export function nearestPoint(r: Rect, x: number, y: number): [number, number] {
  return [Math.max(r.x, Math.min(right(r), x)), Math.max(r.y, Math.min(bottom(r), y))];
}

export type Room = {
  /** Text lines in view. */
  obstacles: Rect[];
  /** Pictures in view. */
  figures: Rect[];
  /** Maven's marks already there (and their notes). */
  taken: Rect[];
  /** The part of the window that shows the page; null when unknown. */
  area: Rect | null;
};

export type Placed = { box: Rect; clear: boolean };

/** A box edge that grazes a line by this little (points) doesn't cover it. */
export const GRAZE = 3;

/** Area that `a` really covers of `b` (0 when it only grazes an edge). */
export function covered(a: Rect, b: Rect): number {
  const w = Math.min(right(a), right(b)) - Math.max(a.x, b.x);
  const h = Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y);
  return w > GRAZE && h > GRAZE ? w * h : 0;
}

/**
 * A spot for a box of w x h near `near`. Tries every position on a fine grid
 * around it and keeps the best: nothing covered, close by, beside rather than
 * above or below (margins read like a teacher's notes), inside the area.
 */
export function place(w: number, h: number, near: Rect, room: Room, prefer: "side" | "above" = "side"): Placed {
  const area = room.area ? inflate(room.area, -6) : null;
  const keepOff = inflate(near, 6, 4);
  const score = (b: Rect) => {
    if (area && !inside(b, area)) return Infinity;
    // Covering anything at all costs a lot more than going a little further:
    // a note in the margin a hand's width away beats one over a line's first letters.
    const cover = (rs: Rect[], perPx: number, any: number) => {
      let a = 0, graze = 0;
      for (const o of rs) {
        const c = covered(b, o);
        if (c) a += c;
        else graze += overlap(b, o);
      }
      return (a > 0 ? a * perPx + any : 0) + graze * 0.6;
    };
    const self = overlap(b, keepOff);
    const d = gap(b, near);
    // Beside the words (a margin) reads best; above or below comes next.
    const beside = bottom(b) > near.y - 6 && b.y < bottom(near) + 6;
    const bias = prefer === "side" ? (beside ? 0 : 18) : b.y < near.y ? 0 : 18;
    return cover(room.obstacles, 3, 1200) + cover(room.figures, 2, 900) + cover(room.taken, 12, 1500) + self * 40 + d * 1.6 + bias;
  };
  let best: Rect | null = null;
  let bestScore = Infinity;
  const tryAt = (x: number, y: number) => {
    const b = { x, y, w, h };
    const s = score(b);
    if (s < bestScore) {
      bestScore = s;
      best = b;
    }
  };
  // Right next to it on each side first (ties go to these).
  const midY = cy(near) - h / 2;
  tryAt(right(near) + 14, midY);
  tryAt(near.x - 14 - w, midY);
  tryAt(near.x, near.y - 10 - h);
  tryAt(near.x, bottom(near) + 10);
  // The margins of the text around it: just past the column's edges, level with it.
  const rows = room.obstacles.filter((o) => o.y < bottom(near) + h && bottom(o) > near.y - h);
  if (rows.length) {
    const colLeft = Math.min(...rows.map((o) => o.x)), colRight = Math.max(...rows.map(right));
    for (let k = -8; k <= 8; k++) {
      tryAt(colRight + 16, midY + k * 9);
      tryAt(colLeft - 16 - w, midY + k * 9);
    }
  }
  // Then everywhere on a grid: over the whole area when it is known.
  const span = area ?? inflate(near, 520, 320);
  const stepX = Math.max(10, span.w / 90), stepY = Math.max(8, span.h / 80);
  for (let y = span.y; y <= bottom(span) - h; y += stepY) {
    for (let x = span.x; x <= right(span) - w; x += stepX) tryAt(x, y);
  }
  if (!best) {
    // Nowhere inside the area: beside it, kept on screen as well as can be.
    const b = { x: right(near) + 14, y: cy(near) - h / 2, w, h };
    if (area && right(b) > right(area)) b.x = Math.max(area.x, near.x - 14 - w);
    return { box: b, clear: false };
  }
  const b: Rect = best;
  const hidden = [...room.obstacles, ...room.taken, ...room.figures].some((o) => covered(b, o) > 0);
  return { box: b, clear: !hidden };
}

/** Free room to the right of `r` on its own line: up to the next words or the area's edge. */
export function roomAfter(r: Rect, room: Room): number {
  let limit = room.area ? right(room.area) - 6 : r.x + r.w + 400;
  for (const o of [...room.obstacles, ...room.figures, ...room.taken]) {
    const sameRow = o.y < bottom(r) - 2 && bottom(o) > r.y + 2;
    if (!sameRow) continue;
    if (o.x >= right(r) - 1) limit = Math.min(limit, o.x - 4);
    // The line itself goes on after these words: no room on it.
    else if (right(o) - right(r) > Math.max(6, r.h * 0.6)) limit = Math.min(limit, right(r));
  }
  return limit - right(r);
}
