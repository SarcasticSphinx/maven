// Tests for the board's real plots (runs in Node, no DOM):
//   esbuild src/dev/plot.test.ts --bundle --platform=node --format=esm --outfile=/tmp/plot-test.mjs && node /tmp/plot-test.mjs [fuzz-count]
// * formulas: arithmetic and precedence, implicit multiplication, functions,
//   params and the axis variable; anything that is not maths is refused with
//   a plain reason (no eval, no new Function).
// * ticks: round steps, log decades, short labels.
// * plots: an AM wave, a spectrum, a log-axis filter curve, the older
//   hand-typed form, broken formulas, asymptotes, reference marks; every
//   coordinate finite and on the canvas, curve names apart.
// * fuzz: thousands of random formulas and ranges never throw and never
//   produce a NaN coordinate.

import { FormulaError, PLOT_H, PLOT_W, buildPlot, compile, describeGraph, fmtTick, labelBox, linearTicks, logTicks, overlaps, type GraphSpec, type PlotModel } from "../board/plot";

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
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps * Math.max(1, Math.abs(b));
const value = (src: string, x = 0, params: Record<string, number> = {}, xVar?: string) => compile(src, params, xVar)(x);
function refuses(src: string, params: Record<string, number> = {}): string {
  try {
    compile(src, params);
    return "";
  } catch (e) {
    return e instanceof FormulaError ? e.message : `not a FormulaError: ${e}`;
  }
}

// ---------------------------------------------------------------- formulas
const cases: [string, number, number?, Record<string, number>?][] = [
  ["2+3*4", 14],
  ["2^3^2", 512],
  ["-2^2", -4],
  ["(1+2)*3", 9],
  ["2pi", 2 * Math.PI],
  ["3(t+1)", 6, 1],
  ["sin(pi/2)", 1],
  ["max(1, 5, 3)", 5],
  ["2**3", 8],
  ["1e-3*1000", 1],
  ["−3", -3],
  ["2×3", 6],
  ["e^1", Math.E],
  ["sqrt(16)", 4],
  ["log10(1000)", 3],
  ["ln(e)", 1],
  ["step(-1) + step(0)", 1],
  ["sinc(0)", 1],
  ["mod(-1, 3)", 2],
  ["10 cos(π t)", -10, 1],
  ["(1+m*cos(2*pi*t))*cos(2*pi*10*t)", -1, 0.25, { m: 0.5 }],
  ["-10*log10(1+(f/fc)^2)", -10 * Math.log10(2), 1000, { fc: 1000 }],
  ["2 t - 1", 5, 3],
  ["a*b", 6, 0, { a: 2, b: 3 }],
];
for (const [src, want, x = 0, params = {}] of cases) {
  let got = NaN;
  try {
    got = value(src, x, params);
  } catch (e) {
    check(`formula ${src}`, false, String(e));
    continue;
  }
  check(`formula ${src}`, near(got, want), { got, want });
}
check("explicit axis variable", near(value("a*f", 3, { a: 2 }, "f"), 6));
check("params win over the variable", near(value("v*t", 4, { v: 2 }), 8));

for (const bad of ["x.y", "a[0]", "x;y", "`1`", "'1'", "x = 1", "", "(1+2", "sin t", "sin()", "pow(2)", "a*t", "1 +", "*2", "1 2 3 ,"]) {
  check(`refuses ${JSON.stringify(bad)}`, refuses(bad) !== "", refuses(bad));
}
check("refuses very long formulas", refuses("1+".repeat(300) + "1").includes("longer"));
check("refuses deep nesting", refuses("(".repeat(100) + "1" + ")".repeat(100)).includes("deeply"));
check("unknown names are named", refuses("a*b*t").includes('"a"'));
// Object-prototype names are just names, never anything executable.
check("constructor is a plain variable", near(value("2*constructor", 3), 6));
check("__proto__ is a plain variable", near(value("__proto__+1", 1), 2));

// ---------------------------------------------------------------- ticks
check("ticks 0..2", JSON.stringify(linearTicks(0, 2, 5)) === JSON.stringify([0, 0.5, 1, 1.5, 2]), linearTicks(0, 2, 5));
check("ticks -1.5..1.5", JSON.stringify(linearTicks(-1.5, 1.5, 4)) === JSON.stringify([-1, 0, 1]), linearTicks(-1.5, 1.5, 4));
check("ticks without float noise", linearTicks(0, 0.3, 3).every((v) => String(v).length <= 4), linearTicks(0, 0.3, 3));
check("log decades", JSON.stringify(logTicks(10, 1e5)) === JSON.stringify([10, 100, 1000, 10000, 100000]), logTicks(10, 1e5));
check("short log range gets 2s and 5s", JSON.stringify(logTicks(2, 30)) === JSON.stringify([2, 5, 10, 20]), logTicks(2, 30));
check("tick 0.5", fmtTick(0.5, 0.5) === "0.5");
check("tick 2 (no trailing .0)", fmtTick(2, 0.5) === "2");
check("negative tick uses a real minus", fmtTick(-1, 1) === "−1");
check("big tick", fmtTick(1e6, 1e5) === "1e6", fmtTick(1e6, 1e5));
check("small tick", fmtTick(2.5e-4, 1e-4) === "2.5e-4", fmtTick(2.5e-4, 1e-4));

// ---------------------------------------------------------------- plots
function coords(d: string): number[] {
  return (d.match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g) ?? []).map(Number);
}
function sane(m: PlotModel, name: string) {
  const nums = [
    ...m.series.flatMap((s) => [...coords(s.d), ...s.dots.flat(), ...(s.label ? [s.label.x, s.label.y] : [])]),
    ...m.marks.flatMap((k) => [...coords(k.d), ...(k.label ? [k.label.x, k.label.y] : [])]),
    ...m.xTicks.map((t) => t.at),
    ...m.yTicks.map((t) => t.at),
    m.box.x0,
    m.box.x1,
    m.box.y0,
    m.box.y1,
  ];
  check(`${name}: every coordinate finite`, nums.every(Number.isFinite), nums.find((v) => !Number.isFinite(v)));
  check(`${name}: everything on the canvas`, nums.every((v) => v >= -2 && v <= Math.max(m.W, m.H) + 2), nums.filter((v) => v < -2 || v > Math.max(m.W, m.H) + 2).slice(0, 4));
  check(`${name}: ticks inside the plot`, m.xTicks.every((t) => t.at >= m.box.x0 - 0.5 && t.at <= m.box.x1 + 0.5) && m.yTicks.every((t) => t.at >= m.box.y0 - 0.5 && t.at <= m.box.y1 + 0.5));
  const boxes = [...m.series.filter((s) => s.label).map((s) => labelBox(s.label!)), ...m.marks.filter((k) => k.label).map((k) => labelBox(k.label!))];
  const clash = boxes.some((a, i) => boxes.some((b, j) => j > i && overlaps(a, b)));
  check(`${name}: curve and mark names never overlap`, !clash, boxes);
}

const am: GraphSpec = {
  text: "the envelope follows the message",
  axes: { x: { label: "time t", unit: "ms", from: 0, to: 2 }, y: { label: "voltage", unit: "V" } },
  params: { m: 0.5 },
  series: [
    { name: "message", expr: "m*cos(2*pi*t)", color: "blue" },
    { name: "AM wave", expr: "(1+m*cos(2*pi*t))*cos(2*pi*10*t)", color: "red" },
  ],
  marks: [{ x: 1, label: "one message cycle" }],
};
const m1 = buildPlot(am);
sane(m1, "AM");
check("AM: no errors", m1.errors.length === 0, m1.errors);
check("AM: both curves drawn", m1.series.length === 2 && m1.series.every((s) => s.d.length > 100));
check("AM: titles with units", m1.xTitle === "time t (ms)" && m1.yTitle === "voltage (V)", [m1.xTitle, m1.yTitle]);
check("AM: zero line", m1.zeroY !== null);
check("AM: y range holds 1.5 V peaks", m1.yTicks[0].v <= -1.5 && m1.yTicks[m1.yTicks.length - 1].v >= 1.5, m1.yTicks.map((t) => t.v));
check("AM: mark drawn and labelled", m1.marks.length === 1 && m1.marks[0].label?.text === "one message cycle");
check("AM: plot size", m1.W === PLOT_W && m1.H === PLOT_H);

const spectrum = buildPlot({
  axes: { x: { label: "frequency", unit: "kHz", from: 8, to: 12 }, y: { label: "amplitude", unit: "V" } },
  series: [{ name: "AM spectrum", points: [[9, 0.25], [10, 1], [11, 0.25]], style: "stems" }],
});
sane(spectrum, "spectrum");
check("spectrum: three spikes", (spectrum.series[0].d.match(/M/g) ?? []).length === 3, spectrum.series[0].d);
check("spectrum: baseline at 0", spectrum.yTicks[0].v === 0, spectrum.yTicks.map((t) => t.v));
check("spectrum: label on the tallest spike", spectrum.series[0].label !== undefined);

const bode = buildPlot({
  axes: { x: { label: "frequency f", unit: "Hz", from: 10, to: 1e5, log: true }, y: { label: "gain", unit: "dB" } },
  params: { fc: 1000 },
  series: [{ name: "RC low-pass", expr: "-10*log10(1+(f/fc)^2)" }],
  marks: [{ x: 1000, label: "fc: −3 dB" }],
});
sane(bode, "Bode");
check("Bode: decade ticks", JSON.stringify(bode.xTicks.map((t) => t.v)) === JSON.stringify([10, 100, 1000, 10000, 100000]), bode.xTicks.map((t) => t.v));
check("Bode: -40 dB reached", bode.yTicks[0].v <= -40, bode.yTicks.map((t) => t.v));

const legacy = buildPlot({ text: "message: slow wave", points: [[0, 0], [1, 1], [2, 0], [3, -1], [4, 0], [5, 1], [6, 0], [7, -1], [8, 0]] });
sane(legacy, "older graph");
check("older graph: smooth curve with its dots", legacy.series[0].d.includes("C") && legacy.series[0].dots.length === 9);
check("older graph: tick numbers but no titles", legacy.yTicks.length >= 2 && legacy.xTitle === "" && legacy.yTitle === "");

// A measured shape with no formula: key points, straight lines, real axes,
// and every feature the lesson talks about (the peak, the drop) on the plot.
const steel: [number, number][] = [[0, 0], [0.125, 250], [1.5, 250], [4, 340], [8, 410], [13, 450], [17, 440], [20, 400], [22, 340], [23, 300]];
const ss = buildPlot({
  axes: { x: { label: "strain ε", unit: "%", from: 0, to: 25 }, y: { label: "stress σ", unit: "MPa" } },
  series: [{ name: "mild steel", points: steel }],
  marks: [{ x: 23, label: "fracture" }],
});
sane(ss, "measured shape");
const ssXY = [...ss.series[0].d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
check("measured shape: straight lines through every point, axes titled", !ss.series[0].d.includes("C") && ssXY.length === steel.length && ss.xTitle.includes("strain") && ss.yTitle.includes("MPa"), { d: ss.series[0].d, x: ss.xTitle, y: ss.yTitle });
check("measured shape: the peak is the highest point drawn and the drop is drawn", ss.yTicks[ss.yTicks.length - 1].v >= 450 && Math.min(...ssXY.map((p) => p[1])) === ssXY[5][1] && ssXY[9][1] > ssXY[5][1], ssXY);
check("measured shape: no errors", ss.errors.length === 0, ss.errors);

// No two labels of a graph (marks' and curves' names) overlap: the stress-
// strain marks used to print "ultimat fracture MPa" on top of each other.
const clashes = (m: PlotModel) => {
  const boxes = [...m.marks.map((k) => k.label), ...m.series.map((s) => s.label)].filter((l) => l !== undefined).map((l) => ({ t: l!.text, b: labelBox(l!) }));
  return boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => overlaps(a.b, b.b)).map((b) => `${a.t} / ${b.t}`));
};
check("marks: the stress-strain labels stay apart", clashes(ss).length === 0, clashes(ss));
const busy = buildPlot({
  axes: { x: { label: "time t", unit: "s", from: 0, to: 10 }, y: { label: "level", unit: "m", from: 0, to: 10 } },
  series: [{ name: "tank", expr: "10*(1-exp(-t/3))" }],
  marks: [{ x: 8.5, label: "valve shut" }, { x: 9, label: "alarm" }, { x: 9.4, label: "overflow" }, { y: 9.5, label: "brim 9.5 m" }, { y: 9, label: "high water" }],
});
sane(busy, "crowded marks");
check("marks: five crowded labels stay apart", clashes(busy).length === 0, clashes(busy));
check("marks: each label stays beside its own line", busy.marks.every((k) => !k.label || Math.abs(k.label.x - +(k.d.match(/^M(-?[\d.]+)/)![1])) <= 4 || k.d.includes("H")), busy.marks.map((k) => [k.d, k.label]));

// Points are drawn in the order given, so a cycle closes on itself.
const cycle = buildPlot({
  axes: { x: { label: "volume V", unit: "L", from: 0, to: 4 }, y: { label: "pressure p", unit: "kPa" } },
  series: [{ name: "cycle", points: [[1, 300], [2, 200], [3, 100], [2, 150], [1, 300]] }],
});
sane(cycle, "p-V cycle");
const cyX = [...cycle.series[0].d.matchAll(/[ML](-?[\d.]+) /g)].map((m) => +m[1]);
check("points keep their order: a loop goes out and back and closes", cyX.length === 5 && cyX[2] > cyX[3] && cyX[3] > cyX[4] && cyX[0] === cyX[4], cycle.series[0].d);

const broken = buildPlot({ axes: { x: { from: 0, to: 1 } }, series: [{ name: "bad", expr: "foo(1" }, { name: "ok", expr: "t^2" }] });
sane(broken, "broken formula");
check("broken formula: reported, the other curve still drawn", broken.errors.length === 1 && broken.series.length === 1 && broken.errors[0].includes('"bad"'), broken.errors);

const tan = buildPlot({ axes: { x: { from: -3, to: 3 } }, series: [{ name: "tan", expr: "tan(x)" }] });
sane(tan, "tan");
check("tan: the line breaks at its asymptotes", (tan.series[0].d.match(/M/g) ?? []).length >= 2, (tan.series[0].d.match(/M/g) ?? []).length);
check("tan: a readable y range", tan.yTicks[tan.yTicks.length - 1].v < 200, tan.yTicks.map((t) => t.v));

const crowded = buildPlot({
  axes: { x: { from: 0, to: 1 } },
  series: [0, 0.01, 0.02, 0.03].map((c, i) => ({ name: `curve ${i + 1}`, expr: `${c} + 0*t` })),
});
sane(crowded, "four flat curves");

check("no x range: says so", buildPlot({ series: [{ expr: "t" }] }).errors.some((e) => e.includes('"from"')));
check("log axis of non-positive values is refused", buildPlot({ axes: { x: { from: -1, to: 1, log: true } }, series: [{ expr: "x" }] }).errors.some((e) => e.includes("log")));
check("describe for follow-ups", describeGraph(am).includes("AM wave = (1+m*cos(2*pi*t))*cos(2*pi*10*t)") && describeGraph(am).includes("time t (ms) 0 to 2"), describeGraph(am));

// ---------------------------------------------------------------- fuzz
const N = Number(proc.argv[2] ?? 3000);
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
function expr(depth: number): string {
  if (depth <= 0 || rnd() < 0.3) return pick(["t", "2", "0.5", "pi", "m", "1e3", "-1"]);
  const r = rnd();
  if (r < 0.45) return `(${expr(depth - 1)})${pick(["+", "-", "*", "/", "^"])}(${expr(depth - 1)})`;
  if (r < 0.8) return `${pick(["sin", "cos", "exp", "log", "sqrt", "abs", "tan", "step", "sinc"])}(${expr(depth - 1)})`;
  return `-${expr(depth - 1)}`;
}
let fuzzBad = 0;
for (let i = 0; i < N; i++) {
  const from = (rnd() - 0.5) * 100;
  const spec: GraphSpec = {
    axes: { x: { from, to: from + rnd() * 50 + 1e-6, log: rnd() < 0.1 }, y: rnd() < 0.2 ? { from: -1, to: 1 } : {} },
    params: { m: rnd() * 2 },
    series: Array.from({ length: 1 + Math.floor(rnd() * 3) }, (_, k) => ({ name: `c${k}`, expr: expr(4), style: pick(["line", "line", "dots", "stems"]) })),
    marks: rnd() < 0.3 ? [{ x: from + 1, label: "here" }] : [],
  };
  try {
    const m = buildPlot(spec);
    const nums = [...m.series.flatMap((s) => [...coords(s.d), ...s.dots.flat()]), ...m.xTicks.map((t) => t.at), ...m.yTicks.map((t) => t.at)];
    if (!nums.every(Number.isFinite)) {
      fuzzBad++;
      if (fuzzBad < 4) console.log("fuzz NaN:", JSON.stringify(spec));
    }
  } catch (e) {
    fuzzBad++;
    if (fuzzBad < 4) console.log("fuzz threw:", String(e), JSON.stringify(spec));
  }
}
check(`fuzz: ${N} random plots, no throws and no NaN`, fuzzBad === 0, fuzzBad);

console.log(`${passed} passed, ${failed} failed`);
if (failed) proc.exit(1);
