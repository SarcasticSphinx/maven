// Tests for the board's teaching widgets (runs in Node, no DOM):
//   esbuild src/dev/widgets.test.ts --bundle --platform=node --format=esm --outfile=/tmp/widgets-test.mjs && node /tmp/widgets-test.mjs [fuzz-count]
// * structures: arrays keep a value's key when it moves (so swaps slide),
//   ranges of states, pointers, stacks, grids, hash chains, binary trees in
//   order, graphs and automata; every coordinate finite and inside the box.
// * geometry: a 3-4-5 triangle keeps its proportions and right angle, labels
//   sit outside, unknown points are reported instead of drawn.
// * several-variable formulas: surfaces and curves use the safe parser.
// * fuzz: random structures never throw or produce NaN.

import { compileVars, FormulaError } from "../board/plot";
import { airfoilPts, layoutDiagram, mergeDiagram, type DiaLayout, type DiaSpec } from "../board/widgets/diagram";
import { layoutGeometry } from "../board/widgets/geometry";
import { atFrame, kindOf, layoutStructure, mergeStructureParts, shiftPath, type StructLayout, type StructSpec } from "../board/widgets/structure";

const proc = (globalThis as unknown as { process: { argv: string[]; exit: (c: number) => never } }).process;
let failed = 0;
let passed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  }
}

function sane(name: string, L: StructLayout) {
  const nums: number[] = [L.W, L.H];
  for (const b of L.boxes) nums.push(b.x, b.y, b.w, b.h);
  for (const p of L.pointers) nums.push(p.x, p.y);
  for (const t of L.texts) nums.push(t.x, t.y);
  for (const l of L.links) nums.push(...(l.d.match(/-?\d+(\.\d+)?/g) ?? []).map(Number));
  check(`${name}: finite`, nums.every(Number.isFinite), nums.find((n) => !Number.isFinite(n)));
  check(`${name}: boxes inside`, L.boxes.every((b) => b.x >= 0 && b.y >= 0 && b.x + b.w <= L.W + 0.5 && b.y + b.h <= L.H + 0.5), L.boxes.find((b) => b.x < 0 || b.y < 0 || b.x + b.w > L.W || b.y + b.h > L.H));
  check(`${name}: unique keys`, new Set(L.boxes.map((b) => b.key)).size === L.boxes.length);
}

// ---------------------------------------------------------------- tree updates

{
  // A decision tree, then an update naming only the leaves that change: the
  // questions, the links and the labels all stay.
  const tree = { nodes: [
    { id: "root", label: "Sunny?" }, { id: "hum", label: "Humid?", parent: "root" }, { id: "wind", label: "Windy?", parent: "root" },
    { id: "hy", label: "No", parent: "hum" }, { id: "hn", label: "Play", parent: "hum" }, { id: "wy", label: "No", parent: "wind" }, { id: "wn", label: "Play", parent: "wind" },
  ] };
  const upd = { nodes: [{ id: "hn", state: "found" }, { id: "wn", state: "found" }] };
  const m = mergeStructureParts(tree, upd) as { nodes: { id: string; label?: string; parent?: string; state?: string }[] };
  check("partial tree update keeps every node", m.nodes.length === 7, m.nodes.map((n) => n.id));
  check("and their labels and parents", m.nodes.find((n) => n.id === "hn")?.label === "Play" && m.nodes.find((n) => n.id === "hn")?.parent === "hum");
  check("and sets the new state", m.nodes.find((n) => n.id === "wn")?.state === "found");
  const L = layoutStructure({ kind: "tree", ...tree, ...m } as unknown as StructSpec);
  sane("merged tree", L);
  const grown = mergeStructureParts(tree, { nodes: [{ id: "x", label: "Mild?", parent: "wind" }] }) as { nodes: unknown[] };
  check("a new node joins the tree", grown.nodes.length === 8);
  const full = mergeStructureParts(tree, { nodes: tree.nodes.slice().reverse() }) as { nodes: { id: string }[] };
  check("every node sent again is a full update", full.nodes.length === 7 && full.nodes[0].id === "wn");
  const cut = mergeStructureParts({ nodes: [{ id: "A" }, { id: "B" }], edges: [{ from: "A", to: "B" }] }, { remove: ["B"] }) as { nodes: unknown[]; edges: unknown[] };
  check("remove takes a node and its edges away", cut.nodes.length === 1 && cut.edges.length === 0);
  const g = mergeStructureParts({ nodes: [{ id: "A" }], edges: [{ from: "A", to: "B", w: 1 }] }, { edges: [{ from: "A", to: "B", w: 5 }] }) as { edges: { w: number }[] };
  check("an edge sent again changes", g.edges.length === 1 && g.edges[0].w === 5);
}

// ---------------------------------------------------------------- arrays
{
  const a = layoutStructure({ kind: "array", cells: [5, 2, 9], pointers: { i: 0, j: 1 }, states: { "0-1": "swap" } });
  sane("array", a);
  check("array: 3 cells", a.boxes.length === 3);
  check("array: range states", a.boxes[0].state === "swap" && a.boxes[1].state === "swap" && a.boxes[2].state === "");
  check("array: two pointers", a.pointers.length === 2);
  check("array: index labels", a.texts.filter((t) => t.cls === "s-index").length === 3);
  const b = layoutStructure({ kind: "array", cells: [2, 5, 9] });
  const xOf = (L: StructLayout, key: string) => L.boxes.find((x) => x.key === key)!.x;
  check("array: swapped values keep their keys and trade places", xOf(a, "c:5#0") === xOf(b, "c:2#0") && xOf(a, "c:2#0") === xOf(b, "c:5#0"));
  const dup = layoutStructure({ cells: [1, 1, 1] });
  check("array: duplicate values get distinct keys", new Set(dup.boxes.map((x) => x.key)).size === 3);
  check("kind: default array", kindOf({ cells: [1] }) === "array");
  check("kind: aliases", kindOf({ kind: "BST" }) === "tree" && kindOf({ kind: "dfa" }) === "graph" && kindOf({ kind: "DP" }) === "grid");
  check("states: aliases", layoutStructure({ cells: [1], states: { "0": "visited" } }).boxes[0].state === "done");
  check("states: unknown ignored", layoutStructure({ cells: [1], states: { "0": "sparkly" } }).boxes[0].state === "");
  const L = layoutStructure({ kind: "list", cells: ["a", "b"] });
  sane("list", L);
  check("list: arrows and null", L.links.length === 2 && L.texts.some((t) => t.text === "null"));
  const v = layoutStructure({ cells: [1, 2], vars: { sum: 3 } });
  check("vars: shown", v.vars.length === 1 && v.vars[0][1] === "3");
}
// ---------------------------------------------------------------- stack, queue, grid, hash
{
  const s = layoutStructure({ kind: "stack", cells: ["main", "f(3)", "f(2)"], pointers: { sp: 2 } });
  sane("stack", s);
  check("stack: top is highest", s.boxes[2].y < s.boxes[0].y);
  const q = layoutStructure({ kind: "queue", cells: ["A", "B"] });
  sane("queue", q);
  check("queue: front/back", q.texts.some((t) => t.text === "front") && q.texts.some((t) => t.text === "back"));
  const g = layoutStructure({ kind: "grid", rows: [[0, 1], [1, 2]], colLabels: ["", "a"], rowLabels: ["", "b"], states: { "1,1": "found" } });
  sane("grid", g);
  check("grid: 4 cells", g.boxes.length === 4);
  check("grid: zero and first-column values kept", g.boxes.find((b) => b.key === "g:0,0")!.label === "0" && g.boxes.find((b) => b.key === "g:1,0")!.label === "1");
  check("grid: r,c state", g.boxes.find((b) => b.key === "g:1,1")!.state === "found");
  const h = layoutStructure({ kind: "hash", buckets: [["ana"], [], ["bo", "cy"]] });
  sane("hash", h);
  check("hash: 3 index + 3 entries", h.boxes.length === 6);
  check("hash: chain arrows", h.links.length === 3);
}
// ---------------------------------------------------------------- trees
{
  const t = layoutStructure({
    kind: "tree",
    nodes: [{ id: 8 }, { id: 3, parent: 8, side: "left" }, { id: 10, parent: 8, side: "right" }, { id: 1, parent: 3, side: "left" }, { id: 6, parent: 3, side: "right" }, { id: 14, parent: 10, side: "right" }],
    states: { "6": "found" },
  });
  sane("bst", t);
  const cx = (id: string) => {
    const b = t.boxes.find((x) => x.key === `n:${id}`)!;
    return b.x + b.w / 2;
  };
  const cy = (id: string) => t.boxes.find((x) => x.key === `n:${id}`)!.y;
  check("bst: in-order left to right", cx("1") < cx("3") && cx("3") < cx("6") && cx("6") < cx("8") && cx("8") < cx("10") && cx("10") < cx("14"));
  check("bst: depth goes down", cy("8") < cy("3") && cy("3") < cy("1"));
  check("bst: 5 edges", t.links.length === 5);
  check("bst: state", t.boxes.find((x) => x.key === "n:6")!.state === "found");
  const t2 = layoutStructure({ kind: "tree", nodes: [{ id: 8 }, { id: 3, parent: 8, side: "left" }], edgeStates: { "8-3": "active" } });
  check("tree: numeric edge keys are edges, not ranges", t2.links[0].state === "active");
  const g = layoutStructure({ kind: "tree", nodes: [{ id: "r" }, { id: "a", parent: "r" }, { id: "b", parent: "r" }, { id: "c", parent: "r" }] });
  sane("general tree", g);
  const loop = layoutStructure({ kind: "tree", nodes: [{ id: "a", parent: "b" }, { id: "b", parent: "a" }] });
  sane("tree with a cycle", loop);
}
// ---------------------------------------------------------------- graphs
{
  const g = layoutStructure({
    kind: "graph",
    nodes: [{ id: "A" }, { id: "B" }, { id: "C" }, { id: "D" }],
    edges: [{ from: "A", to: "B", w: 4 }, { from: "A", to: "C", w: 1 }, { from: "C", to: "B", w: 2 }, { from: "B", to: "D", w: 5 }],
    states: { A: "done", C: "active" },
    edgeStates: { "A-C": "active" },
  });
  sane("graph", g);
  check("graph: 4 nodes 4 edges", g.boxes.length === 4 && g.links.length === 4);
  check("graph: weights", g.links.filter((l) => l.label).length === 4);
  check("graph: undirected edge state either way", g.links.find((l) => l.key === "e:A-C")!.state === "active");
  const ax = g.boxes.find((b) => b.key === "n:A")!.x;
  const dx = g.boxes.find((b) => b.key === "n:D")!.x;
  check("graph: BFS layers left to right", ax < dx);
  const dfa = layoutStructure({
    kind: "dfa",
    directed: true,
    nodes: [{ id: "q0", start: true }, { id: "q1", accept: true }],
    edges: [{ from: "q0", to: "q1", label: "1" }, { from: "q1", to: "q0", label: "0" }, { from: "q0", to: "q0", label: "0" }],
  });
  sane("dfa", dfa);
  check("dfa: accept ring", dfa.boxes.find((b) => b.key === "n:q1")!.accept === true);
  check("dfa: start arrow", dfa.links.some((l) => l.key === "start:q0"));
  check("dfa: two-way edges bend", dfa.links.filter((l) => l.d.includes("Q")).length === 2);
  check("dfa: self loop", dfa.links.some((l) => l.key === "e:q0-q0" && l.d.includes("C")));
  const implicit = layoutStructure({ kind: "graph", edges: [{ from: 1, to: 2 }] });
  check("graph: nodes from edges", implicit.boxes.length === 2);
  sane("graph from edges", implicit);
}
// ---------------------------------------------------------------- frames
{
  const spec: StructSpec = { cells: [3, 1, 2], frames: [{ cells: [1, 3, 2] }, { cells: [1, 2, 3], states: { "0-2": "done" } }] };
  check("frames: first", JSON.stringify(atFrame(spec, 0).cells) === "[1,3,2]");
  check("frames: last carries states", atFrame(spec, 1).states?.["0-2"] === "done");
  check("frames: beyond", JSON.stringify(atFrame(spec, 9).cells) === "[1,2,3]");
}
// ---------------------------------------------------------------- paths
check("shiftPath", shiftPath("M0 0L10 5H20V30Q1 2 3 4", 1, 2) === "M1 2L11 7H21V32Q2 4 4 6", shiftPath("M0 0L10 5H20V30Q1 2 3 4", 1, 2));

// ---------------------------------------------------------------- geometry
{
  const G = layoutGeometry({
    points: { A: [0, 0], B: [4, 0], C: [4, 3] },
    shapes: [{ poly: ["A", "B", "C"] }, { seg: ["A", "C"], label: "5" }, { angle: ["A", "B", "C"], right: true }, { angle: ["C", "A", "B"], label: "θ" }, { seg: ["A", "Z"] }],
  });
  check("geometry: drew", G.parts.length >= 4 + 3);
  check("geometry: unknown point reported", G.errors.some((e) => e.includes("unknown point")));
  const dot = (n: string) => G.parts.find((p) => p.key === `p:${n}`)!.dot!;
  const [a, b, c] = ["A", "B", "C"].map(dot);
  const ab = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
  check("geometry: true proportions", Math.abs(ab / bc - 4 / 3) < 0.02, [ab, bc]);
  check("geometry: y up", c[1] < b[1]);
  check("geometry: inside", [a, b, c].every(([x, y]) => x > 0 && y > 0 && x < G.W && y < G.H));
  const circ = layoutGeometry({ points: { O: [0, 0], P: [2, 0] }, shapes: [{ circle: "O", through: "P" }, { axes: true }, { fn: "x^2/4" }] });
  check("geometry: circle, axes, fn", circ.errors.length === 0 && circ.parts.length > 5, circ.errors);
  const live = layoutGeometry({ points: { A: [0, 0], C: ["4", "t"] }, params: { t: 2 }, shapes: [{ seg: ["A", "C"] }] });
  check("geometry: points from params", live.errors.length === 0 && live.parts.some((p) => p.key === "p:C"));
}

// ---------------------------------------------------------------- several variables
{
  const f = compileVars("x^2 - y^2", ["x", "y"]);
  check("surface: saddle", f(2, 1) === 3 && f(0, 2) === -4);
  const g = compileVars("a*sin(t)", ["t"], { a: 2 });
  check("curve: params", Math.abs(g(Math.PI / 2) - 2) < 1e-12);
  let refused = "";
  try {
    compileVars("x + z", ["x", "y"]);
  } catch (e) {
    refused = e instanceof FormulaError ? e.message : "";
  }
  check("surface: unknown names refused", refused.includes('"z"'), refused);
  try {
    compileVars("constructor.constructor('x')()", ["x"]);
    check("surface: code refused", false);
  } catch {
    check("surface: code refused", true);
  }
}

// ---------------------------------------------------------------- fuzz
{
  const n = Number(proc.argv[2] ?? 500);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const junk = () => pick<unknown>([1, -3, "abc", "", null, undefined, { a: 1 }, [1], 1e9, "a very long value indeed", NaN]);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const k = Math.floor(rnd() * 12);
    const ids = Array.from({ length: k }, (_, j) => pick([String(j), j, junk()]));
    const spec = {
      kind: pick(["array", "stack", "queue", "list", "grid", "hash", "tree", "graph", "dfa", "weird", undefined]),
      cells: Array.from({ length: k }, junk),
      rows: Array.from({ length: k % 5 }, () => Array.from({ length: k % 4 }, junk)),
      buckets: Array.from({ length: k % 4 }, () => (rnd() < 0.3 ? junk() : Array.from({ length: k % 3 }, junk))),
      nodes: ids.map((id, j) => ({ id, parent: j ? pick([ids[Math.floor(rnd() * j)], junk()]) : null, side: pick(["left", "right", undefined, "x"]), start: rnd() < 0.2, accept: rnd() < 0.2 })),
      edges: Array.from({ length: k }, () => ({ from: pick(ids), to: pick(ids), w: junk() })),
      pointers: { i: Math.floor(rnd() * 14) - 2, j: junk() },
      states: { "0-3": "active", "1": "bad", [String(junk())]: "done" },
      directed: rnd() < 0.5,
    } as unknown as StructSpec;
    try {
      const L = layoutStructure(spec);
      const nums = [L.W, L.H, ...L.boxes.flatMap((b) => [b.x, b.y, b.w, b.h]), ...L.links.flatMap((l) => (l.d.match(/-?\d+(\.\d+)?|NaN|Infinity/g) ?? []).map(Number))];
      if (!nums.every(Number.isFinite)) bad++;
    } catch (e) {
      bad++;
      if (bad < 3) console.log("fuzz threw", e, JSON.stringify(spec).slice(0, 300));
    }
  }
  check(`fuzz: ${n} random structures`, bad === 0, bad);
}


// ---------------------------------------------------------------- diagrams
{
  const boxOverlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const saneD = (name: string, D: DiaLayout) => {
    const nums = [D.W, D.H, ...D.shapes.flatMap((s) => [s.cx, s.cy, ...(s.d.match(/-?\d+(\.\d+)?|NaN|Infinity/g) ?? []).map(Number)]), ...D.arrows.flatMap((a) => [a.x0, a.y0, a.x1, a.y1]), ...D.labels.flatMap((l) => [l.box.x, l.box.y, l.box.w, l.box.h])];
    check(`${name}: finite`, nums.every(Number.isFinite));
    // every label fully inside the drawing's own box: nothing is ever cut off at its edge
    check(`${name}: labels inside`, D.labels.every((l) => l.box.x >= 0 && l.box.y >= 0 && l.box.x + l.box.w <= D.W + 0.5 && l.box.y + l.box.h <= D.H + 0.5), D.labels.map((l) => l.box));
    check(`${name}: arrows inside`, D.arrows.every((a) => [a.x0, a.x1].every((x) => x >= 0 && x <= D.W) && [a.y0, a.y1].every((y) => y >= 0 && y <= D.H)));
    let ov = 0;
    for (let i = 0; i < D.labels.length; i++) for (let j = i + 1; j < D.labels.length; j++) if (boxOverlap(D.labels[i].box, D.labels[j].box) > 1) ov++;
    check(`${name}: labels never overlap`, ov === 0, ov);
  };
  const engine: DiaSpec = {
    text: "Inside a turbofan",
    view: [0, -2, 12, 2],
    parts: [
      { id: "case", shape: "poly", smooth: true, pts: [[0.4, 1.6], [3, 1.5], [9, 1.1], [11.4, 0.8], [11.4, -0.8], [9, -1.1], [3, -1.5], [0.4, -1.6]], fill: false, label: "casing" },
      { id: "fan", shape: "rect", at: [1.2, 0], size: [0.35, 3], color: "blue", label: "fan" },
      { id: "comp", shape: "poly", pts: [[2.5, 1], [5, 0.6], [5, -0.6], [2.5, -1]], color: "cyan", hatch: true, label: "compressor" },
      { id: "burn", shape: "ellipse", at: [6.2, 0], size: [1.8, 1], color: "orange", state: "hot", label: "combustor" },
      { id: "turb", shape: "rect", at: [8, 0], size: [0.8, 1.4], color: "violet", label: "turbine" },
      { id: "shaft", shape: "line", pts: [[1.2, 0], [8.6, 0]], width: 4, label: "shaft" },
    ],
    flows: [
      { id: "cold", pts: [[-1.5, 1], [0.5, 1], [3, 0.7], [5, 0.45]], label: "air in", color: "blue" },
      { id: "hot", pts: [[7.2, 0.3], [9.5, 0.3], [13, 0.3]], label: "hot jet out", color: "red", speed: 2.5 },
    ],
    forces: [{ id: "thrust", at: "case", dir: "left", len: 3, label: "thrust", color: "green" }],
  };
  const E = layoutDiagram(engine);
  saneD("engine", E);
  check("engine: every part drawn", E.shapes.length === 6, E.errors);
  check("engine: every name placed", E.labels.length === 6 + 2 + 1, E.labels.map((l) => l.text));
  check("engine: wider than tall (true proportions)", E.W > E.H * 1.6, [E.W, E.H]);
  check("engine: no errors", E.errors.length === 0, E.errors);
  // the thrust arrow points left on screen
  const th = E.arrows[0];
  check("force points left", th.x1 < th.x0 && Math.abs(th.y1 - th.y0) < 1, th);
  // part labels sit off the filled shapes they don't belong to
  const fan = E.labels.find((l) => l.text === "compressor")!;
  check("callouts carry leader lines", !!fan.leader);

  // a wing: lift up, weight down, equal and opposite
  const W = layoutDiagram({
    view: [-6, -3, 8, 3],
    parts: [{ id: "wing", shape: "airfoil", at: [0, 0], chord: 4, camber: 0.05, angle: 4, label: "wing" }],
    forces: [
      { id: "lift", at: "wing", dir: "up", len: 2.4, label: "lift" },
      { id: "weight", at: "wing", dir: "down", len: 2.4, label: "weight" },
      { id: "thrust", at: [-2.3, 0.1], dir: "left", len: 1.8, label: "thrust" },
      { id: "drag", at: [2.3, -0.2], dir: 0, len: 1.8, label: "drag" },
    ],
    flows: [{ id: "top", pts: [[-6, 0.9], [-2.6, 0.75], [1, 0.5], [6, -0.7]], label: "fast air, low pressure" }],
  });
  saneD("wing", W);
  const [lift, weight] = W.arrows;
  check("lift up, weight down", lift.y1 < lift.y0 && weight.y1 > weight.y0, [lift, weight]);
  check("lift and weight the same length", Math.abs(Math.abs(lift.y1 - lift.y0) - Math.abs(weight.y1 - weight.y0)) < 0.5);
  // the airfoil: thin, the nose (left) rises with angle of attack
  const af = airfoilPts([0, 0], 4, 0.12, 0.04, 6, false);
  const xs = af.map((p) => p[0]);
  check("airfoil spans its chord", Math.abs(Math.max(...xs) - Math.min(...xs) - 4) < 0.1, [Math.min(...xs), Math.max(...xs)]);
  const nose = af.reduce((a, b) => (b[0] < a[0] ? b : a));
  const tail = af.reduce((a, b) => (b[0] > a[0] ? b : a));
  check("airfoil nose up", nose[1] > tail[1], [nose, tail]);

  // growing it: the same id changes a part, new ones join, remove takes away
  const m = mergeDiagram(engine as Record<string, unknown>, { parts: [{ id: "burn", state: "ok" }, { id: "nozzle", shape: "poly", pts: [[9, 0.8], [11, 0.5], [11, -0.5], [9, -0.8]] }], remove: ["shaft"] });
  const ps = m.parts as { id: string; state?: string }[];
  check("merge: part changed in place", ps.find((p) => p.id === "burn")?.state === "ok" && ps.length === 6, ps.map((p) => p.id));
  check("merge: removed part gone", !ps.some((p) => p.id === "shaft"));

  // junk never throws or makes NaN
  const junkD = [{}, { parts: "x" }, { parts: [{ shape: "rect" }, { shape: "poly", pts: [[1, 1]] }, null, 3] }, { forces: [{ at: "nope", dir: "sideways" }] }, { flows: [{ pts: [[0, 0]] }] }, { parts: [{ shape: "circle", at: [0, 0], r: 0 }], view: [1, 1, 1, 1] }, { parts: [{ shape: "text", at: [0, 0], text: "hello" }] }];
  for (const j of junkD) {
    try {
      const D = layoutDiagram(j as DiaSpec);
      saneD(`junk ${JSON.stringify(j).slice(0, 40)}`, D);
    } catch (e) {
      check(`junk ${JSON.stringify(j).slice(0, 40)} threw`, false, String(e));
    }
  }
}

console.log(`${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
