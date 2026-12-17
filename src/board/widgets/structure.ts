// Data structures and algorithm state, laid out exactly. The lesson names
// what is there (cells, tree nodes, graph edges) and how each part stands
// (active, done, found…); this module works out where everything goes. Pure
// functions with no DOM, so the tests run in Node (src/dev/widgets.test.ts).
//
// Every drawn part has a stable `key`, so when the lesson sends the same
// structure again (the next step of a sort, a search, a traversal) the board
// can slide each part from where it was to where it is now.

export type StructKind = "array" | "stack" | "queue" | "list" | "grid" | "hash" | "tree" | "graph";

export type StructNodeIn = { id?: string | number; label?: string | number; parent?: string | number | null; side?: string; note?: string; start?: boolean; accept?: boolean; pos?: [number, number] };
export type StructEdgeIn = { from?: string | number; to?: string | number; w?: string | number; label?: string; directed?: boolean };

export type StructSpec = {
  kind?: string;
  text?: string;
  cells?: unknown[];
  rows?: unknown[][];
  rowLabels?: unknown[];
  colLabels?: unknown[];
  buckets?: unknown[][];
  nodes?: StructNodeIn[];
  edges?: StructEdgeIn[];
  directed?: boolean;
  pointers?: Record<string, number | string>;
  states?: Record<string, string>;
  edgeStates?: Record<string, string>;
  notes?: Record<string, string>;
  vars?: Record<string, unknown>;
  indices?: boolean;
  frames?: Partial<StructSpec>[];
};

export type State = "" | "active" | "done" | "frontier" | "found" | "ok" | "bad" | "swap" | "dim";

export type SBox = { key: string; x: number; y: number; w: number; h: number; label: string; state: State; round: boolean; accept?: boolean; note?: string; sub?: string };
export type SLink = { key: string; d: string; state: State; arrow: boolean; label?: { x: number; y: number; text: string } };
export type SPointer = { name: string; x: number; y: number; below: boolean };
export type SText = { x: number; y: number; text: string; anchor: "start" | "middle" | "end"; cls: string };
export type StructLayout = { kind: StructKind; W: number; H: number; boxes: SBox[]; links: SLink[]; pointers: SPointer[]; texts: SText[]; vars: [string, string][] };

const KINDS: StructKind[] = ["array", "stack", "queue", "list", "grid", "hash", "tree", "graph"];
const ALIASES: Record<string, StructKind> = {
  linkedlist: "list", "linked-list": "list", linked_list: "list", matrix: "grid", table: "grid", dp: "grid", hashtable: "hash", "hash-table": "hash", hashmap: "hash",
  bst: "tree", heap: "tree", binarytree: "tree", trie: "tree", automaton: "graph", dfa: "graph", nfa: "graph", fsm: "graph", network: "graph", deque: "queue",
};
const STATES = new Set(["active", "done", "frontier", "found", "ok", "bad", "swap", "dim"]);
const STATE_ALIASES: Record<string, State> = { visited: "done", current: "active", compare: "active", comparing: "active", queued: "frontier", sorted: "done", match: "found", good: "ok", error: "bad", wrong: "bad", fail: "bad", faded: "dim", ignored: "dim" };

export const CELL_H = 38;
const MAX_CELLS = 40;
const MAX_NODES = 40;
const MAX_TEXT = 14;

export function kindOf(spec: StructSpec): StructKind {
  const k = String(spec.kind ?? "").toLowerCase().replace(/\s+/g, "");
  if ((KINDS as string[]).includes(k)) return k as StructKind;
  if (ALIASES[k]) return ALIASES[k];
  if (Array.isArray(spec.rows)) return "grid";
  if (Array.isArray(spec.buckets)) return "hash";
  if (Array.isArray(spec.edges)) return "graph";
  if (Array.isArray(spec.nodes)) return "tree";
  return "array";
}

export function stateOf(v: unknown): State {
  const s = String(v ?? "").toLowerCase().trim();
  if (STATES.has(s)) return s as State;
  return STATE_ALIASES[s] ?? "";
}

const str = (v: unknown, max = MAX_TEXT): string => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
/** Rough text width at the board's 14px UI font. */
export const textW = (s: string, px = 14) => Math.ceil(s.length * px * 0.58);

/** "3" -> [3]; "0-3" -> [0,1,2,3]; "r,c" stays a key. */
function expandKeys(states: Record<string, string> | undefined, ranges = true): Map<string, State> {
  const out = new Map<string, State>();
  for (const [k, v] of Object.entries(states ?? {})) {
    const st = stateOf(v);
    const m = ranges ? /^\s*(\d+)\s*(?:-|\.\.|–)\s*(\d+)\s*$/.exec(k) : null;
    if (m) {
      const [a, b] = [Number(m[1]), Number(m[2])];
      for (let i = Math.min(a, b); i <= Math.max(a, b) && i - Math.min(a, b) < 200; i++) out.set(String(i), st);
    } else out.set(k.replace(/\s+/g, ""), st);
  }
  return out;
}

/** Apply frames[0..upto] on top of the spec (each frame only says what changed). */
export function atFrame(spec: StructSpec, upto: number): StructSpec {
  const frames = Array.isArray(spec.frames) ? spec.frames : [];
  let s: StructSpec = { ...spec };
  for (let i = 0; i <= upto && i < frames.length; i++) {
    const f = frames[i];
    if (f && typeof f === "object") s = { ...s, ...f, frames: spec.frames };
  }
  return s;
}

export function layoutStructure(spec: StructSpec): StructLayout {
  const kind = kindOf(spec);
  const states = expandKeys(spec.states);
  const notes = new Map(Object.entries(spec.notes ?? {}).map(([k, v]) => [k.replace(/\s+/g, ""), str(v, 30)]));
  const vars: [string, string][] = Object.entries(spec.vars ?? {})
    .slice(0, 6)
    .map(([k, v]) => [str(k), str(v)]);
  const L: StructLayout = { kind, W: 0, H: 0, boxes: [], links: [], pointers: [], texts: [], vars };
  switch (kind) {
    case "array":
    case "queue":
    case "list":
      linear(spec, kind, states, notes, L);
      break;
    case "stack":
      stack(spec, states, notes, L);
      break;
    case "grid":
      grid(spec, states, L);
      break;
    case "hash":
      hash(spec, states, L);
      break;
    case "tree":
      tree(spec, states, notes, L);
      break;
    case "graph":
      graph(spec, states, notes, L);
      break;
  }
  // everything inside, with a margin, top-left at (0,0)
  normalise(L);
  return L;
}

/** Value-based keys, so a value keeps its key when it moves (swaps slide). */
function cellKeys(values: string[]): string[] {
  const seen = new Map<string, number>();
  return values.map((v) => {
    const n = seen.get(v) ?? 0;
    seen.set(v, n + 1);
    return `c:${v}#${n}`;
  });
}

function pointersFor(spec: StructSpec, boxes: SBox[], L: StructLayout, below: boolean) {
  const byIndex = new Map<number, string[]>();
  for (const [name, at] of Object.entries(spec.pointers ?? {}).slice(0, 6)) {
    const i = Number(at);
    if (!Number.isInteger(i) || i < 0 || i >= boxes.length) continue;
    byIndex.set(i, [...(byIndex.get(i) ?? []), str(name)]);
  }
  for (const [i, names] of byIndex) {
    const b = boxes[i];
    L.pointers.push({ name: names.join(", "), x: b.x + b.w / 2, y: below ? b.y + b.h : b.y, below });
  }
}

function linear(spec: StructSpec, kind: StructKind, states: Map<string, State>, notes: Map<string, string>, L: StructLayout) {
  const values = (Array.isArray(spec.cells) ? spec.cells : []).slice(0, MAX_CELLS).map((v) => str(v));
  const keys = cellKeys(values);
  const w = Math.max(40, ...values.map((v) => textW(v) + 20));
  const gap = kind === "list" ? 34 : kind === "queue" ? 4 : 0;
  const y = 40;
  values.forEach((v, i) => {
    L.boxes.push({ key: keys[i], x: i * (w + gap), y, w, h: CELL_H, label: v, state: states.get(String(i)) ?? "", round: false });
    // notes sit above the row: indices and pointers live below it
    const note = notes.get(String(i));
    if (note) L.texts.push({ x: i * (w + gap) + w / 2, y: y - 9, text: note, anchor: "middle", cls: "s-note" });
    if (spec.indices || kind === "array") L.texts.push({ x: i * (w + gap) + w / 2, y: y + CELL_H + 15, text: String(i), anchor: "middle", cls: "s-index" });
  });
  if (kind === "list") {
    for (let i = 0; i + 1 < values.length; i++) {
      const x0 = i * (w + gap) + w;
      L.links.push({ key: `l:${keys[i]}`, d: `M${x0 - 8} ${y + CELL_H / 2}H${x0 + gap - 2}`, state: "", arrow: true });
    }
    const end = values.length * (w + gap) - gap;
    if (values.length) {
      L.links.push({ key: "l:null", d: `M${end - 8} ${y + CELL_H / 2}H${end + 26}`, state: "", arrow: true });
      L.texts.push({ x: end + 30, y: y + CELL_H / 2 + 4, text: "null", anchor: "start", cls: "s-null" });
    }
  }
  if (kind === "queue" && values.length) {
    L.texts.push({ x: 0, y: y - 8, text: "front", anchor: "start", cls: "s-end" });
    L.texts.push({ x: values.length * (w + gap) - gap, y: y - 8, text: "back", anchor: "end", cls: "s-end" });
  }
  pointersFor(spec, L.boxes, L, true);
}

function stack(spec: StructSpec, states: Map<string, State>, notes: Map<string, string>, L: StructLayout) {
  const values = (Array.isArray(spec.cells) ? spec.cells : []).slice(0, 16).map((v) => str(v));
  const keys = cellKeys(values);
  const w = Math.max(80, ...values.map((v) => textW(v) + 28));
  const n = values.length;
  values.forEach((v, i) => {
    // index 0 is the bottom
    L.boxes.push({ key: keys[i], x: 0, y: (n - 1 - i) * CELL_H, w, h: CELL_H, label: v, state: states.get(String(i)) ?? "", round: false, note: notes.get(String(i)) });
  });
  // the open-topped container
  const h = Math.max(1, n) * CELL_H;
  L.links.push({ key: "stack:walls", d: `M-6 -10V${h + 6}H${w + 6}V-10`, state: "", arrow: false });
  if (n) L.texts.push({ x: w + 14, y: CELL_H / 2 + 4, text: "← top", anchor: "start", cls: "s-end" });
  const byIndex = Object.entries(spec.pointers ?? {}).slice(0, 4);
  for (const [name, at] of byIndex) {
    const i = Number(at);
    if (Number.isInteger(i) && i >= 0 && i < n) L.texts.push({ x: -14, y: (n - 1 - i) * CELL_H + CELL_H / 2 + 4, text: `${str(name)} →`, anchor: "end", cls: "s-pointer" });
  }
}

function grid(spec: StructSpec, states: Map<string, State>, L: StructLayout) {
  const rows = (Array.isArray(spec.rows) ? spec.rows : []).slice(0, 12).map((r) => (Array.isArray(r) ? r.slice(0, 12).map((v) => str(v)) : [str(r)]));
  const cols = Math.max(0, ...rows.map((r) => r.length));
  const colLabels = (spec.colLabels ?? []).slice(0, cols).map((v) => str(v));
  const rowLabels = (spec.rowLabels ?? []).slice(0, rows.length).map((v) => str(v));
  const w = Math.max(36, ...rows.flat().map((v) => textW(v) + 18), ...colLabels.map((v) => textW(v, 12) + 12));
  const left = rowLabels.length ? Math.max(...rowLabels.map((v) => textW(v, 12))) + 14 : 0;
  const top = colLabels.length ? 22 : 0;
  rows.forEach((r, i) => {
    for (let j = 0; j < cols; j++) {
      L.boxes.push({ key: `g:${i},${j}`, x: left + j * w, y: top + i * CELL_H, w, h: CELL_H, label: r[j] ?? "", state: states.get(`${i},${j}`) ?? states.get(`r${i}`) ?? states.get(`c${j}`) ?? "", round: false });
    }
  });
  colLabels.forEach((c, j) => L.texts.push({ x: left + j * w + w / 2, y: top - 8, text: c, anchor: "middle", cls: "s-head" }));
  rowLabels.forEach((c, i) => L.texts.push({ x: left - 8, y: top + i * CELL_H + CELL_H / 2 + 4, text: c, anchor: "end", cls: "s-head" }));
}

function hash(spec: StructSpec, states: Map<string, State>, L: StructLayout) {
  const buckets = (Array.isArray(spec.buckets) ? spec.buckets : []).slice(0, 12).map((b) => (Array.isArray(b) ? b.slice(0, 6).map((v) => str(v)) : b === null || b === undefined ? [] : [str(b)]));
  const w = Math.max(56, ...buckets.flat().map((v) => textW(v) + 20));
  const iw = 34;
  const gap = 30;
  buckets.forEach((chain, i) => {
    const y = i * (CELL_H + 6);
    L.boxes.push({ key: `h:${i}`, x: 0, y, w: iw, h: CELL_H, label: String(i), state: states.get(String(i)) ?? "", round: false, sub: "index" });
    let prev = iw;
    chain.forEach((v, k) => {
      const x = iw + gap + k * (w + gap);
      L.boxes.push({ key: `h:${i},${k}:${v}`, x, y, w, h: CELL_H, label: v, state: states.get(`${i},${k}`) ?? "", round: true });
      L.links.push({ key: `hl:${i},${k}`, d: `M${prev} ${y + CELL_H / 2}H${x - 2}`, state: "", arrow: true });
      prev = x + w;
    });
    if (!chain.length) L.texts.push({ x: iw + 12, y: y + CELL_H / 2 + 4, text: "—", anchor: "start", cls: "s-null" });
  });
}

// ---------------------------------------------------------------- trees

const R = 21; // node radius

function tree(spec: StructSpec, states: Map<string, State>, notes: Map<string, string>, L: StructLayout) {
  const nodes = (Array.isArray(spec.nodes) ? spec.nodes : []).slice(0, MAX_NODES).filter((n) => n && typeof n === "object");
  const id = (n: StructNodeIn, i: number) => String(n.id ?? n.label ?? i);
  const ids = nodes.map(id);
  const byId = new Map(nodes.map((n, i) => [ids[i], n]));
  const kids = new Map<string, { id: string; side?: string }[]>();
  const roots: string[] = [];
  nodes.forEach((n, i) => {
    const p = n.parent === null || n.parent === undefined ? null : String(n.parent);
    if (p !== null && byId.has(p) && p !== ids[i]) kids.set(p, [...(kids.get(p) ?? []), { id: ids[i], side: n.side ? String(n.side).toLowerCase() : undefined }]);
    else roots.push(ids[i]);
  });
  const binary = nodes.some((n) => n.side);
  // In-order x positions (leaves get consecutive slots), depth for y.
  const pos = new Map<string, { x: number; d: number }>();
  let slot = 0;
  const seen = new Set<string>();
  const place = (nid: string, d: number): number => {
    if (seen.has(nid) || d > 12) return slot;
    seen.add(nid);
    const cs = kids.get(nid) ?? [];
    if (binary) {
      // in order: left subtree, me, right subtree, each node its own column
      const left = cs.find((c) => c.side?.startsWith("l"));
      const right = cs.find((c) => c.side?.startsWith("r")) ?? cs.find((c) => c !== left && !c.side);
      if (left) place(left.id, d + 1);
      const x = slot++;
      if (right) place(right.id, d + 1);
      pos.set(nid, { x, d });
      return x;
    }
    if (!cs.length) {
      const x = slot++;
      pos.set(nid, { x, d });
      return x;
    }
    const xs = cs.map((c) => place(c.id, d + 1));
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    pos.set(nid, { x, d });
    return x;
  };
  for (const r of roots) place(r, 0);
  const SX = 54;
  const SY = 72;
  const at = (nid: string) => {
    const p = pos.get(nid)!;
    return { cx: p.x * SX, cy: p.d * SY + R };
  };
  for (const [p, cs] of kids) {
    if (!pos.has(p)) continue;
    for (const c of cs) {
      if (!pos.has(c.id)) continue;
      const a = at(p);
      const b = at(c.id);
      L.links.push({ key: `e:${p}-${c.id}`, d: trimLine(a.cx, a.cy, b.cx, b.cy, R, R), state: states.get(`${p}-${c.id}`) ?? "", arrow: false });
    }
  }
  for (const nid of ids) {
    if (!pos.has(nid)) continue;
    const n = byId.get(nid)!;
    const { cx, cy } = at(nid);
    const label = str(n.label ?? nid);
    const w = Math.max(2 * R, textW(label) + 14);
    L.boxes.push({ key: `n:${nid}`, x: cx - w / 2, y: cy - R, w, h: 2 * R, label, state: states.get(nid) ?? "", round: true, note: notes.get(nid) ?? (n.note ? str(n.note) : undefined) });
  }
  const edgeStates = expandKeys(spec.edgeStates, false);
  for (const l of L.links) l.state = edgeStates.get(l.key.slice(2)) ?? l.state;
}

// ---------------------------------------------------------------- graphs

function graph(spec: StructSpec, states: Map<string, State>, notes: Map<string, string>, L: StructLayout) {
  const nodes = (Array.isArray(spec.nodes) ? spec.nodes : []).slice(0, MAX_NODES).filter((n) => n && typeof n === "object");
  const ids = nodes.map((n, i) => String(n.id ?? n.label ?? i));
  const edges = (Array.isArray(spec.edges) ? spec.edges : [])
    .slice(0, 80)
    .filter((e) => e && e.from !== undefined && e.to !== undefined)
    .map((e) => ({ ...e, from: String(e.from), to: String(e.to) }));
  // nodes named only in edges still appear
  for (const e of edges)
    for (const v of [e.from, e.to])
      if (!ids.includes(v) && ids.length < MAX_NODES) {
        ids.push(v);
        nodes.push({ id: v });
      }
  const directed = !!spec.directed || edges.some((e) => e.directed);
  const xy = new Map<string, [number, number]>();
  const given = nodes.every((n) => Array.isArray(n.pos) && n.pos.length === 2 && n.pos.every(Number.isFinite));
  if (given && nodes.length) {
    nodes.forEach((n, i) => xy.set(ids[i], [n.pos![0] * 70, -n.pos![1] * 70]));
  } else {
    // Layers by breadth-first distance from the start (or the first node):
    // a traversal reads left to right, an automaton flows from its start.
    const start = ids[nodes.findIndex((n) => n.start)] ?? ids[0];
    const adj = new Map<string, string[]>(ids.map((v) => [v, []]));
    for (const e of edges) {
      adj.get(e.from)?.push(e.to);
      if (!directed) adj.get(e.to)?.push(e.from);
    }
    const layer = new Map<string, number>();
    const order: string[] = [];
    const bfs = (s: string, base: number) => {
      layer.set(s, base);
      const q = [s];
      while (q.length) {
        const v = q.shift()!;
        order.push(v);
        for (const w of adj.get(v) ?? [])
          if (!layer.has(w)) {
            layer.set(w, layer.get(v)! + 1);
            q.push(w);
          }
      }
    };
    if (start !== undefined) bfs(start, 0);
    for (const v of ids) if (!layer.has(v)) bfs(v, 0);
    const cols = new Map<number, string[]>();
    for (const v of order) cols.set(layer.get(v)!, [...(cols.get(layer.get(v)!) ?? []), v]);
    const tallest = Math.max(1, ...[...cols.values()].map((c) => c.length));
    for (const [c, vs] of cols) vs.forEach((v, k) => xy.set(v, [c * 120, (k - (vs.length - 1) / 2) * 84 + ((tallest - 1) / 2) * 84]));
  }
  const edgeStates = expandKeys(spec.edgeStates, false);
  const pairs = new Set(edges.map((e) => `${e.from}>${e.to}`));
  const rOf = (v: string) => {
    const n = nodes[ids.indexOf(v)];
    return Math.max(R, textW(str(n?.label ?? v)) / 2 + 8);
  };
  for (const e of edges) {
    const a = xy.get(e.from);
    const b = xy.get(e.to);
    if (!a || !b) continue;
    const key = `${e.from}-${e.to}`;
    const st = edgeStates.get(key) ?? (!directed ? edgeStates.get(`${e.to}-${e.from}`) : undefined) ?? "";
    const text = e.label !== undefined ? str(e.label) : e.w !== undefined ? str(e.w) : "";
    if (e.from === e.to) {
      // a loop above the node
      const r = rOf(e.from);
      const [x, y] = a;
      L.links.push({ key: `e:${key}`, d: `M${x - 9} ${y - r + 2}C${x - 30} ${y - r - 44} ${x + 30} ${y - r - 44} ${x + 9} ${y - r + 2}`, state: st, arrow: directed, label: text ? { x, y: y - r - 38, text } : undefined });
      continue;
    }
    const bend = directed && pairs.has(`${e.to}>${e.from}`) ? 22 : 0;
    const { d, mx, my } = edgePath(a, b, rOf(e.from), rOf(e.to), bend);
    L.links.push({ key: `e:${key}`, d, state: st, arrow: directed, label: text ? { x: mx, y: my, text } : undefined });
  }
  ids.forEach((v, i) => {
    const n = nodes[i];
    const [x, y] = xy.get(v)!;
    const label = str(n.label ?? v);
    const r = rOf(v);
    L.boxes.push({ key: `n:${v}`, x: x - r, y: y - R, w: 2 * r, h: 2 * R, label, state: states.get(v) ?? "", round: true, accept: !!n.accept, note: notes.get(v) ?? (n.note ? str(n.note) : undefined) });
    if (n.start) L.links.push({ key: `start:${v}`, d: `M${x - r - 34} ${y}H${x - r - 3}`, state: "", arrow: true });
  });
}

function trimLine(x0: number, y0: number, x1: number, y1: number, r0: number, r1: number): string {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  return `M${(x0 + ux * r0).toFixed(1)} ${(y0 + uy * r0).toFixed(1)}L${(x1 - ux * r1).toFixed(1)} ${(y1 - uy * r1).toFixed(1)}`;
}

function edgePath(a: [number, number], b: [number, number], ra: number, rb: number, bend: number) {
  const [x0, y0] = a;
  const [x1, y1] = b;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len;
  const ny = dx / len;
  if (!bend) {
    const d = trimLine(x0, y0, x1, y1, ra, rb + 2);
    // the label sits beside the middle of the line, never on it
    return { d, mx: (x0 + x1) / 2 + nx * 12, my: (y0 + y1) / 2 + ny * 12 + 4 };
  }
  const cx = (x0 + x1) / 2 + nx * bend * 2;
  const cy = (y0 + y1) / 2 + ny * bend * 2;
  const s = trimLine(x0, y0, cx, cy, ra, 0).split("L")[0];
  const e = trimLine(cx, cy, x1, y1, 0, rb + 2).split("L")[1];
  return { d: `${s}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${e}`, mx: (x0 + x1) / 2 + nx * (bend + 12), my: (y0 + y1) / 2 + ny * (bend + 12) + 4 };
}

// ---------------------------------------------------------------- bounds

function normalise(L: StructLayout) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (ax: number, ay: number, bx: number, by: number) => {
    x0 = Math.min(x0, ax);
    y0 = Math.min(y0, ay);
    x1 = Math.max(x1, bx);
    y1 = Math.max(y1, by);
  };
  for (const b of L.boxes) grow(b.x, b.y - (b.note && b.round ? 18 : 0), b.x + b.w + (b.note && b.round ? textW(b.note, 11) : 0), b.y + b.h + (b.note && !b.round ? 20 : 0));
  for (const t of L.texts) {
    const w = textW(t.text, 12);
    const tx = t.anchor === "start" ? t.x : t.anchor === "end" ? t.x - w : t.x - w / 2;
    grow(tx, t.y - 12, tx + w, t.y + 4);
  }
  for (const p of L.pointers) grow(p.x - textW(p.name, 12) / 2 - 4, p.below ? p.y : p.y - 40, p.x + textW(p.name, 12) / 2 + 4, p.below ? p.y + 46 : p.y);
  for (const l of L.links) {
    const nums = l.d.match(/-?\d+(\.\d+)?/g)?.map(Number) ?? [];
    for (let i = 0; i + 1 < nums.length; i += 2) grow(nums[i], nums[i + 1], nums[i], nums[i + 1]);
    if (l.label) grow(l.label.x - textW(l.label.text, 12) / 2 - 6, l.label.y - 14, l.label.x + textW(l.label.text, 12) / 2 + 6, l.label.y + 6);
  }
  if (!Number.isFinite(x0)) {
    x0 = y0 = 0;
    x1 = y1 = 40;
  }
  const M = 10;
  const top = L.vars.length ? 34 : 0;
  const dx = M - x0;
  const dy = M + top - y0;
  for (const b of L.boxes) {
    b.x += dx;
    b.y += dy;
  }
  for (const t of L.texts) {
    t.x += dx;
    t.y += dy;
  }
  for (const p of L.pointers) {
    p.x += dx;
    p.y += dy;
  }
  for (const l of L.links) {
    l.d = shiftPath(l.d, dx, dy);
    if (l.label) {
      l.label.x += dx;
      l.label.y += dy;
    }
  }
  const varsW = L.vars.reduce((s, [k, v]) => s + textW(`${k} = ${v}`, 12) + 26, 0);
  L.W = Math.ceil(Math.max(x1 - x0 + 2 * M, varsW + 2 * M, 120));
  L.H = Math.ceil(y1 - y0 + 2 * M + top);
}

/** Shift every coordinate pair of a path made of M/L/H/V/C/Q commands. */
export function shiftPath(d: string, dx: number, dy: number): string {
  return d.replace(/([MLHVCQ])([^MLHVCQ]*)/g, (_, cmd: string, args: string) => {
    const n = args.trim() ? args.trim().split(/[\s,]+/).map(Number) : [];
    let out: number[];
    if (cmd === "H") out = n.map((v) => v + dx);
    else if (cmd === "V") out = n.map((v) => v + dy);
    else out = n.map((v, i) => (i % 2 === 0 ? v + dx : v + dy));
    return cmd + out.map((v) => +v.toFixed(1)).join(" ");
  });
}

export function describeStructure(spec: StructSpec): string {
  const k = kindOf(spec);
  const what =
    k === "grid"
      ? `${(spec.rows ?? []).length}x${Math.max(0, ...(spec.rows ?? []).map((r) => (Array.isArray(r) ? r.length : 1)))} grid`
      : k === "tree" || k === "graph"
        ? `${k} of ${(spec.nodes ?? []).map((n) => n?.label ?? n?.id).join(", ")}`
        : k === "hash"
          ? `hash table with ${(spec.buckets ?? []).length} buckets`
          : `${k} [${(spec.cells ?? []).map((v) => str(v)).join(", ")}]`;
  const ptr = Object.entries(spec.pointers ?? {})
    .map(([n, i]) => `${n}=${i}`)
    .join(" ");
  return `${spec.text ? `"${spec.text}" ` : ""}${what}${ptr ? ` (${ptr})` : ""}`;
}

/**
 * A tree or graph sent again: nodes and edges with a known id change, new ones
 * join, and "remove" takes some away. Sending only the nodes that change (a
 * leaf turning green) keeps the rest of the tree; sending every node again is
 * a full update in the new order.
 */
export function mergeStructureParts(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const gone = new Set((Array.isArray(b.remove) ? b.remove : []).map(String));
  type Part = Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter((x): x is Part => !!x && typeof x === "object") : []);
  const nodeKey = (n: Part) => String(n.id ?? n.label ?? "");
  const edgeKey = (e: Part) => `${String(e.from ?? "")}-${String(e.to ?? "")}`;
  const join = (old: Part[], add: Part[], key: (x: Part) => string) => {
    const kept = old.filter((x) => !gone.has(key(x)));
    // every old one sent again: the new list as it is
    if (add.length && kept.length && kept.every((x) => add.some((y) => key(y) === key(x)))) {
      return add.map((y) => ({ ...(kept.find((x) => key(x) === key(y)) ?? {}), ...y }));
    }
    const res = kept.slice();
    for (const y of add) {
      const at = res.findIndex((x) => key(x) === key(y));
      if (at >= 0) res[at] = { ...res[at], ...y };
      else res.push(y);
    }
    return res;
  };
  if (Array.isArray(a.nodes) && Array.isArray(b.nodes)) out.nodes = join(list(a.nodes), list(b.nodes), nodeKey);
  else if (Array.isArray(a.nodes) && gone.size) out.nodes = list(a.nodes).filter((n) => !gone.has(nodeKey(n)));
  if (Array.isArray(a.edges) || Array.isArray(b.edges)) {
    const edges = Array.isArray(b.edges) && Array.isArray(a.edges) ? join(list(a.edges), list(b.edges), edgeKey) : list(b.edges ?? a.edges).filter((e) => !gone.has(edgeKey(e)));
    // edges to removed nodes go with them
    out.edges = edges.filter((e) => !gone.has(String(e.from)) && !gone.has(String(e.to)));
  }
  out.remove = undefined;
  return out;
}
