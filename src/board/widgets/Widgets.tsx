// The board's interactive teaching widgets: data structures and algorithms
// (animated step by step, with play/step controls), derivations and proofs,
// geometry constructions, linear transformations and 3D plots. Each one
// animates itself in when it first appears and moves smoothly to the new state
// when the lesson sends the same id again. Sliders let the learner change a
// parameter and watch the picture follow.

import katex from "katex";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BoardItem } from "../../lib/api";
import { FILLS, INK, STROKES } from "../shapes";
import { layoutGeometry, type GeoSpec } from "./geometry";
import { atFrame, layoutStructure, type StructSpec } from "./structure";

export const WIDGET_TYPES = new Set(["structure", "derive", "geometry", "transform", "plot3d"]);

type AskFn = (it: BoardItem, at?: { x: number; y: number }) => void;
type Props = { item: BoardItem; refFn: (el: HTMLElement | null) => void; onAsk?: AskFn };

const col = (c: string | undefined, dflt = INK) => (c && STROKES[c]) || (c && /^#[0-9a-f]{3,8}$/i.test(c) ? c : c === "ink" ? INK : dflt);
const any = (it: BoardItem) => it as unknown as Record<string, unknown>;

export function WidgetNode(p: Props) {
  switch (p.item.type) {
    case "structure":
      return <StructureView {...p} />;
    case "derive":
      return <DeriveView {...p} />;
    case "geometry":
      return <GeometryView {...p} />;
    case "transform":
      return <TransformView {...p} />;
    case "plot3d":
      return <Plot3DView {...p} />;
  }
  return null;
}

/** The same widget sent again: what changed replaces what was there; derivations and constructions grow. */
export function mergeWidget(was: BoardItem, item: BoardItem): BoardItem {
  const a = any(was);
  const b = any(item);
  const out: Record<string, unknown> = { ...a, ...b, text: b.text ?? a.text, x: a.x, y: a.y };
  if (item.type === "derive") {
    const old = Array.isArray(a.lines) ? (a.lines as unknown[]) : [];
    const add = Array.isArray(b.lines) ? (b.lines as unknown[]) : [];
    const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
    // the whole list again (starting the same way) replaces; otherwise the new lines follow
    out.lines = add.length && old.length && same(add[0], old[0]) ? add : [...old, ...add];
  }
  if (item.type === "geometry") {
    out.points = { ...(a.points as object), ...(b.points as object) };
    const old = Array.isArray(a.shapes) ? (a.shapes as unknown[]) : [];
    const seen = new Set(old.map((s) => JSON.stringify(s)));
    out.shapes = [...old, ...(Array.isArray(b.shapes) ? (b.shapes as unknown[]) : []).filter((s) => !seen.has(JSON.stringify(s)))];
    out.params = { ...(a.params as object), ...(b.params as object) };
  }
  if (item.type === "plot3d" || item.type === "transform") out.params = { ...(a.params as object), ...(b.params as object) };
  return out as BoardItem;
}

export function describeWidget(it: BoardItem): string {
  const a = any(it);
  const cap = it.text ? `"${it.text}" ` : "";
  if (it.type === "derive") return `derivation ${cap}(${((a.lines as { latex?: string; text?: string }[]) ?? []).map((l) => l.latex ?? l.text).join(" ; ")})`;
  if (it.type === "geometry") return `geometry ${cap}points ${Object.keys((a.points as object) ?? {}).join(", ")}`;
  if (it.type === "transform") return `transform ${cap}matrix ${JSON.stringify(a.matrix)}`;
  if (it.type === "plot3d") return `3D plot ${cap}${a.surface ? `z = ${a.surface}` : ""}`;
  return `${it.type} ${cap}`;
}

// ---------------------------------------------------------------- sliders

type SliderSpec = { name: string; from: number; to: number; step?: number; label?: string };
export function slidersOf(item: BoardItem): SliderSpec[] {
  const raw = any(item).sliders;
  if (!Array.isArray(raw)) return [];
  const params = (any(item).params ?? {}) as Record<string, number>;
  return raw
    .filter((s): s is SliderSpec => !!s && typeof s === "object" && typeof (s as SliderSpec).name === "string")
    .map((s) => {
      const v = Number(params[s.name] ?? 0);
      const from = Number.isFinite(Number(s.from)) ? Number(s.from) : Math.min(0, v);
      const to = Number.isFinite(Number(s.to)) && Number(s.to) > from ? Number(s.to) : from + Math.max(1, Math.abs(v) * 2);
      return { name: s.name, from, to, step: Number(s.step) > 0 ? Number(s.step) : (to - from) / 100, label: s.label };
    })
    .slice(0, 3);
}

/** Live values for the item's params, moved by its sliders. Reset when the lesson changes them. */
export function useParams(item: BoardItem): [Record<string, number>, (k: string, v: number) => void] {
  const base = (any(item).params ?? {}) as Record<string, number>;
  const key = JSON.stringify(base);
  const [live, setLive] = useState<Record<string, number>>({});
  useEffect(() => setLive({}), [key]);
  const params = useMemo(() => ({ ...base, ...live }), [key, live]); // eslint-disable-line react-hooks/exhaustive-deps
  return [params, (k, v) => setLive((l) => ({ ...l, [k]: v }))];
}

export function Sliders({ specs, values, onChange }: { specs: SliderSpec[]; values: Record<string, number>; onChange: (k: string, v: number) => void }) {
  if (!specs.length) return null;
  return (
    <div className="w-sliders" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      {specs.map((s) => {
        const v = values[s.name] ?? s.from;
        return (
          <label key={s.name} className="w-slider">
            <span className="w-slider-name">{s.label ?? s.name}</span>
            <input type="range" min={s.from} max={s.to} step={s.step} value={v} onChange={(e) => onChange(s.name, Number(e.target.value))} />
            <span className="w-slider-val">{+v.toFixed(3)}</span>
          </label>
        );
      })}
    </div>
  );
}

function useAsk(item: BoardItem, onAsk?: AskFn) {
  return {
    onClick: (e: React.MouseEvent) => {
      if ((e.target as HTMLElement).closest(".w-sliders, .w-controls")) return;
      if (window.getSelection()?.toString()) return;
      onAsk?.(item, { x: e.clientX, y: e.clientY });
    },
  };
}

// ---------------------------------------------------------------- structures

const STATE_FILL: Record<string, string> = { "": "#fffdf8", active: FILLS.yellow, done: FILLS.gray, frontier: FILLS.blue, found: FILLS.green, ok: FILLS.green, bad: FILLS.red, swap: FILLS.orange, dim: "#f4f0e8" };
const STATE_STROKE: Record<string, string> = { "": INK, active: STROKES.yellow, done: "#8f877c", frontier: STROKES.blue, found: STROKES.green, ok: STROKES.green, bad: STROKES.red, swap: STROKES.orange, dim: "#c9c0b2" };

function StructureView({ item, refFn, onAsk }: Props) {
  const spec = item as unknown as StructSpec;
  const frames = Array.isArray(spec.frames) ? spec.frames.length : 0;
  const [frame, setFrame] = useState(-1); // -1: the state as sent
  const [playing, setPlaying] = useState(false);
  const framesKey = JSON.stringify(spec.frames ?? null);
  useEffect(() => {
    setFrame(-1);
    setPlaying(false);
  }, [framesKey]);
  useEffect(() => {
    if (!playing) return;
    if (frame >= frames - 1) {
      setPlaying(false);
      return;
    }
    const t = setTimeout(() => setFrame((f) => f + 1), 850);
    return () => clearTimeout(t);
  }, [playing, frame, frames]);
  const L = useMemo(() => layoutStructure(frame >= 0 ? atFrame(spec, frame) : spec), [item, frame]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useAsk(item, onAsk);
  const mid = useRef(`s${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-structure" {...ask}>
      {L.vars.length > 0 && (
        <div className="w-vars">
          {L.vars.map(([k, v]) => (
            <span key={k} className="w-var">
              {k} = <b>{v}</b>
            </span>
          ))}
        </div>
      )}
      <svg width={L.W} height={L.H} viewBox={`0 0 ${L.W} ${L.H}`} className="w-svg" style={{ marginTop: L.vars.length ? -34 : 0 }}>
        <defs>
          <marker id={`${mid}-a`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill={INK} />
          </marker>
        </defs>
        {L.links.map((l, i) => (
          <g key={l.key} className={`s-link st-${l.state || "none"}`} style={{ animationDelay: `${120 + i * 40}ms` }}>
            <path d={l.d} fill="none" stroke={l.state ? STATE_STROKE[l.state] : INK} strokeWidth={l.state === "active" || l.state === "found" ? 3 : 1.7} markerEnd={l.arrow ? `url(#${mid}-a)` : undefined} strokeLinecap="round" />
            {l.label && (
              <text x={l.label.x} y={l.label.y} textAnchor="middle" className="s-edge-label">
                {l.label.text}
              </text>
            )}
          </g>
        ))}
        {L.boxes.map((b, i) => (
          <g key={b.key} className={`s-box st-${b.state || "none"}`} style={{ transform: `translate(${b.x}px, ${b.y}px)`, animationDelay: `${i * 55}ms` }}>
            {b.round ? (
              <>
                <rect width={b.w} height={b.h} rx={b.h / 2} fill={STATE_FILL[b.state]} stroke={STATE_STROKE[b.state]} strokeWidth={b.state ? 2.4 : 1.7} />
                {b.accept && <rect x={4} y={4} width={b.w - 8} height={b.h - 8} rx={(b.h - 8) / 2} fill="none" stroke={STATE_STROKE[b.state]} strokeWidth={1.5} />}
              </>
            ) : (
              <rect width={b.w} height={b.h} rx={4} fill={STATE_FILL[b.state]} stroke={STATE_STROKE[b.state]} strokeWidth={b.state ? 2.4 : 1.5} />
            )}
            <text x={b.w / 2} y={b.h / 2 + 5} textAnchor="middle" className="s-val">
              {b.label}
            </text>
            {b.note && (
              <text x={b.round ? b.w - 2 : b.w / 2} y={b.round ? -4 : b.h + 16} textAnchor={b.round ? "start" : "middle"} className="s-note">
                {b.note}
              </text>
            )}
          </g>
        ))}
        {L.texts.map((t, i) => (
          <text key={`t${i}:${t.text}`} x={t.x} y={t.y} textAnchor={t.anchor} className={`s-text ${t.cls}`}>
            {t.text}
          </text>
        ))}
        {L.pointers.map((p) => (
          <g key={`p:${p.name}`} className="s-pointer" style={{ transform: `translate(${p.x}px, ${p.y}px)` }}>
            <path d={p.below ? "M0 4V22M-5 10L0 4L5 10" : "M0 -4V-22M-5 -10L0 -4L5 -10"} stroke={STROKES.red} strokeWidth={2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
            <text y={p.below ? 37 : -28} textAnchor="middle" className="s-ptr-name">
              {p.name}
            </text>
          </g>
        ))}
      </svg>
      {frames > 0 && (
        <div className="w-controls" onPointerDown={(e) => e.stopPropagation()}>
          <button title="Start" onClick={() => (setPlaying(false), setFrame(-1))}>⏮</button>
          <button title="Back" onClick={() => (setPlaying(false), setFrame((f) => Math.max(-1, f - 1)))}>◀</button>
          <button title={playing ? "Pause" : "Play"} className="play" onClick={() => (frame >= frames - 1 && setFrame(-1), setPlaying((p) => !p))}>
            {playing ? "❚❚" : "▶"}
          </button>
          <button title="Step" onClick={() => (setPlaying(false), setFrame((f) => Math.min(frames - 1, f + 1)))}>▶|</button>
          <span className="w-step">
            step {frame + 2} / {frames + 1}
          </span>
        </div>
      )}
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- derivations

type DLine = { latex?: string; text?: string; why?: string; box?: boolean };
function DeriveView({ item, refFn, onAsk }: Props) {
  const lines = ((any(item).lines as DLine[]) ?? []).filter((l) => l && typeof l === "object").slice(0, 16);
  const ask = useAsk(item, onAsk);
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-derive" {...ask}>
      {item.text && <div className="w-title">{item.text}</div>}
      <div className="w-lines">
        {lines.map((l, i) => {
          let html = "";
          if (l.latex) {
            try {
              html = katex.renderToString(String(l.latex), { throwOnError: false, displayMode: false, trust: false });
            } catch {
              html = String(l.latex);
            }
          }
          return (
            <div key={`${i}:${l.latex ?? l.text}`} className={`w-line${l.box ? " boxed" : ""}`} style={{ animationDelay: `${Math.min(i, 3) * 60}ms` }}>
              <span className="w-num">{i + 1}</span>
              {l.latex ? <span className="w-math" dangerouslySetInnerHTML={{ __html: html }} /> : <span className="w-prose">{l.text}</span>}
              {l.why && <span className="w-why">{l.why}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- geometry

function GeometryView({ item, refFn, onAsk }: Props) {
  const [params, setParam] = useParams(item);
  const sliders = slidersOf(item);
  const G = useMemo(() => layoutGeometry({ ...(item as unknown as GeoSpec), params }), [item, params]);
  const ask = useAsk(item, onAsk);
  const mid = useRef(`g${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-geometry" {...ask}>
      <svg width={G.W} height={G.H} viewBox={`0 0 ${G.W} ${G.H}`} className="w-svg">
        <defs>
          <marker id={`${mid}-a`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="context-stroke" />
          </marker>
        </defs>
        {G.parts.map((p, i) => {
          const c = col(p.color);
          return (
            <g key={p.key} className={`geo ${p.cls ?? ""}`} style={{ animationDelay: `${i * 90}ms` }}>
              {p.d && (
                <path
                  d={p.d}
                  pathLength={1}
                  className={p.cls === "geo-tick" ? "" : "geo-draw"}
                  style={{ animationDelay: `${i * 90}ms` }}
                  fill={p.fill ? FILLS[p.color] ?? "none" : "none"}
                  fillOpacity={p.fill ? 0.55 : 0}
                  stroke={c}
                  strokeWidth={p.cls === "geo-axis" ? 1.2 : p.cls === "geo-tick" ? 1 : 2.2}
                  strokeDasharray={p.dashed ? "0.02 0.015" : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  markerEnd={p.arrow ? `url(#${mid}-a)` : undefined}
                />
              )}
              {p.dot && <circle cx={p.dot[0]} cy={p.dot[1]} r={3.6} fill={INK} />}
              {p.label && (
                <text x={p.label.x} y={p.label.y} textAnchor={p.label.anchor} className={p.cls === "geo-tick" ? "geo-tick-label" : p.cls === "geo-point" ? "geo-point-label" : "geo-label"} fill={p.cls ? undefined : c}>
                  {p.label.text}
                </text>
              )}
            </g>
          );
        })}
        {G.errors.length > 0 && !G.parts.length && (
          <text x={G.W / 2} y={G.H / 2} textAnchor="middle" className="g-error">
            couldn't draw: {G.errors[0]}
          </text>
        )}
      </svg>
      <Sliders specs={sliders} values={params} onChange={setParam} />
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- linear transformations

type TVec = { v?: number[]; label?: string; color?: string };
export function matrixOf(m: unknown): [[number, number], [number, number]] | null {
  if (!Array.isArray(m) || m.length !== 2 || !m.every((r) => Array.isArray(r) && r.length === 2 && r.every((x) => Number.isFinite(Number(x))))) return null;
  return [
    [Number(m[0][0]), Number(m[0][1])],
    [Number(m[1][0]), Number(m[1][1])],
  ];
}

function TransformView({ item, refFn, onAsk }: Props) {
  const A = matrixOf(any(item).matrix) ?? [
    [1, 0],
    [0, 1],
  ];
  const vecs = ((any(item).vectors as TVec[]) ?? []).filter((v) => Array.isArray(v?.v) && v.v.length >= 2 && v.v.slice(0, 2).every(Number.isFinite)).slice(0, 5);
  const [t, setT] = useState(0);
  const key = JSON.stringify(A);
  // play the morph when it appears or the matrix changes
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now() + 500;
    const tick = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / 1800));
      setT(k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    setT(0);
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [key]);
  const M: [[number, number], [number, number]] = [
    [1 + (A[0][0] - 1) * t, A[0][1] * t],
    [A[1][0] * t, 1 + (A[1][1] - 1) * t],
  ];
  const ap = (v: number[]): [number, number] => [M[0][0] * v[0] + M[0][1] * v[1], M[1][0] * v[0] + M[1][1] * v[1]];
  // a view that holds the start and the end, square
  const ends = [
    [1, 0],
    [0, 1],
    [1, 1],
    ...vecs.map((v) => v.v!),
  ].flatMap((v) => [v, [A[0][0] * v[0] + A[0][1] * v[1], A[1][0] * v[0] + A[1][1] * v[1]]]);
  const R = Math.min(8, Math.max(2.5, ...ends.map((v) => Math.max(Math.abs(v[0]), Math.abs(v[1])))) * 1.45);
  const S = 300;
  const k = S / 2 / R;
  const X = (x: number) => S / 2 + x * k;
  const Y = (y: number) => S / 2 - y * k;
  const N = Math.ceil(R) + 3;
  const lines: string[] = [];
  for (let i = -N; i <= N; i++) {
    const [ax, ay] = ap([i, -N]);
    const [bx, by] = ap([i, N]);
    lines.push(`M${X(ax).toFixed(1)} ${Y(ay).toFixed(1)}L${X(bx).toFixed(1)} ${Y(by).toFixed(1)}`);
    const [cx, cy] = ap([-N, i]);
    const [dx, dy] = ap([N, i]);
    lines.push(`M${X(cx).toFixed(1)} ${Y(cy).toFixed(1)}L${X(dx).toFixed(1)} ${Y(dy).toFixed(1)}`);
  }
  const sq = [ap([0, 0]), ap([1, 0]), ap([1, 1]), ap([0, 1])];
  const det = M[0][0] * M[1][1] - M[0][1] * M[1][0];
  const detA = A[0][0] * A[1][1] - A[0][1] * A[1][0];
  const ask = useAsk(item, onAsk);
  const mid = useRef(`t${Math.random().toString(36).slice(2, 8)}`).current;
  const arrow = (v: [number, number], c: string, label?: string, ghost = false) => (
    <g>
      <path d={`M${X(0)} ${Y(0)}L${X(v[0]).toFixed(1)} ${Y(v[1]).toFixed(1)}`} stroke={c} strokeWidth={ghost ? 1.4 : 3} strokeDasharray={ghost ? "4 4" : undefined} opacity={ghost ? 0.55 : 1} markerEnd={ghost ? undefined : `url(#${mid}-${c.slice(1)})`} />
      {label && !ghost && (
        <text x={X(v[0]) + (v[0] >= 0 ? 6 : -6)} y={Y(v[1]) - 6} textAnchor={v[0] >= 0 ? "start" : "end"} className="geo-label" fill={c}>
          {label}
        </text>
      )}
    </g>
  );
  const colours = [STROKES.green, STROKES.red, ...vecs.map((v, i) => col(v.color, [STROKES.violet, STROKES.orange, STROKES.blue, STROKES.cyan, STROKES.pink][i]))];
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-transform" {...ask}>
      <div className="w-matrix">
        <span className="w-mname">A =</span>
        <span className="w-brk">
          <span>{fmtN(A[0][0])}</span>
          <span>{fmtN(A[0][1])}</span>
          <span>{fmtN(A[1][0])}</span>
          <span>{fmtN(A[1][1])}</span>
        </span>
        <span className="w-det">det = {fmtN(detA)}</span>
      </div>
      <svg width={S} height={S} viewBox={`0 0 ${S} ${S}`} className="w-svg w-plane">
        <defs>
          {[...new Set(colours)].map((c) => (
            <marker key={c} id={`${mid}-${c.slice(1)}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" fill={c} />
            </marker>
          ))}
          <clipPath id={`${mid}-c`}>
            <rect width={S} height={S} rx={10} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${mid}-c)`}>
          <path d={`M0 ${Y(0)}H${S}M${X(0)} 0V${S}`} stroke="#d9d0c2" strokeWidth={1} />
          <path d={lines.join("")} stroke={STROKES.blue} strokeOpacity={0.35} strokeWidth={1} fill="none" />
          <path d={`M${sq.map(([x, y]) => `${X(x).toFixed(1)} ${Y(y).toFixed(1)}`).join("L")}Z`} fill={det < 0 ? FILLS.red : FILLS.yellow} fillOpacity={0.75} stroke={STROKES.yellow} strokeWidth={1.4} />
          {vecs.map((v, i) => (
            <g key={`g${i}`}>{arrow(v.v as [number, number], colours[i + 2], undefined, true)}</g>
          ))}
          {arrow(ap([1, 0]), colours[0], "î")}
          {arrow(ap([0, 1]), colours[1], "ĵ")}
          {vecs.map((v, i) => (
            <g key={`v${i}`}>{arrow(ap(v.v!), colours[i + 2], v.label)}</g>
          ))}
        </g>
      </svg>
      <div className="w-sliders" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
        <label className="w-slider">
          <span className="w-slider-name">before → after</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={t}
            onChange={(e) => {
              setT(Number(e.target.value));
            }}
          />
          <span className="w-slider-val">{`area ×${fmtN(det)}`}</span>
        </label>
      </div>
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}
const fmtN = (v: number) => String(+v.toFixed(3));

// ---------------------------------------------------------------- 3D plots

function Plot3DView({ item, refFn, onAsk }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const handle = useRef<import("./plot3d").Plot3DHandle | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [params, setParam] = useParams(item);
  const sliders = slidersOf(item);
  const latest = useRef({ item, params });
  latest.current = { item, params };
  useEffect(() => {
    let dead = false;
    const h = host.current;
    const l = labels.current;
    if (!h || !l) return;
    void import("./plot3d")
      .then(({ mountPlot3D }) => mountPlot3D(h, l))
      .then((x) => {
        if (dead) return x.dispose();
        handle.current = x;
        const err = x.update(latest.current.item, latest.current.params);
        setFailed(err);
      })
      .catch((e) => setFailed(String(e?.message ?? e)));
    return () => {
      dead = true;
      handle.current?.dispose();
      handle.current = null;
    };
  }, [item.id]);
  useEffect(() => {
    if (handle.current) setFailed(handle.current.update(item, params));
  }, [item, params]);
  const ask = useAsk(item, onAsk);
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-plot3d" {...ask}>
      <div className="w-p3" ref={host} onClick={(e) => e.stopPropagation()}>
        <div className="w-p3-labels" ref={labels} />
        {failed && <div className="w-p3-error">couldn't plot: {failed}</div>}
      </div>
      <Sliders specs={sliders} values={params} onChange={setParam} />
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}
