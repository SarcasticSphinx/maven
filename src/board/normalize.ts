// Board items as models really write them, turned into the kinds the board
// draws. A drawing should never vanish because the model called a box a
// "node", a formula "latex", or put the words in "label" instead of "text".

import type { BoardItem } from "../lib/api";

/** Other names models use for the kinds the board knows. */
const ALIASES: Record<string, string> = {
  text: "write",
  label: "write",
  note: "write",
  title: "write",
  heading: "write",
  caption: "write",
  sticky: "write",
  bullet: "write",
  bullets: "write",
  list: "write",
  math: "formula",
  latex: "formula",
  equation: "formula",
  tex: "formula",
  katex: "formula",
  node: "box",
  rect: "box",
  rectangle: "box",
  shape: "box",
  card: "box",
  ellipse: "box",
  oval: "box",
  diamond: "box",
  cylinder: "box",
  triangle: "box",
  hexagon: "box",
  parallelogram: "box",
  cloud: "box",
  document: "box",
  person: "box",
  actor: "box",
  database: "box",
  line: "arrow",
  edge: "arrow",
  connector: "arrow",
  link: "arrow",
  chart: "graph",
  plot: "graph",
  function: "graph",
  snippet: "code",
  codeblock: "code",
  grid: "table",
  matrix_table: "table",
  emoji: "icon",
  photo: "image",
  picture: "image",
  photograph: "image",
  img: "image",
  "3d": "scene",
  scene3d: "scene",
  panel: "frame",
  board: "frame",
  whiteboard: "frame",
  highlighter: "highlight",
  strike: "cross_out",
  strikethrough: "cross_out",
  tick: "check",
  focus: "focus3d",
  cutaway: "diagram",
  cut_away: "diagram",
  cross_section: "diagram",
  crosssection: "diagram",
  side_view: "diagram",
  sideview: "diagram",
  illustration: "diagram",
  figure: "diagram",
  free_body: "diagram",
  freebody: "diagram",
  fbd: "diagram",
  forces: "diagram",
  process: "steps",
  pipeline: "steps",
  cycle: "steps",
  stages: "steps",
};

/** Shapes a box may take when the type itself named the shape. */
const SHAPE_FROM_TYPE: Record<string, string> = {
  ellipse: "ellipse", oval: "ellipse", diamond: "diamond", cylinder: "cylinder", database: "cylinder", triangle: "triangle",
  hexagon: "hexagon", parallelogram: "parallelogram", cloud: "cloud", document: "document", person: "person", actor: "person",
};

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : undefined);

/**
 * One item, repaired where the meaning is clear: a known kind, words where the
 * board reads them, arrow ends under their usual names. Anything unreadable
 * comes back as null and is skipped.
 */
export function normalizeItem(raw: unknown, known: Set<string>): BoardItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const it = { ...(raw as Record<string, unknown>) } as Record<string, unknown>;
  let type = str(it.type)?.trim().toLowerCase().replace(/[\s-]+/g, "_") ?? "";
  if (!type) {
    // No kind at all: guess from what it carries.
    if (str(it.latex)) type = "formula";
    else if (str(it.from) && str(it.to)) type = "arrow";
    else if (str(it.code)) type = "code";
    else if (Array.isArray(it.rows)) type = "table";
    else if (str(it.text)) type = "write";
    else return null;
  }
  if (!known.has(type) && ALIASES[type]) {
    if (SHAPE_FROM_TYPE[type] && !it.shape) it.shape = SHAPE_FROM_TYPE[type];
    type = ALIASES[type];
  }
  if (!known.has(type)) return null;
  it.type = type;

  // The words, wherever the model put them.
  if (!str(it.text)) {
    const words = str(it.label) ?? str(it.content) ?? str(it.title) ?? str(it.value) ?? (Array.isArray(it.items) && type !== "steps" ? (it.items as unknown[]).map(str).filter(Boolean).map((s) => `• ${s}`).join("\n") : undefined);
    if (words && type !== "arrow") it.text = words;
  }
  if (type === "formula" && !str(it.latex)) {
    const tex = str(it.tex) ?? str(it.equation) ?? str(it.math) ?? str(it.text);
    if (!tex) return null;
    it.latex = tex;
    if (it.text === tex) delete it.text;
  }
  if (type === "code" && !str(it.text) && str(it.code)) it.text = str(it.code);
  if (type === "image") {
    // What to look for; an "image" that only names an icon is that icon.
    const q = str(it.query) ?? str(it.search) ?? str(it.subject) ?? str(it.of) ?? str(it.alt);
    if (q) it.query = q;
    else if (str(it.icon)) type = it.type = "icon";
    else if (str(it.text)) it.query = str(it.text);
    else return null;
    if (type === "icon" && !known.has("icon")) return null;
  }
  if (type === "arrow") {
    it.from = str(it.from) ?? str(it.source) ?? str(it.start);
    it.to = str(it.to) ?? str(it.target_id) ?? str(it.end) ?? (typeof it.target === "string" && !it.targets ? it.target : undefined);
    if (!it.text && str(it.label)) it.text = str(it.label);
    if (!it.from || !it.to) return null;
  }
  if (type === "steps" && !Array.isArray(it.stages) && !Array.isArray(it.steps) && Array.isArray(it.items)) it.stages = it.items;
  if (type === "write" && !str(it.text)) return null;
  if (type === "table" && !Array.isArray(it.rows)) return null;
  if (it.id != null && typeof it.id !== "string") it.id = String(it.id);
  return it as unknown as BoardItem;
}
