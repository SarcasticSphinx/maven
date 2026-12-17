// A saved lesson, laid out for revision: the steps in the order they were
// taught, cut into sections by the board's headings, and the drawings each
// board had at every step (so the page can rebuild a board to any point).

import type { BoardItem, Step } from "../lib/api";
import type { LessonPage, PagePart } from "./record";

/** One spoken step on the page, with its place in the whole lesson. */
export type PageStep = {
  /** Its number across the whole lesson (0-based): the board replays up to it. */
  g: number;
  step: Step;
  part: number;
  /** The board this step drew on (none: it only spoke). */
  board?: string;
  /** Things worth reading in the text itself: formulas, derivations, code, tables. */
  inline: BoardItem[];
};

export type Section = {
  /** The section's heading: a board heading, a panel's name, or the answer's topic. */
  title?: string;
  /** An answer to a question they asked: the question as they put it. */
  ask?: string;
  kind: PagePart["kind"];
  steps: PageStep[];
};

export type BoardTrack = {
  id: string;
  title: string;
  color?: string;
  /** What each step added to this board: [step number, items]. */
  adds: { g: number; items: BoardItem[] }[];
  /** The board's heading as of each step that changed it. */
  titles: { g: number; title: string }[];
};

export type Layout = { sections: Section[]; steps: PageStep[]; boards: BoardTrack[] };

const INLINE = new Set(["formula", "derive", "code", "table"]);

export function layout(page: LessonPage): Layout {
  const boards = new Map<string, BoardTrack>();
  const order: string[] = [];
  const itemBoard = new Map<string, string>();
  const track = (id: string, title: string, color?: string) => {
    let b = boards.get(id);
    if (!b) {
      b = { id, title, color, adds: [], titles: title ? [{ g: -1, title }] : [] };
      boards.set(id, b);
      order.push(id);
    }
    return b;
  };
  track("main", page.title);

  const sections: Section[] = [];
  const steps: PageStep[] = [];
  let g = 0;
  const pictures = new Map((page.pictures ?? []).map((pic) => [pic.query, pic]));
  page.parts.forEach((part, pi) => {
    // An answer to a question was drawn on its own board, titled with its topic.
    const home = part.kind === "aside" ? `aside-${pi}` : "main";
    let section: Section = { kind: part.kind, ask: part.ask, title: part.kind === "aside" ? part.title : undefined, steps: [] };
    if (part.kind === "aside") track(home, part.title || part.ask || "A closer look", "violet");
    const startSection = (title?: string) => {
      if (section.steps.length || section.ask) sections.push(section);
      section = { kind: part.kind, title, steps: [] };
    };
    for (const step of part.steps) {
      const touched: string[] = [];
      const inline: BoardItem[] = [];
      let newTitle: string | undefined;
      for (const raw of step.board ?? []) {
        if (!raw || typeof raw !== "object") continue;
        const it = { ...raw };
        if (it.type === "frame" && it.id) {
          track(it.id, it.text ?? "", it.color);
          touched.push(it.id);
          if (it.text?.trim()) newTitle = it.text.trim();
          continue;
        }
        if (it.type === "heading") {
          const where = (it.in && boards.has(it.in) ? it.in : home) as string;
          const b = boards.get(where) ?? track(where, "");
          if (it.text?.trim()) {
            b.titles.push({ g, title: it.text.trim() });
            if (where === home) newTitle = it.text.trim();
          }
          continue;
        }
        // Which board it was drawn on.
        let where = home;
        const ref = it.in ?? it.target ?? it.targets?.[0] ?? (it.type === "arrow" ? it.from : undefined);
        if (it.in && boards.has(it.in)) where = it.in;
        else if (ref && itemBoard.has(ref)) where = itemBoard.get(ref)!;
        if (it.type === "arrow" && it.from && it.to) {
          const a = boards.has(it.from) ? it.from : itemBoard.get(it.from) ?? where;
          const b = boards.has(it.to) ? it.to : itemBoard.get(it.to) ?? where;
          if (boards.has(it.from) || boards.has(it.to) || a !== b) continue; // a wire between boards
          where = a;
        }
        delete it.in;
        if (it.id && it.type !== "clear") itemBoard.set(it.id, where);
        const b = boards.get(where) ?? track(where, "");
        const last = b.adds[b.adds.length - 1];
        if (last && last.g === g) last.items.push(it);
        else b.adds.push({ g, items: [it] });
        if (!touched.includes(where)) touched.push(where);
        if (INLINE.has(it.type) && !inline.some((x) => x.id && x.id === it.id && it.type !== "derive")) inline.push(it);
        // A real picture the board looked up while teaching is kept with the page and shown in the text too.
        const pic = it.type === "image" ? pictures.get(String((it as { query?: unknown }).query ?? "")) : undefined;
        if (pic) inline.push({ ...it, picture: pic } as BoardItem);
      }
      // A clear, a new panel or a new heading starts a new section of the text.
      const cleared = (step.board ?? []).some((b) => b?.type === "clear");
      if (newTitle || (cleared && section.steps.length)) startSection(newTitle);
      const ps: PageStep = { g, step, part: pi, board: touched[touched.length - 1], inline };
      section.steps.push(ps);
      steps.push(ps);
      g++;
    }
    if (section.steps.length || section.ask) sections.push(section);
  });
  return { sections, steps, boards: order.map((id) => boards.get(id)!).filter((b) => b.id === "main" || b.adds.length) };
}

/** Everything drawn on a board before step `g` (not including it), and what step `g` itself adds. */
export function boardAt(b: BoardTrack, g: number): { before: BoardItem[]; now: BoardItem[] } {
  const before: BoardItem[] = [];
  let now: BoardItem[] = [];
  for (const a of b.adds) {
    if (a.g < g) before.push(...a.items);
    else if (a.g === g) now = a.items;
  }
  return { before, now };
}

export function titleAt(b: BoardTrack, g: number): string {
  let t = b.title;
  for (const x of b.titles) if (x.g <= g) t = x.title;
  return t;
}

/** The board to show for step `g`: the one it drew on, else the last one drawn on before it. */
export function boardFor(l: Layout, g: number): string {
  for (let k = Math.min(g, l.steps.length - 1); k >= 0; k--) {
    const b = l.steps[k].board;
    if (b && l.boards.some((x) => x.id === b)) return b;
  }
  return l.boards[0]?.id ?? "main";
}

export function wordCount(page: LessonPage): number {
  let n = 0;
  for (const p of page.parts) for (const s of p.steps) n += (s.say ?? "").split(/\s+/).filter(Boolean).length;
  return n;
}

/** About how long the lesson takes to read again. */
export function readMinutes(page: LessonPage): number {
  return Math.max(1, Math.round(wordCount(page) / 200));
}

/** Words a step says that name something drawn on the board: shown in bold. */
export function keyTerms(page: LessonPage): string[] {
  const terms = new Set<string>();
  const add = (t?: string) => {
    const s = (t ?? "").trim();
    if (s.length >= 3 && s.length <= 28 && s.split(/\s+/).length <= 3 && /[a-z]/i.test(s)) terms.add(s);
  };
  for (const p of page.parts)
    for (const st of p.steps)
      for (const b of st.board ?? []) {
        if (b.type === "box" || b.type === "icon") add(b.text);
        const nodes = (b as { nodes?: { label?: string }[] }).nodes;
        if (Array.isArray(nodes)) for (const n of nodes) add(n?.label);
      }
  return [...terms].sort((a, b) => b.length - a.length).slice(0, 40);
}
