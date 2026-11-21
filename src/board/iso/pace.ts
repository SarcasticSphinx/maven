// Teaching pace: a scene is built while Maven talks, not dropped in at once.
// Each new part appears when the step's speech names it ("…the web app asks
// the metadata service…" draws the web app, then the metadata service), and
// parts the speech doesn't name are spread through the step. Pure maths, so
// it can be tested without a browser.

export type PaceNode = { id: string; label: string; word: string; obj: string; on?: string; seq: number };

/** Words that say nothing about which part is meant. */
const STOP = new Set(
  "the a an and or of to in on at by for with from into onto this that these those it its is are was be your you my our their his her service server app data thing part box node new old big small"
    .split(" "),
);

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'");

/** Seconds a step's speech takes, roughly (2.6 words a second at normal speed). */
export function speechMs(say: string | undefined, rate = 1): number {
  const words = (say ?? "").split(/\s+/).filter(Boolean).length;
  if (!words) return 0;
  return Math.max(1500, Math.min(30000, ((words / 2.6) * 1000) / Math.max(0.5, rate || 1)));
}

/**
 * Where in the speech a part is first named (0..1), or -1. `shared` holds
 * object words other parts have too ("server" when there are two servers):
 * hearing such a word doesn't say which part is meant, so it doesn't count.
 */
export function mentionAt(say: string, n: PaceNode, shared?: Set<string>): number {
  const s = norm(say);
  if (!s) return -1;
  const needles: string[] = [];
  const label = norm(n.label).trim();
  if (label.length >= 2) needles.push(label);
  for (const w of label.split(/[^a-z0-9.\-_/]+/)) if (w.length >= 3 && !STOP.has(w)) needles.push(w);
  for (const w of [n.word, n.obj].map((x) => norm(x ?? "").trim())) if (w.length >= 3 && !STOP.has(w) && !shared?.has(w)) needles.push(w);
  const id = norm(n.id ?? "").trim();
  if (id.length >= 3 && !STOP.has(id) && !/^n\d+$/.test(id)) needles.push(id);
  let best = -1;
  for (const needle of needles) {
    const esc = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = new RegExp(`(^|[^a-z0-9])${esc}(?=$|[^a-z0-9])`).exec(s);
    if (m && (best < 0 || m.index < best)) best = m.index + m[1].length;
  }
  return best < 0 ? -1 : best / Math.max(1, s.length);
}

/**
 * When each new part should appear, in ms from now. Named parts follow the
 * speech; the rest fill the gaps in order; a part sitting on another comes
 * after it; nothing lands closer than `gap` ms to the part before it.
 */
export function paceReveal(nodes: PaceNode[], say: string | undefined, rate = 1, gap = 520, onBoard: Iterable<string> = []): Map<string, number> {
  const out = new Map<string, number>();
  if (!nodes.length) return out;
  const ordered = nodes.slice().sort((a, b) => a.seq - b.seq);
  // object words that don't pick out one part: on the board already, or on more than one new part
  const shared = new Set([...onBoard].map((w) => norm(w).trim()).filter(Boolean));
  const seen = new Set<string>();
  for (const n of ordered)
    for (const w of new Set([n.word, n.obj].map((x) => norm(x ?? "").trim()).filter(Boolean))) {
      if (seen.has(w)) shared.add(w);
      seen.add(w);
    }
  const dur = speechMs(say, rate);
  if (!dur) {
    // nothing said with it (a silent step, a restored board): an even, calm build
    ordered.forEach((n, i) => out.set(n.id, i * gap));
    return settle(ordered, out, gap);
  }
  const named = new Map<string, number>();
  for (const n of ordered) {
    const f = mentionAt(say ?? "", n, shared);
    if (f >= 0) named.set(n.id, Math.max(0, f * dur * 0.92 - 120));
  }
  // unnamed parts: spread over the first 85% of the speech, in order
  const unnamed = ordered.filter((n) => !named.has(n.id));
  unnamed.forEach((n, i) => out.set(n.id, ((i + (named.size ? 0.5 : 0)) / Math.max(1, unnamed.length)) * dur * 0.85));
  for (const [id, t] of named) out.set(id, t);
  return settle(ordered, out, gap);
}

/** Parts on top come after what they sit on; keep a minimum gap between appearances. */
function settle(ordered: PaceNode[], t: Map<string, number>, gap: number): Map<string, number> {
  const ids = new Set(ordered.map((n) => n.id));
  for (let pass = 0; pass < 3; pass++)
    for (const n of ordered) {
      if (n.on && ids.has(n.on)) t.set(n.id, Math.max(t.get(n.id)!, (t.get(n.on) ?? 0) + gap * 0.8));
    }
  const byTime = ordered.slice().sort((a, b) => t.get(a.id)! - t.get(b.id)! || a.seq - b.seq);
  let last = -Infinity;
  for (const n of byTime) {
    const v = Math.max(t.get(n.id)!, last + gap);
    t.set(n.id, v);
    last = v;
  }
  return t;
}
