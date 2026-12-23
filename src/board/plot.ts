// Real plots for the board. The model writes each curve as a formula (or gives
// measured points) and names the axes with units; this module computes every
// curve, picks round tick numbers and lays the drawing out. Pure functions with
// no DOM, so the tests run in Node (src/dev/plot.test.ts).
//
// Formulas go through a small whitelist parser compiled to closures. There is
// no eval and no new Function: a model-written string can never run as code.

export const PLOT_W = 340;
export const PLOT_H = 214;
const SAMPLES = 400;
const MAX_SERIES = 6;
const MAX_POINTS = 2000;
const MAX_LEN = 400;
const MAX_DEPTH = 60;

export type PlotAxis = { label?: string; unit?: string; from?: number; to?: number; log?: boolean; var?: string };
export type PlotSeries = { name?: string; expr?: string; points?: [number, number][]; color?: string; dashed?: boolean; style?: string };
/** A dot that rides on a curve ("on": its name) at x (a number or a formula; the played value when left out). */
export type PlotFollow = { on?: string; x?: number | string; label?: string; color?: string };
export type PlotMark = { x?: number | string; y?: number | string; label?: string; color?: string };
export type GraphSpec = {
  text?: string;
  axes?: { x?: PlotAxis; y?: PlotAxis };
  series?: PlotSeries[];
  /** The older one-line form: a single curve through these points. */
  points?: [number, number][];
  params?: Record<string, number>;
  marks?: PlotMark[];
  follow?: PlotFollow[] | PlotFollow;
  color?: string;
  /** Set by the board while it plays (motion.ts): the name being played and its value now. */
  live?: { name: string; v: number };
};

// ---------------------------------------------------------------- formulas

export class FormulaError extends Error {}

type Node =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "neg"; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node }
  | { k: "call"; fn: string; args: Node[] };

type Fn = { min: number; max: number; f: (...a: number[]) => number };
const fn1 = (f: (x: number) => number): Fn => ({ min: 1, max: 1, f });
const FUNCS = new Map<string, Fn>([
  ["sin", fn1(Math.sin)],
  ["cos", fn1(Math.cos)],
  ["tan", fn1(Math.tan)],
  ["asin", fn1(Math.asin)],
  ["acos", fn1(Math.acos)],
  ["atan", fn1(Math.atan)],
  ["sinh", fn1(Math.sinh)],
  ["cosh", fn1(Math.cosh)],
  ["tanh", fn1(Math.tanh)],
  ["exp", fn1(Math.exp)],
  ["ln", fn1(Math.log)],
  ["log", fn1(Math.log)],
  ["log10", fn1(Math.log10)],
  ["log2", fn1(Math.log2)],
  ["sqrt", fn1(Math.sqrt)],
  ["abs", fn1(Math.abs)],
  ["sign", fn1(Math.sign)],
  ["floor", fn1(Math.floor)],
  ["ceil", fn1(Math.ceil)],
  ["round", fn1(Math.round)],
  ["step", fn1((x) => (x >= 0 ? 1 : 0))],
  ["rect", fn1((x) => (Math.abs(x) <= 0.5 ? 1 : 0))],
  ["sinc", fn1((x) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)))],
  ["min", { min: 2, max: 8, f: Math.min }],
  ["max", { min: 2, max: 8, f: Math.max }],
  ["pow", { min: 2, max: 2, f: Math.pow }],
  ["atan2", { min: 2, max: 2, f: Math.atan2 }],
  // 0 before a, 1 after b, easing smoothly in between: something that moves only for a while
  ["ramp", { min: 3, max: 3, f: (x, a, b) => ((k) => k * k * (3 - 2 * k))(Math.max(0, Math.min(1, b === a ? (x >= a ? 1 : 0) : (x - a) / (b - a)))) }],
  ["mod", { min: 2, max: 2, f: (a, b) => ((a % b) + b) % b }],
]);
const CONSTS = new Map<string, number>([
  ["pi", Math.PI],
  ["π", Math.PI],
  ["tau", 2 * Math.PI],
  ["e", Math.E],
]);

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };
const ALIAS: Record<string, string> = { "×": "*", "·": "*", "⋅": "*", "−": "-", "–": "-", "÷": "/" };

function tokenize(src: string): Tok[] {
  if (src.length > MAX_LEN) throw new FormulaError(`formula longer than ${MAX_LEN} characters`);
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const rest = src.slice(i);
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(rest);
    if (num) {
      out.push({ t: "num", v: Number(num[0]) });
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_Α-Ωα-ω][A-Za-z0-9_Α-Ωα-ω]*/.exec(rest);
    if (id) {
      out.push({ t: "id", v: id[0] });
      i += id[0].length;
      continue;
    }
    if (rest.startsWith("**")) {
      out.push({ t: "op", v: "^" });
      i += 2;
      continue;
    }
    const op = ALIAS[c] ?? c;
    if ("+-*/^(),".includes(op)) {
      out.push({ t: "op", v: op });
      i++;
      continue;
    }
    throw new FormulaError(`unexpected "${c}"`);
  }
  if (!out.length) throw new FormulaError("empty formula");
  return out;
}

class Parser {
  private i = 0;
  private depth = 0;
  constructor(private toks: Tok[]) {}
  private peek(): Tok | undefined {
    return this.toks[this.i];
  }
  private isOp(v: string) {
    const t = this.peek();
    return !!t && t.t === "op" && t.v === v;
  }
  private enter() {
    if (++this.depth > MAX_DEPTH) throw new FormulaError("formula nested too deeply");
  }
  parse(): Node {
    const n = this.add();
    const t = this.peek();
    if (t) throw new FormulaError(`unexpected "${t.v}"`);
    return n;
  }
  private add(): Node {
    let a = this.mul();
    while (this.isOp("+") || this.isOp("-")) {
      const op = (this.toks[this.i++] as { v: string }).v;
      a = { k: "bin", op, a, b: this.mul() };
    }
    return a;
  }
  private mul(): Node {
    let a = this.unary();
    for (;;) {
      if (this.isOp("*") || this.isOp("/")) {
        const op = (this.toks[this.i++] as { v: string }).v;
        a = { k: "bin", op, a, b: this.unary() };
        continue;
      }
      // Implicit multiplication, as people write it: 2pi, 3(t + 1), (a)(b).
      const t = this.peek();
      if (t && (t.t === "num" || t.t === "id" || (t.t === "op" && t.v === "("))) {
        a = { k: "bin", op: "*", a, b: this.unary() };
        continue;
      }
      return a;
    }
  }
  private unary(): Node {
    this.enter();
    try {
      if (this.isOp("-")) {
        this.i++;
        return { k: "neg", a: this.unary() };
      }
      if (this.isOp("+")) {
        this.i++;
        return this.unary();
      }
      return this.pow();
    } finally {
      this.depth--;
    }
  }
  private pow(): Node {
    const base = this.primary();
    if (this.isOp("^")) {
      this.i++;
      return { k: "bin", op: "^", a: base, b: this.unary() };
    }
    return base;
  }
  private primary(): Node {
    this.enter();
    try {
      const t = this.toks[this.i++];
      if (!t) throw new FormulaError("formula ends too early");
      if (t.t === "num") return { k: "num", v: t.v };
      if (t.t === "id") {
        const fname = t.v.toLowerCase();
        if (FUNCS.has(fname) && this.isOp("(")) {
          this.i++;
          const args: Node[] = [];
          if (!this.isOp(")")) {
            for (;;) {
              args.push(this.add());
              if (this.isOp(",")) {
                this.i++;
                continue;
              }
              break;
            }
          }
          if (!this.isOp(")")) throw new FormulaError(`missing ")" after ${fname}(`);
          this.i++;
          return { k: "call", fn: fname, args };
        }
        if (FUNCS.has(fname)) throw new FormulaError(`write ${fname}(...) with brackets`);
        return { k: "var", name: t.v };
      }
      if (t.v === "(") {
        const e = this.add();
        if (!this.isOp(")")) throw new FormulaError('missing ")"');
        this.i++;
        return e;
      }
      throw new FormulaError(`unexpected "${t.v}"`);
    } finally {
      this.depth--;
    }
  }
}

/** Names in a formula that are not functions or constants. */
function freeNames(n: Node, out = new Set<string>()): Set<string> {
  if (n.k === "var" && !CONSTS.has(n.name) && !CONSTS.has(n.name.toLowerCase())) out.add(n.name);
  else if (n.k === "neg") freeNames(n.a, out);
  else if (n.k === "bin") (freeNames(n.a, out), freeNames(n.b, out));
  else if (n.k === "call") n.args.forEach((a) => freeNames(a, out));
  return out;
}

/** The names a formula needs numbers for; none when it can't be read. */
export function namesIn(src: unknown): Set<string> {
  try {
    return freeNames(new Parser(tokenize(String(src))).parse());
  } catch {
    return new Set();
  }
}

const own = (o: Record<string, number> | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/**
 * Compile a formula of one variable. `params` are named numbers; the variable
 * is `xVar` when given, otherwise the one name left over (t, x, f...). Throws a
 * FormulaError with a plain-words reason when the formula can't be used.
 */
export function compile(src: string, params: Record<string, number> = {}, xVar?: string): (x: number) => number {
  if (typeof src !== "string") throw new FormulaError("formula is not text");
  const ast = new Parser(tokenize(src)).parse();
  const free = [...freeNames(ast)].filter((n) => !own(params, n));
  let variable = xVar;
  if (!variable) {
    if (free.length > 1) throw new FormulaError(`unknown names ${free.map((n) => `"${n}"`).join(", ")} (give numbers in "params")`);
    variable = free[0];
  } else {
    const stray = free.filter((n) => n !== variable);
    if (stray.length) throw new FormulaError(`unknown name${stray.length > 1 ? "s" : ""} ${stray.map((n) => `"${n}"`).join(", ")}`);
  }
  const build = (n: Node): ((x: number) => number) => {
    switch (n.k) {
      case "num": {
        const v = n.v;
        return () => v;
      }
      case "var": {
        if (own(params, n.name)) {
          const v = Number(params[n.name]);
          if (!Number.isFinite(v)) throw new FormulaError(`"${n.name}" in params is not a number`);
          return () => v;
        }
        if (n.name === variable) return (x) => x;
        const c = CONSTS.get(n.name) ?? CONSTS.get(n.name.toLowerCase());
        if (c !== undefined) return () => c;
        throw new FormulaError(`unknown name "${n.name}"`);
      }
      case "neg": {
        const a = build(n.a);
        return (x) => -a(x);
      }
      case "bin": {
        const a = build(n.a);
        const b = build(n.b);
        switch (n.op) {
          case "+":
            return (x) => a(x) + b(x);
          case "-":
            return (x) => a(x) - b(x);
          case "*":
            return (x) => a(x) * b(x);
          case "/":
            return (x) => a(x) / b(x);
          default:
            return (x) => Math.pow(a(x), b(x));
        }
      }
      case "call": {
        const f = FUNCS.get(n.fn)!;
        if (n.args.length < f.min || n.args.length > f.max) {
          const want = f.min === f.max ? `${f.min}` : `${f.min}-${f.max}`;
          throw new FormulaError(`${n.fn}() takes ${want} argument${want === "1" ? "" : "s"}`);
        }
        const args = n.args.map(build);
        if (args.length === 1) {
          const [a] = args;
          return (x) => f.f(a(x));
        }
        return (x) => f.f(...args.map((g) => g(x)));
      }
    }
  };
  return build(ast);
}

/**
 * Compile a formula of several variables (x and y for a surface, t for a
 * curve). Same whitelist as `compile`: no eval, unknown names are an error.
 */
export function compileVars(src: string, vars: string[], params: Record<string, number> = {}): (...v: number[]) => number {
  if (typeof src !== "string" && typeof src !== "number") throw new FormulaError("formula is not text");
  const ast = new Parser(tokenize(String(src))).parse();
  const build = (n: Node): ((v: number[]) => number) => {
    switch (n.k) {
      case "num": {
        const c = n.v;
        return () => c;
      }
      case "var": {
        const i = vars.indexOf(n.name);
        if (i >= 0) return (v) => v[i];
        if (own(params, n.name)) {
          const c = Number(params[n.name]);
          if (!Number.isFinite(c)) throw new FormulaError(`"${n.name}" in params is not a number`);
          return () => c;
        }
        const c = CONSTS.get(n.name) ?? CONSTS.get(n.name.toLowerCase());
        if (c !== undefined) return () => c;
        throw new FormulaError(`unknown name "${n.name}"`);
      }
      case "neg": {
        const a = build(n.a);
        return (v) => -a(v);
      }
      case "bin": {
        const a = build(n.a);
        const b = build(n.b);
        switch (n.op) {
          case "+":
            return (v) => a(v) + b(v);
          case "-":
            return (v) => a(v) - b(v);
          case "*":
            return (v) => a(v) * b(v);
          case "/":
            return (v) => a(v) / b(v);
          default:
            return (v) => Math.pow(a(v), b(v));
        }
      }
      case "call": {
        const f = FUNCS.get(n.fn)!;
        if (n.args.length < f.min || n.args.length > f.max) throw new FormulaError(`${n.fn}() takes ${f.min === f.max ? f.min : `${f.min}-${f.max}`} arguments`);
        const args = n.args.map(build);
        return (v) => f.f(...args.map((g) => g(v)));
      }
    }
  };
  const f = build(ast);
  return (...v: number[]) => f(v);
}

// ---------------------------------------------------------------- ticks

/** Round tick values: steps of 1, 2 or 5 times a power of ten, about `target` of them. */
export function niceStep(span: number, target: number): number {
  const raw = Math.abs(span) / Math.max(1, target);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  return (norm < 1.5 ? 1 : norm < 3 ? 2 : norm < 7 ? 5 : 10) * mag;
}

const snap = (v: number, step: number) => {
  const r = Math.round(v / step) * step;
  return Math.abs(r) < step * 1e-9 ? 0 : Number(r.toPrecision(12));
};

export function linearTicks(lo: number, hi: number, target: number): number[] {
  const step = niceStep(hi - lo, target);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9 && out.length < 40; v += step) out.push(snap(v, step));
  return out;
}

export function logTicks(lo: number, hi: number): number[] {
  const a = Math.floor(Math.log10(lo) + 1e-9);
  const b = Math.ceil(Math.log10(hi) - 1e-9);
  const decades: number[] = [];
  for (let k = a; k <= b && decades.length < 30; k++) decades.push(Math.pow(10, k));
  const inside = (v: number) => v >= lo * (1 - 1e-9) && v <= hi * (1 + 1e-9);
  let ticks = decades.filter(inside);
  if (ticks.length < 3) ticks = decades.flatMap((d) => [d, 2 * d, 5 * d]).filter(inside);
  return ticks.map((v) => Number(v.toPrecision(12)));
}

/** A tick number, short: 0.5, 12, 100000 (no "k": the unit is in the axis title), 1e6 and 2.5e-4 at the extremes. */
export function fmtTick(v: number, step: number): string {
  if (v === 0) return "0";
  const a = Math.abs(v);
  let s: string;
  if (a >= 1e6 || a < 1e-3) {
    s = v.toExponential(1).replace(".0e", "e").replace("e+", "e");
  } else {
    const decimals = Math.min(6, Math.max(0, -Math.floor(Math.log10(Math.abs(step) || 1) + 1e-9)));
    s = v.toFixed(decimals);
    if (s.includes(".")) s = s.replace(/0+$/, "").replace(/\.$/, "");
  }
  return s.replace(/^-/, "−");
}

// ---------------------------------------------------------------- layout

export type Tick = { v: number; at: number; label: string };
export type SeriesDraw = {
  name: string;
  color: string;
  dashed: boolean;
  style: "line" | "stems" | "dots";
  /** Path of the line or of the stems; empty when there is nothing to draw. */
  d: string;
  /** Dots: the stems' heads, the samples, or a short point series. */
  dots: [number, number][];
  label?: { x: number; y: number; text: string; anchor: "start" | "end" };
};
export type MarkDraw = { d: string; color: string; label?: { x: number; y: number; text: string; anchor: "start" | "end" } };
export type PlotModel = {
  W: number;
  H: number;
  box: { x0: number; y0: number; x1: number; y1: number };
  xTicks: Tick[];
  yTicks: Tick[];
  xTitle: string;
  yTitle: string;
  zeroY: number | null;
  series: SeriesDraw[];
  marks: MarkDraw[];
  /** Dots riding on the curves; `foot` is the x axis below them. */
  follow: { x: number; y: number; foot: number; color: string; text: string }[];
  yRange: [number, number];
  errors: string[];
};

const PALETTE = ["blue", "red", "green", "violet", "orange", "cyan"];

function title(a?: PlotAxis): string {
  const label = (a?.label ?? "").toString().trim();
  const unit = (a?.unit ?? "").toString().trim();
  if (!label) return unit ? `(${unit})` : "";
  return unit && !label.includes(`(${unit})`) ? `${label} (${unit})` : label;
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v);

function cleanPoints(raw: unknown): [number, number][] {
  if (!Array.isArray(raw)) return [];
  const out: [number, number][] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const x = num(p[0]);
    const y = num(p[1]);
    if (finite(x) && finite(y)) out.push([x, y]);
    if (out.length >= MAX_POINTS) break;
  }
  return out;
}

function quantile(sorted: number[], q: number) {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * q;
  const a = Math.floor(i);
  const b = Math.min(sorted.length - 1, a + 1);
  return sorted[a] + (sorted[b] - sorted[a]) * (i - a);
}

/** Lay a graph out: axes, ticks, every curve and its name, reference marks. */
export function buildPlot(spec: GraphSpec, W = PLOT_W, H = PLOT_H): PlotModel {
  const errors: string[] = [];
  const xs = spec.axes?.x ?? {};
  const ys = spec.axes?.y ?? {};
  const params: Record<string, number> = {};
  for (const [k, v] of Object.entries(spec.params ?? {})) {
    const n = num(v);
    if (finite(n)) params[k] = n;
  }
  const live = spec.live;
  if (live && own(params, live.name)) params[live.name] = live.v;
  /**
   * The params one curve is computed with. The played value joins them when the
   * curve needs it besides its own variable ("sin(x - t)"); in "cos(t)" over a
   * time axis, t is the axis, and only the dot moves.
   */
  const paramsFor = (expr: string): Record<string, number> => {
    if (!live || own(params, live.name) || xs.var === live.name) return params;
    const free = [...namesIn(expr)].filter((n) => !own(params, n));
    return free.includes(live.name) && (free.length > 1 || xs.var) ? { ...params, [live.name]: live.v } : params;
  };
  /** A number, or a formula of the params and the played value. */
  const value = (v: unknown): number => {
    const n = num(v);
    if (finite(n)) return n;
    if (typeof v !== "string") return NaN;
    try {
      return compileVars(v, [], live ? { ...params, [live.name]: live.v } : params)();
    } catch {
      return NaN;
    }
  };
  const legacy = !Array.isArray(spec.series) || spec.series.length === 0;
  const input: PlotSeries[] = legacy ? (spec.points ? [{ points: spec.points, color: spec.color }] : []) : spec.series!.slice(0, MAX_SERIES);
  if (!legacy && spec.series!.length > MAX_SERIES) errors.push(`only the first ${MAX_SERIES} curves are drawn`);

  // The x range: given, or from the data.
  const pointsOf = input.map((s) => (s.expr ? [] : cleanPoints(s.points)));
  const dataX = pointsOf.flat().map((p) => p[0]);
  let xLo = finite(num(xs.from)) ? (num(xs.from) as number) : dataX.length ? Math.min(...dataX) : 0;
  let xHi = finite(num(xs.to)) ? (num(xs.to) as number) : dataX.length ? Math.max(...dataX) : 1;
  const xGiven = finite(num(xs.from)) && finite(num(xs.to));
  if (!xGiven && input.some((s) => s.expr)) errors.push('give the x axis "from" and "to"');
  if (!(xHi > xLo)) xHi = xLo + (Math.abs(xLo) || 1);
  let xLog = !!xs.log;
  if (xLog && xLo <= 0) {
    errors.push("a log axis needs positive values");
    xLog = false;
  }

  // Every curve's points, in data units.
  const curves: { s: PlotSeries; pts: [number, number][]; style: SeriesDraw["style"] }[] = [];
  input.forEach((s, k) => {
    const style: SeriesDraw["style"] = s.style === "stems" ? "stems" : s.style === "dots" ? "dots" : "line";
    let pts = pointsOf[k];
    if (s.expr) {
      try {
        const f = compile(String(s.expr), paramsFor(String(s.expr)), xs.var);
        pts = [];
        const n = style === "line" ? SAMPLES : 60;
        for (let i = 0; i < n; i++) {
          const u = i / (n - 1);
          const x = xLog ? Math.pow(10, Math.log10(xLo) + u * (Math.log10(xHi) - Math.log10(xLo))) : xLo + u * (xHi - xLo);
          pts.push([x, f(x)]);
        }
      } catch (e) {
        errors.push(`${s.name ? `"${s.name}": ` : ""}${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    }
    if (pts.length) curves.push({ s, pts, style });
  });

  // The y range: given, or from the curves (ignoring rare spikes such as tan's).
  const vals = curves
    .flatMap((c) => c.pts.filter(([x]) => x >= xLo && x <= xHi).map((p) => p[1]))
    .filter(finite)
    .sort((a, b) => a - b);
  let yLo = vals.length ? vals[0] : 0;
  let yHi = vals.length ? vals[vals.length - 1] : 1;
  if (vals.length > 20) {
    const q0 = quantile(vals, 0.02);
    const q1 = quantile(vals, 0.98);
    if (yHi - yLo > 20 * (q1 - q0 || 1e-12)) [yLo, yHi] = [q0, q1];
  }
  if (curves.some((c) => c.style === "stems")) [yLo, yHi] = [Math.min(0, yLo), Math.max(0, yHi)];
  const yGiven = finite(num(ys.from)) && finite(num(ys.to)) && (num(ys.to) as number) > (num(ys.from) as number);
  if (yGiven) [yLo, yHi] = [num(ys.from) as number, num(ys.to) as number];
  else {
    if (yLo > 0 && yLo < 0.35 * yHi) yLo = 0;
    if (yHi < 0 && yHi > 0.35 * yLo) yHi = 0;
    if (yHi - yLo < 1e-12) {
      const d = Math.abs(yLo) * 0.5 || 1;
      [yLo, yHi] = [yLo - d, yHi + d];
    }
    const pad = (yHi - yLo) * 0.08;
    const step = niceStep(yHi - yLo + 2 * pad, 4);
    yLo = yLo === 0 ? 0 : Math.floor((yLo - pad) / step) * step;
    yHi = yHi === 0 ? 0 : Math.ceil((yHi + pad) / step) * step;
  }
  let yLog = !!ys.log;
  if (yLog && yLo <= 0) {
    if (vals.length && vals[0] > 0) [yLo, yHi] = [vals[0], vals[vals.length - 1]];
    else {
      errors.push("a log axis needs positive values");
      yLog = false;
    }
  }

  // Ticks and margins (tick labels decide how much room the left needs).
  const xStep = niceStep(xHi - xLo, 5);
  const yStep = niceStep(yHi - yLo, 4);
  const xVals = xLog ? logTicks(xLo, xHi) : linearTicks(xLo, xHi, 5);
  const yVals = yLog ? logTicks(yLo, yHi) : linearTicks(yLo, yHi, 4);
  const yLabels = yVals.map((v) => fmtTick(v, yStep));
  const left = Math.max(32, 12 + Math.max(0, ...yLabels.map((l) => l.length)) * 6.3);
  const box = { x0: left, y0: 24, x1: W - 14, y1: H - 38 };
  const lx = (v: number) => (xLog ? Math.log10(v) : v);
  const ly = (v: number) => (yLog ? Math.log10(v) : v);
  const sx = (v: number) => box.x0 + ((lx(v) - lx(xLo)) / (lx(xHi) - lx(xLo))) * (box.x1 - box.x0);
  const sy = (v: number) => box.y1 - ((ly(v) - ly(yLo)) / (ly(yHi) - ly(yLo))) * (box.y1 - box.y0);
  const r1 = (v: number) => Math.round(v * 10) / 10;
  const xTicks = xVals.map((v) => ({ v, at: r1(sx(v)), label: fmtTick(v, xStep) }));
  const yTicks = yVals.map((v, i) => ({ v, at: r1(sy(v)), label: yLabels[i] }));
  const zeroY = !yLog && yLo < 0 && yHi > 0 ? r1(sy(0)) : null;

  // The curves.
  const span = box.y1 - box.y0;
  const series: SeriesDraw[] = curves.map(({ s, pts, style }, k) => {
    const color = typeof s.color === "string" && s.color ? s.color : PALETTE[k % PALETTE.length];
    const inX = pts.filter(([x]) => x >= xLo - 1e-12 * Math.abs(xHi - xLo) && x <= xHi + 1e-12 * Math.abs(xHi - xLo) && (!xLog || x > 0));
    let d = "";
    const dots: [number, number][] = [];
    let last: [number, number] | null = null;
    if (style === "line") {
      const smooth = legacy && inX.length >= 3 && inX.length < 40;
      const q: ([number, number] | null)[] = inX.map(([x, y]) => {
        if (!finite(y) || (yLog && y <= 0)) return null;
        const py = sy(y);
        if (py < box.y0 - span || py > box.y1 + span) return null; // far off the plot: break the line
        return [r1(sx(x)), r1(py)];
      });
      let run: [number, number][] = [];
      const flush = () => {
        if (run.length >= 2) d += smooth ? catmull(run) : `M${run.map((p) => `${p[0]} ${p[1]}`).join("L")}`;
        else if (run.length === 1) dots.push(run[0]);
        if (run.length) last = run[run.length - 1];
        run = [];
      };
      // a curve that leaves the plot stops at its edge, it doesn't run along it
      const [top, low] = [box.y0 - 2, box.y1 + 2];
      const edge = (a: [number, number], b: [number, number]): [number, number] => {
        const y = b[1] < top || a[1] < top ? top : low;
        return [r1(a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])), r1(y)];
      };
      const within = (p: [number, number]) => p[1] >= top && p[1] <= low;
      let prev: [number, number] | null = null;
      for (const p of q) {
        if (p && within(p)) {
          if (prev && !within(prev)) run.push(edge(prev, p));
          run.push(p);
        } else {
          if (p && prev && within(prev)) run.push(edge(prev, p));
          else if (p && prev && (prev[1] < top) !== (p[1] < top)) run.push(edge(prev, [prev[0] + ((p[0] - prev[0]) * (top - prev[1])) / (p[1] - prev[1]), top]), edge(p, [prev[0] + ((p[0] - prev[0]) * (low - prev[1])) / (p[1] - prev[1]), low]));
          flush();
        }
        prev = p;
      }
      flush();
      if (!s.expr && inX.length <= 60) for (const p of q) if (p && within(p)) dots.push(p);
    } else {
      const base = sy(Math.max(yLo, Math.min(yHi, yLog ? yLo : 0)));
      for (const [x, y] of inX) {
        if (!finite(y) || (yLog && y <= 0)) continue;
        const px = r1(sx(x));
        const py = r1(Math.max(box.y0, Math.min(box.y1, sy(y))));
        if (style === "stems") d += `M${px} ${r1(base)}V${py}`;
        dots.push([px, py]);
        last = !last || py <= last[1] || style === "dots" ? [px, py] : last;
      }
    }
    const name = (s.name ?? "").toString().trim();
    const end = last as [number, number] | null;
    const label = name && end ? { x: end[0], y: end[1] - 8, text: name, anchor: "end" as const } : undefined;
    return { name, color, dashed: !!s.dashed, style, d, dots, label };
  });

  // Reference marks: a dashed line at an x or y value, with its label in the
  // first spot beside its line that clears the labels already placed (a
  // vertical mark's slides down its line, then tries the other side; a
  // horizontal mark's goes above or below the line, at the right end first).
  const marks: MarkDraw[] = [];
  const placed: LabelBox[] = [];
  type Spot = NonNullable<MarkDraw["label"]>;
  const settle = (spots: Spot[]) => {
    const l = spots.find((s) => !placed.some((r) => overlaps(r, labelBox(s)))) ?? spots[0];
    placed.push(labelBox(l));
    return l;
  };
  for (const m of Array.isArray(spec.marks) ? spec.marks.slice(0, 6) : []) {
    const color = typeof m.color === "string" && m.color ? m.color : "gray";
    const text = (m.label ?? "").toString().trim();
    const mx = value(m.x);
    const my = value(m.y);
    if (finite(mx) && mx >= xLo && mx <= xHi && (!xLog || mx > 0)) {
      const px = r1(sx(mx));
      const right = px > (box.x0 + box.x1) / 2;
      const spots: Spot[] = [];
      for (const left of [right, !right]) {
        for (let y = box.y0 + 10; y <= box.y1 - 4; y += 13) spots.push({ x: left ? px - 4 : px + 4, y, text, anchor: left ? "end" : "start" });
      }
      marks.push({ d: `M${px} ${box.y0}V${box.y1}`, color, label: text ? settle(spots) : undefined });
    } else if (finite(my) && my >= yLo && my <= yHi && (!yLog || my > 0)) {
      const py = r1(sy(my));
      const spots: Spot[] = [
        { x: box.x1 - 4, y: py - 4, text, anchor: "end" },
        { x: box.x1 - 4, y: py + 13, text, anchor: "end" },
        { x: box.x0 + 4, y: py - 4, text, anchor: "start" },
        { x: box.x0 + 4, y: py + 13, text, anchor: "start" },
      ];
      marks.push({ d: `M${box.x0} ${py}H${box.x1}`, color, label: text ? settle(spots) : undefined });
    }
  }

  // Curve names at each curve's end, inside the plot, each moved down (or up)
  // until it clears every label already placed, the marks' labels first.
  for (const s of series.filter((s) => s.label).sort((a, b) => a.label!.y - b.label!.y)) {
    const l = s.label!;
    l.x = Math.min(box.x1 - 2, Math.max(box.x0 + 6 + l.text.length * LETTER, l.x));
    l.y = Math.max(box.y0 + 11, Math.min(box.y1 - 4, l.y));
    const clear = () => !placed.some((r) => overlaps(r, labelBox(l)));
    for (let n = 0; n < 30 && !clear() && l.y + 13 <= box.y1 - 4; n++) l.y += 13;
    for (let n = 0; n < 30 && !clear() && l.y - 13 >= box.y0 + 11; n++) l.y -= 13;
    placed.push(labelBox(l));
  }

  // The dots that ride on the curves.
  const follow: PlotModel["follow"] = [];
  const asked = Array.isArray(spec.follow) ? spec.follow : spec.follow ? [spec.follow] : [];
  for (const f of asked.slice(0, 4)) {
    if (!f || typeof f !== "object") continue;
    const at = curves.findIndex((c) => c.style === "line" && (c.s.name ?? "").trim() === String(f.on ?? "").trim());
    const k = at >= 0 ? at : f.on ? -1 : curves.findIndex((c) => c.style === "line");
    const x = f.x === undefined ? live?.v ?? NaN : value(f.x);
    if (k < 0 || !finite(x) || x < xLo || x > xHi || (xLog && x <= 0)) continue;
    const { s, pts } = curves[k];
    let y = NaN;
    if (s.expr) {
      try {
        y = compile(String(s.expr), paramsFor(String(s.expr)), xs.var)(x);
      } catch {
        /* the curve itself already said so */
      }
    } else {
      const i = pts.findIndex((p, j) => j + 1 < pts.length && (p[0] - x) * (pts[j + 1][0] - x) <= 0 && p[0] !== pts[j + 1][0]);
      if (i >= 0) y = pts[i][1] + ((pts[i + 1][1] - pts[i][1]) * (x - pts[i][0])) / (pts[i + 1][0] - pts[i][0]);
    }
    if (!finite(y) || y < yLo || y > yHi || (yLog && y <= 0)) continue;
    follow.push({ x: sx(x), y: sy(y), foot: box.y1, color: typeof f.color === "string" && f.color ? f.color : series[k].color, text: (f.label ?? "").toString().trim() });
  }

  return { follow, yRange: [yLo, yHi], W, H, box, xTicks, yTicks, xTitle: title(xs), yTitle: title(ys), zeroY, series, marks, errors };
}

/** Width of one letter of a curve or mark name, about (11px semibold). */
const LETTER = 6.1;
export type LabelBox = { x0: number; y0: number; x1: number; y1: number };
export function labelBox(l: { x: number; y: number; text: string; anchor: "start" | "end" }): LabelBox {
  const w = l.text.length * LETTER + 4;
  const x0 = l.anchor === "end" ? l.x - w : l.x;
  return { x0, x1: x0 + w, y0: l.y - 10, y1: l.y + 3 };
}
export const overlaps = (a: LabelBox, b: LabelBox) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** A smooth curve through a few points (Catmull-Rom as cubic Béziers): the older hand-typed graphs. */
function catmull(q: [number, number][]): string {
  let d = `M${q[0][0]} ${q[0][1]}`;
  for (let i = 0; i < q.length - 1; i++) {
    const p0 = q[Math.max(0, i - 1)];
    const p1 = q[i];
    const p2 = q[i + 1];
    const p3 = q[Math.min(q.length - 1, i + 2)];
    const c = (v: number) => Math.round(v * 10) / 10;
    d += `C${c(p1[0] + (p2[0] - p0[0]) / 6)} ${c(p1[1] + (p2[1] - p0[1]) / 6)} ${c(p2[0] - (p3[0] - p1[0]) / 6)} ${c(p2[1] - (p3[1] - p1[1]) / 6)} ${p2[0]} ${p2[1]}`;
  }
  return d;
}

/** One line for follow-up questions: what the graph shows. */
export function describeGraph(spec: GraphSpec): string {
  const x = spec.axes?.x;
  const parts: string[] = [];
  const xt = title(x);
  if (xt) parts.push(`x: ${xt}${finite(num(x?.from)) && finite(num(x?.to)) ? ` ${x!.from} to ${x!.to}` : ""}${x?.log ? ", log" : ""}`);
  const yt = title(spec.axes?.y);
  if (yt) parts.push(`y: ${yt}`);
  const curves = (spec.series ?? []).map((s) => `${s.name ?? "curve"}${s.expr ? ` = ${s.expr}` : s.points ? ` (${s.points.length} points${s.style === "stems" ? ", spikes" : ""})` : ""}`);
  if (curves.length) parts.push(`curves: ${curves.join("; ")}`);
  if (spec.params && Object.keys(spec.params).length) parts.push(`with ${Object.entries(spec.params).map(([k, v]) => `${k} = ${v}`).join(", ")}`);
  const marks = (spec.marks ?? []).filter((m) => m.label).map((m) => m.label);
  if (marks.length) parts.push(`marked: ${marks.join(", ")}`);
  return `graph "${spec.text ?? ""}"${parts.length ? ` (${parts.join("; ")})` : ""}`;
}
