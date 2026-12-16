// Every lesson is kept as a revision page, by itself, as it is taught.
//
// The board hands each step to the recorder the moment it is played (said
// and drawn), so the page has exactly what the learner saw and heard, in the
// order they got it: the lesson, a question they cut in with and its answer,
// then the rest of the lesson. Replays (←) are not recorded twice. Nothing is
// sent to a model: the lesson is already made of structured steps, so the
// page costs nothing.

import type { Step } from "../lib/api";

export type Source = { title?: string; url: string };

export type PagePart = {
  /** lesson: the lesson itself (or its continuation); aside: the answer to a question asked during it. */
  kind: "lesson" | "aside";
  /** What they asked (asides, and follow-ups typed into the board). */
  ask?: string;
  /** The topic the answer named (its board's heading). */
  title?: string;
  steps: Step[];
};

export type Ink = { color: string; width: number; alpha?: number; points: [number, number][] };

export type LessonPage = {
  maven: "lesson";
  v: 1;
  id: string;
  title: string;
  domain?: string;
  level?: string;
  created: number;
  updated: number;
  /** Where it was asked: the app, its window or page title, and what was selected. */
  source?: { app?: string; doc?: string; location?: string; selection?: string; mode?: string };
  /** Web pages the answer used (filled when Maven searched). */
  sources: Source[];
  parts: PagePart[];
  /** The learner's own notes on the page (Markdown, [[links]] and #tags work). */
  notes?: string;
  /** Pen marks made on the page in the library. */
  ink?: Ink[];
  tags?: string[];
  /** Real pictures the board looked up for "image" items, kept so the page needn't look them up again. */
  pictures?: Picture[];
};

/** A picture an "image" board item resolved to (Wikipedia/Commons): the item's query, the picture and its credit. */
export type Picture = { query: string; image: string; url?: string; title?: string; caption?: string; credit?: string };

/** A step as it goes on the page: what was said and drawn (screen marks only point at their old screen). */
export function pageStep(step: Step): Step {
  const { screen: _screen, checkin: _c, clarify: _q, ...rest } = step as Step & Record<string, unknown>;
  const out: Step = {};
  for (const [k, v] of Object.entries(rest)) {
    if (k.startsWith("__") || v == null) continue;
    (out as Record<string, unknown>)[k] = v;
  }
  if (Array.isArray(out.board)) out.board = out.board.map((b) => Object.fromEntries(Object.entries(b).filter(([k]) => !k.startsWith("__"))) as typeof b);
  return out;
}

export type SaveFn = (page: LessonPage, at: string | undefined) => Promise<string | undefined>;

export class Recorder {
  page: LessonPage | null = null;
  /** Where the page was saved (so later saves update it). */
  at?: string;
  private seen = new Set<string>();
  private current: { kind: PagePart["kind"]; key: string } | null = null;
  private timer = 0;
  private saving: Promise<unknown> = Promise.resolve();
  private dirty = false;

  constructor(private saveFn: SaveFn, private delay = 700) {}

  /** A new lesson (not a follow-up on the same board): the last one is saved and a new page starts. */
  begin(id: string, source: LessonPage["source"] = {}, now = Date.now()) {
    this.flush();
    this.page = { maven: "lesson", v: 1, id, title: "", created: now, updated: now, source, sources: [], parts: [] };
    this.at = undefined;
    this.seen.clear();
    this.current = null;
    this.dirty = false;
  }

  /** The lesson named its topic (and subject): the page's title. */
  title(t: string, o: { domain?: string; level?: string } = {}) {
    const p = this.page;
    if (!p || !t.trim()) return;
    if (!p.title) p.title = t.trim();
    if (o.domain && !p.domain) p.domain = o.domain;
    if (o.level && !p.level) p.level = o.level;
    this.dirty = true;
  }

  /** An answer to a question named its topic: the heading of its part. */
  partTitle(t: string) {
    const part = this.partNow();
    if (part && t.trim()) part.title = t.trim();
  }

  /** A question is about to be answered: its answer starts a part of its own. */
  ask(kind: PagePart["kind"], key: string, question: string, title?: string) {
    const p = this.page;
    if (!p) return;
    p.parts.push({ kind, ask: question.trim() || undefined, title: title || undefined, steps: [] });
    this.current = { kind, key };
  }

  /** A step was played. `key` names the answer it belongs to; `index` its place in it. */
  step(kind: PagePart["kind"], key: string, index: number, step: Step) {
    const p = this.page;
    if (!p) return;
    const k = `${kind}:${key}:${index}`;
    if (this.seen.has(k)) return; // a replay
    this.seen.add(k);
    const s = pageStep(step);
    if (!s.say?.trim() && !s.board?.length) return;
    if (!this.current || this.current.kind !== kind || this.current.key !== key) {
      // Back to the lesson after a question, or the first step: a new part.
      const last = p.parts[p.parts.length - 1];
      if (last && !last.steps.length && last.kind === kind) this.current = { kind, key };
      else {
        p.parts.push({ kind, steps: [] });
        this.current = { kind, key };
      }
    }
    p.parts[p.parts.length - 1].steps.push(s);
    p.updated = Date.now();
    this.dirty = true;
  }

  sources(list: Source[]) {
    const p = this.page;
    if (!p || !Array.isArray(list)) return;
    for (const s of list) {
      if (!s || typeof s.url !== "string" || !/^https?:\/\//.test(s.url)) continue;
      if (!p.sources.some((o) => o.url === s.url)) p.sources.push({ url: s.url, title: s.title?.trim() || undefined });
    }
    this.dirty = true;
  }

  /** The board found a real picture for an "image" item: keep it on the page and on the items that asked for it. */
  picture(pic: Partial<Picture> | null | undefined) {
    const p = this.page;
    if (!p || !pic || typeof pic.query !== "string" || typeof pic.image !== "string" || !/^https?:\/\//.test(pic.image)) return;
    const keep: Picture = { query: pic.query, image: pic.image };
    for (const k of ["url", "title", "caption", "credit"] as const) if (typeof pic[k] === "string" && pic[k]) keep[k] = pic[k];
    p.pictures = [...(p.pictures ?? []).filter((o) => o.query !== keep.query), keep];
    this.dirty = true;
  }

  /** Something worth keeping was taught (a spoken line). */
  hasContent() {
    return !!this.page?.parts.some((pt) => pt.steps.some((s) => s.say?.trim()));
  }

  /** Save soon (several events at the end of a lesson make one write). */
  save() {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.flush(), this.delay);
  }

  /** Save now. */
  flush(): Promise<unknown> {
    window.clearTimeout(this.timer);
    const p = this.page;
    if (!p || !this.dirty || !this.hasContent()) return this.saving;
    this.dirty = false;
    if (!p.title) p.title = fallbackTitle(p);
    const snapshot: LessonPage = JSON.parse(JSON.stringify(p));
    const at = this.at;
    this.saving = this.saving
      .then(() => this.saveFn(snapshot, at))
      .then((path) => {
        if (path && this.page?.id === snapshot.id) this.at = path;
      })
      .catch(() => {
        this.dirty = true;
      });
    return this.saving;
  }

  private partNow() {
    const p = this.page;
    return p?.parts[p.parts.length - 1];
  }
}

/** No topic was named: the first heading drawn, else the start of what was asked. */
export function fallbackTitle(p: LessonPage): string {
  for (const part of p.parts)
    for (const s of part.steps)
      for (const b of s.board ?? []) if ((b.type === "heading" || b.type === "frame") && b.text?.trim()) return b.text.trim();
  const sel = (p.source?.selection ?? "").replace(/\s+/g, " ").trim();
  if (sel) return sel.length > 60 ? `${sel.slice(0, 57).replace(/\s+\S*$/, "")}…` : sel;
  return "Lesson";
}
