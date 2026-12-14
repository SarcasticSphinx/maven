// Dev-only: draws every graph of a Maven eval run the way the board does
// (graphs merged by id across steps, curves computed from their formulas)
// and lists the ones that fail to plot, so an eval sees what judges reading
// the JSON can't:
//   esbuild src/dev/plot-check.ts --bundle --platform=node --format=esm --outfile=/tmp/plot-check.mjs && node /tmp/plot-check.mjs ~/Maven/evals/runs/<run>

import { buildPlot, type GraphSpec, type PlotSeries } from "../board/plot";

type Proc = { argv: string[]; exit: (c: number) => never; getBuiltinModule: (m: string) => any };
const proc = (globalThis as unknown as { process: Proc }).process;
const fs = proc.getBuiltinModule("fs");
const path = proc.getBuiltinModule("path");

const dir = proc.argv[2];
if (!dir) {
  console.log("usage: node plot-check.mjs <eval run dir>");
  proc.exit(2);
}
const casesDir = path.join(dir, "cases");
let graphs = 0;
let formulas = 0;
let failedCurves = 0;
let emptyGraphs = 0;
const problems: string[] = [];
for (const file of fs.readdirSync(casesDir).filter((f: string) => f.endsWith(".json")).sort()) {
  const lesson = JSON.parse(fs.readFileSync(path.join(casesDir, file), "utf8"));
  const byId = new Map<string, GraphSpec & { id?: string }>();
  let anon = 0;
  for (const step of lesson.steps ?? []) {
    for (const it of step.board ?? []) {
      if (it?.type !== "graph") continue;
      const id = it.id ?? `#${anon++}`;
      const was = byId.get(id);
      if (!was) {
        byId.set(id, { ...it });
        continue;
      }
      const add: PlotSeries[] = Array.isArray(it.series) ? it.series : [];
      const names = new Set(add.map((s) => s.name).filter(Boolean));
      byId.set(id, {
        ...was,
        ...it,
        axes: { x: { ...was.axes?.x, ...it.axes?.x }, y: { ...was.axes?.y, ...it.axes?.y } },
        params: { ...was.params, ...it.params },
        series: [...(was.series ?? []).filter((s) => !s.name || !names.has(s.name)), ...add],
        marks: [...(was.marks ?? []), ...(it.marks ?? [])],
      });
    }
  }
  for (const [id, g] of byId) {
    graphs++;
    formulas += (g.series ?? []).filter((s) => s.expr).length;
    const m = buildPlot(g);
    failedCurves += m.errors.filter((e) => !e.startsWith("only the first")).length;
    if (!m.series.length) emptyGraphs++;
    for (const e of m.errors) problems.push(`${lesson.id} ${id}: ${e}`);
  }
}
console.log(`${graphs} graphs, ${formulas} formula curves, ${failedCurves} problems, ${emptyGraphs} graphs with nothing to draw`);
for (const p of problems) console.log("  " + p);
