// The board's interactive teaching widgets: data structures and algorithms
// (animated step by step, with play/step controls), derivations and proofs,
// geometry constructions, linear transformations and 3D plots. Each one
// animates itself in when it first appears and moves smoothly to the new state
// when the lesson sends the same id again. Sliders let the learner change a
// parameter and watch the picture follow.

import katex from "katex";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BoardItem } from "../../lib/api";
import { FILLS, INK, STROKES } from "../shapes";
import { findIcon } from "../icons";
import { mergeDiagram, poseDiagram, type DiaLayout, type DiaPlan, type DiaSpec, type TextMeasure } from "./diagram";
import { layoutGeometry, type GeoSpec } from "./geometry";
import { clockFor, lessMotion, onFrame, playOf, type Moment, type Play } from "../motion";
import { between, differs, hasFormulas, planBetween, planMotion, readMotion, trailsOf } from "./moving";
import { atFrame, layoutStructure, mergeStructureParts, type StructSpec } from "./structure";

export const WIDGET_TYPES = new Set(["structure", "derive", "geometry", "transform", "plot3d", "diagram", "steps"]);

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
    case "diagram":
      return <DiagramView {...p} />;
    case "steps":
      return <StepsView {...p} />;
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
  if (item.type === "structure") Object.assign(out, mergeStructureParts(a, b));
  if (item.type === "diagram") return { ...mergeDiagram(a, b), text: b.text ?? a.text, x: a.x, y: a.y } as unknown as BoardItem;
  if (item.type === "steps" && !Array.isArray(b.stages) && !Array.isArray(b.steps)) out.stages = a.stages ?? a.steps;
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
  if (it.type === "diagram") {
    const names = (k: string) => ((a[k] as { id?: string; label?: string }[]) ?? []).map((p) => (p.id ? `${p.id}${p.label ? ` "${p.label}"` : ""}` : p.label)).filter(Boolean);
    const play = playOf(it, hasFormulas(it as unknown as DiaSpec));
    const moves = play ? `; it moves: ${play.name} runs ${play.from} to ${play.to}${a.vars ? ` with ${Object.entries(a.vars as object).map(([k, v]) => `${k} = ${v}`).join(", ")}` : ""}` : "";
    return `diagram ${cap}parts ${names("parts").join(", ")}; forces ${names("forces").join(", ") || "none"}; flows ${names("flows").join(", ") || "none"}${moves}`;
  }
  if (it.type === "steps") return `steps ${cap}${stagesOf(it).map((s, i) => `${i + 1}. ${s.title}`).join(" → ")}`;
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

// ---------------------------------------------------------------- motion (see ../motion.ts)

/**
 * Keep a drawing on its clock: `paint` is called every frame while it plays and
 * is in view. It writes straight to the drawing, so a moving picture costs no
 * React work. It starts by itself once the board has drawn it in.
 */
export function useMotion(play: Play | null, closed: boolean, host: React.RefObject<HTMLElement | null>, paint: (m: Moment) => void, ready?: (el: HTMLElement) => boolean) {
  const latest = useRef(paint);
  latest.current = paint;
  const key = play?.key;
  useEffect(() => {
    const el = host.current;
    if (!play || !el) return;
    const clock = clockFor(play);
    const sub = { fn: (m: Moment) => latest.current(m), closed, seen: true };
    const off = clock.add(sub);
    const eye = typeof IntersectionObserver === "function" ? new IntersectionObserver((e) => clock.see(sub, e[e.length - 1].isIntersecting)) : null;
    eye?.observe(el);
    // wait until it is on the board and has drawn itself in
    const drawn = ready ?? ((n: HTMLElement) => !!n.dataset.go);
    let start: ReturnType<typeof setTimeout>;
    const poll = setInterval(() => {
      if (!drawn(el)) return;
      clearInterval(poll);
      start = setTimeout(() => clock.begin(), el.dataset.now ? 200 : 900);
    }, 120);
    return () => {
      clearInterval(poll);
      clearTimeout(start);
      eye?.disconnect();
      off();
    };
  }, [key, closed]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** Play / pause, a handle to drag through the movement, and slow motion. */
export function PlayBar({ play }: { play: Play }) {
  const [, again] = useState(0);
  const range = useRef<HTMLInputElement>(null);
  const clock = clockFor(play);
  useEffect(() => {
    const c = clockFor(play);
    const sub = {
      fn: (m: Moment) => {
        if (range.current) range.current.value = String(m.u);
      },
      state: () => again((n) => n + 1),
      closed: true,
      seen: true,
    };
    again((n) => n + 1);
    const off = c.add(sub);
    c.see(sub, false); // the handle alone doesn't keep a clock running
    const follow = onVisible(range.current, (on) => c.see(sub, on));
    return () => {
      follow();
      off();
    };
  }, [play.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="w-controls w-play" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <button className="play" title={clock.playing ? "Pause" : "Play"} aria-label={clock.playing ? "Pause" : "Play"} onClick={() => clock.toggle()}>
        {clock.playing ? "❚❚" : "▶"}
      </button>
      <input ref={range} type="range" min={0} max={1} step={0.001} defaultValue={0} aria-label="Move through the animation" onChange={(e) => clock.seek(Number(e.target.value))} />
      <button className={clock.slow ? "on" : ""} title="Slow motion" aria-label="Slow motion" aria-pressed={clock.slow} onClick={() => clock.pace(!clock.slow)}>
        slow
      </button>
    </div>
  );
}
function onVisible(el: Element | null, fn: (on: boolean) => void): () => void {
  if (!el || typeof IntersectionObserver !== "function") {
    fn(true);
    return () => {};
  }
  const o = new IntersectionObserver((e) => fn(e[e.length - 1].isIntersecting));
  o.observe(el);
  return () => o.disconnect();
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
  // A run plays once by itself when it appears; the buttons replay it.
  const host = useRef<HTMLElement | null>(null);
  const ran = useRef("");
  useEffect(() => {
    if (!frames || ran.current === framesKey || lessMotion()) return;
    let start: ReturnType<typeof setTimeout>;
    const poll = setInterval(() => {
      if (!host.current?.dataset.go) return;
      clearInterval(poll);
      if (host.current.dataset.now) return; // a saved page waits for the reader
      start = setTimeout(() => {
        ran.current = framesKey;
        setPlaying(true);
      }, 1300);
    }, 150);
    return () => {
      clearInterval(poll);
      clearTimeout(start);
    };
  }, [framesKey, frames]);
  const L = useMemo(() => layoutStructure(frame >= 0 ? atFrame(spec, frame) : spec), [item, frame]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useAsk(item, onAsk);
  const mid = useRef(`s${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div
      ref={(el) => {
        host.current = el;
        refFn(el);
      }}
      data-id={item.id}
      className="node widget w-structure"
      {...ask}
    >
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
  const host = useRef<HTMLElement | null>(null);
  const play = useMemo(() => playOf(item), [item]);
  const [v, setV] = useState<number | null>(null);
  const spec = item as unknown as GeoSpec;
  const at = (x: number): GeoSpec => ({ ...spec, params: play ? { ...params, [play.name]: x } : params });
  // the view holds every moment, so the drawing moves and the page under it doesn't
  const all = useMemo(() => (play ? Array.from({ length: 25 }, (_, i) => at(play.from + ((play.to - play.from) * i) / 24)) : undefined), [item, params]); // eslint-disable-line react-hooks/exhaustive-deps
  const closed = useMemo(() => !!all && JSON.stringify(layoutGeometry(all[0], all).parts.map((p) => p.d ?? p.dot)) === JSON.stringify(layoutGeometry(all[24], all).parts.map((p) => p.d ?? p.dot)), [all]);
  useMotion(play, closed, host, (m) => setV(m.v));
  const G = useMemo(() => layoutGeometry(play ? at(v ?? play.from) : at(0), all), [item, params, v, all]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useAsk(item, onAsk);
  const mid = useRef(`g${Math.random().toString(36).slice(2, 8)}`).current;
  return (
    <div
      ref={(el) => {
        host.current = el;
        refFn(el);
      }}
      data-id={item.id}
      className="node widget w-geometry"
      {...ask}
    >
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
      {play && <PlayBar play={play} />}
      <Sliders specs={sliders.filter((s) => s.name !== play?.name)} values={params} onChange={setParam} />
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- diagrams (side views, cut-aways, forces, flows)

let measureCtx: CanvasRenderingContext2D | null | undefined;
const dgMeasure: TextMeasure = (t) => {
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return t.length * 7.4;
  measureCtx.font = `600 12.5px "Fredoka Variable", "Fredoka", -apple-system, system-ui, sans-serif`;
  // a little slack: a label is never narrower than its words
  return measureCtx.measureText(t).width * 1.04 + 2;
};
const SPIN = new Set(["spin", "rotate", "turn"]);
/** How long a part takes to move to where the next step puts it. */
const MOVE_MS = 650;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);

/** An arrow's shaft end and head; a short arrow gets a small head. */
function arrowShape(a: DiaLayout["arrows"][number]) {
  const len = Math.hypot(a.x1 - a.x0, a.y1 - a.y0) || 1;
  const ux = (a.x1 - a.x0) / len;
  const uy = (a.y1 - a.y0) / len;
  const h = Math.min(13, len * 0.6);
  const hx = a.x1 - ux * h;
  const hy = a.y1 - uy * h;
  const n = (x: number) => x.toFixed(2);
  const w = (h * 9) / 13;
  return { hx, hy, head: `M${n(a.x1)} ${n(a.y1)}L${n(hx - uy * w)} ${n(hy + ux * w)}L${n(hx + uy * w)} ${n(hy - ux * w)}Z`, seen: len > 5 };
}

/** Put a drawn diagram at another moment, touching only what changed. `shift`: labels still on their way to their new place. */
function paintDiagram(svg: SVGSVGElement, base: DiaLayout, L: DiaLayout, shift?: (key: string) => [number, number]) {
  const els: Map<string, SVGGElement> = ((svg as unknown as { __k?: Map<string, SVGGElement> }).__k ??= new Map<string, SVGGElement>());
  const find = (k: string) => {
    let e = els.get(k);
    if (!e?.isConnected) {
      e = svg.querySelector<SVGGElement>(`[data-k="${CSS.escape(k)}"]`) ?? undefined;
      if (e) els.set(k, e);
    }
    return e;
  };
  const set = (e: Element | undefined | null, name: string, v: string) => {
    if (e && e.getAttribute(name) !== v) e.setAttribute(name, v);
  };
  for (const s of L.shapes) {
    const g = find(s.key);
    if (!g) continue;
    const paths = g.querySelectorAll("path");
    if (paths[0]?.getAttribute("d") !== s.d) paths.forEach((p) => p.setAttribute("d", s.d));
    if (s.anim || s.state === "hot") {
      const o = `${s.cx.toFixed(1)}px ${s.cy.toFixed(1)}px`;
      const inner = g.firstElementChild as SVGGElement | null;
      if (inner && inner.style.transformOrigin !== o) inner.style.transformOrigin = o;
    }
  }
  for (const s of L.streams) {
    const g = find(s.key);
    if (!g) continue;
    const paths = g.querySelectorAll("path");
    if (paths[0]?.getAttribute("d") === s.d) continue;
    set(paths[0], "d", s.d);
    set(paths[1], "d", s.d);
    set(paths[2], "transform", `translate(${s.end[0].toFixed(2)} ${s.end[1].toFixed(2)}) rotate(${((s.end[2] * 180) / Math.PI).toFixed(1)})`);
  }
  for (const a of L.arrows) {
    const g = find(a.key);
    if (!g) continue;
    const { hx, hy, head, seen } = arrowShape(a);
    const [dot, l1, l2, tip] = Array.from(g.children);
    set(dot, "cx", a.x0.toFixed(2));
    set(dot, "cy", a.y0.toFixed(2));
    for (const l of [l1, l2]) {
      set(l, "x1", a.x0.toFixed(2));
      set(l, "y1", a.y0.toFixed(2));
      set(l, "x2", hx.toFixed(2));
      set(l, "y2", hy.toFixed(2));
    }
    set(tip, "d", head);
    g.style.transformOrigin = `${a.x0}px ${a.y0}px`;
    for (const e of [l1, l2, tip]) set(e, "visibility", seen ? "visible" : "hidden");
  }
  const home = new Map(base.labels.map((l) => [l.key, l]));
  for (const l of L.labels) {
    const h = home.get(l.key);
    const g = h && find(l.key);
    if (!g) continue;
    const [sx, sy] = shift?.(l.key) ?? [0, 0];
    const dx = l.box.x - h.box.x + sx;
    const dy = l.box.y - h.box.y + sy;
    // a name moves in whole steps of a tenth of a pixel, so its letters stay crisp and don't shimmer
    if (dx || dy || g.hasAttribute("transform")) set(g, "transform", `translate(${dx.toFixed(1)} ${dy.toFixed(1)})`);
  }
}

function DiagramView({ item, refFn, onAsk }: Props) {
  const [fontsIn, setFontsIn] = useState(0);
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => live && setFontsIn((n) => n + 1));
    return () => {
      live = false;
    };
  }, []);
  const spec = item as unknown as DiaSpec;
  const [params, setParam] = useParams(item);
  const play = useMemo(() => playOf(item, hasFormulas(spec)), [item]); // eslint-disable-line react-hooks/exhaustive-deps
  const motion = useMemo(() => {
    const m = readMotion(spec, play, params);
    const { plan, first } = planMotion(m, play, dgMeasure);
    return { m, plan, first, trails: trailsOf(spec, m, play, plan) };
  }, [item, params, fontsIn]); // eslint-disable-line react-hooks/exhaustive-deps
  const D = motion.first;
  const moves = motion.m.moves ? play : null;
  const host = useRef<HTMLElement | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const moment = useRef<Moment | null>(null);
  // What is on screen right now, so the next step's change can start from it.
  const shown = useRef<{ spec: DiaSpec; plan: DiaPlan; D: DiaLayout } | null>(null);
  const change = useRef<{ from: { spec: DiaSpec; plan: DiaPlan; D: DiaLayout }; k: number; labels: Map<string, [number, number]> } | null>(null);
  const paint = () => {
    if (!svg.current) return;
    const { m, plan, first, trails } = motion;
    const now = moment.current;
    const target = m.at(now && moves ? now.v : play?.from ?? 0);
    const c = change.current;
    const e = c ? easeOut(c.k) : 1;
    const s = c ? between(c.from.spec, target, e) : target;
    const p = c ? planBetween(c.from.plan, plan, e) : plan;
    const L = poseDiagram(s, p, dgMeasure);
    paintDiagram(svg.current, first, L, c ? (k) => (c.labels.get(k) ?? [0, 0]).map((x) => x * (1 - e)) as [number, number] : undefined);
    for (const t of trails) svg.current.querySelector(`[data-trail="${CSS.escape(t.key)}"]`)?.setAttribute("d", t.upTo(!now ? 0 : m.closed && now.lap > 0 ? 1 : now.u));
    if (now || !moves)
      m.readouts.forEach((r, i) => {
        const el = host.current?.querySelector(`[data-read="${i}"]`);
        const text = readNum(r.at(now ? now.v : play?.from ?? 0), r.digits);
        if (el && el.textContent !== text) el.textContent = text;
      });
    shown.current = { spec: s, plan: p, D: L };
  };
  useMotion(moves, motion.m.closed, host, (m) => {
    moment.current = m;
    paint();
  });
  // A step that moves, turns or resizes something: it glides there from where it is.
  useLayoutEffect(() => {
    moment.current = moves ? clockFor(moves).now : null;
    const was = shown.current;
    change.current = null;
    const el = host.current;
    if (was && el?.dataset.go && !lessMotion()) {
      const now = moment.current;
      const next = poseDiagram(motion.m.at(now && moves ? now.v : play?.from ?? 0), motion.plan, dgMeasure);
      if (differs(was.D, next)) {
        const old = new Map(was.D.labels.map((l) => [l.key, l.box]));
        const labels = new Map<string, [number, number]>();
        for (const l of next.labels) {
          const o = old.get(l.key);
          if (o) labels.set(l.key, [o.x + o.w / 2 - l.box.x - l.box.w / 2, o.y - l.box.y]);
        }
        change.current = { from: was, k: 0, labels };
      }
    }
    paint();
    if (!change.current) return;
    return onFrame((dt) => {
      const c = change.current;
      if (!c || c.k >= 1) return;
      c.k = Math.min(1, c.k + dt / MOVE_MS);
      if (c.k >= 1) change.current = null;
      paint();
    });
  }, [motion]); // eslint-disable-line react-hooks/exhaustive-deps
  const ask = useAsk(item, onAsk);
  const mid = useRef(`d${Math.random().toString(36).slice(2, 8)}`).current;
  // What is already drawn stays still; only what's new draws itself in, in order.
  const born = useRef(new Map<string, number>());
  const keys = [...D.shapes.map((s) => s.key), ...D.streams.map((s) => s.key), ...D.arrows.map((a) => a.key)];
  let fresh = 0;
  for (const k of keys) if (!born.current.has(k)) born.current.set(k, fresh++ * 110);
  const delay = (k: string) => `${born.current.get(k) ?? 0}ms`;
  const partAsk = (label: string | undefined, id: string | undefined) => (e: React.MouseEvent) => {
    if (!label || !onAsk) return;
    e.stopPropagation();
    onAsk({ ...item, text: label }, { x: e.clientX, y: e.clientY, ...(id ? { part: id } : {}) } as { x: number; y: number });
  };
  const partOf = (key: string) => {
    const id = key.startsWith("p:") ? key.slice(2) : undefined;
    const p = ((item as unknown as DiaSpec).parts ?? []).find((x) => x && x.id === id);
    return { id, label: p?.label ?? p?.text };
  };
  return (
    <div
      ref={(el) => {
        host.current = el;
        refFn(el);
      }}
      data-id={item.id}
      className="node widget w-diagram"
      {...ask}
    >
      {motion.m.readouts.length > 0 && (
        <div className="w-vars w-reads">
          {motion.m.readouts.map((r, i) => (
            <span key={r.name} className="w-var">
              {r.name} <b data-read={i}>{readNum(r.at(play?.from ?? 0), r.digits)}</b> {r.unit}
            </span>
          ))}
        </div>
      )}
      <svg ref={svg} width={D.W} height={D.H} viewBox={`0 0 ${D.W} ${D.H}`} className="w-svg">
        <defs>
          <pattern id={`${mid}-h`} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="7" stroke={INK} strokeOpacity="0.32" strokeWidth="1.3" />
          </pattern>
          <marker id={`${mid}-a`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" fill="context-stroke" />
          </marker>
        </defs>
        {motion.trails.map((t) => (
          <path key={`trail:${t.key}`} data-trail={t.key} className="dg-trail" fill="none" stroke={col(t.color)} />
        ))}
        {D.streams.map((s) => {
          const c = col(s.color, STROKES.blue);
          const dur = `${(1.6 / s.speed).toFixed(2)}s`;
          return (
            <g key={s.key} data-k={s.key} className={`dg-flow ${s.dim ? "dg-dim" : ""}`} style={{ animationDelay: delay(s.key) }}>
              <path d={s.d} fill="none" stroke={FILLS[s.color] ?? FILLS.blue} strokeOpacity={0.75} strokeWidth={s.width} strokeLinecap="round" strokeLinejoin="round" />
              <path d={s.d} fill="none" stroke={c} strokeWidth={Math.max(3, s.width * 0.42)} strokeLinecap="round" strokeDasharray="0 15" className="dg-dots" style={{ animationDuration: dur }} />
              <path
                d={`M0 0L-9 -5.5L-9 5.5Z`}
                transform={`translate(${s.end[0].toFixed(1)} ${s.end[1].toFixed(1)}) rotate(${((s.end[2] * 180) / Math.PI).toFixed(1)})`}
                fill={c}
                stroke={INK}
                strokeWidth={1.2}
                strokeLinejoin="round"
              />
            </g>
          );
        })}
        {D.shapes.map((s) => {
          const c = col(s.color);
          const fill = s.fill ? FILLS[s.fill] ?? (/^#[0-9a-f]{3,8}$/i.test(s.fill) ? s.fill : FILLS.gray) : "none";
          const { id, label } = partOf(s.key);
          const anim = s.anim && SPIN.has(s.anim) ? "dg-spin" : s.anim === "pulse" || s.state === "hot" ? "dg-pulse" : s.anim === "bob" ? "dg-bob" : s.anim === "shake" ? "dg-shake" : "";
          return (
            <g
              key={s.key}
              data-k={s.key}
              className={`dg-part ${s.state ? `dg-${s.state}` : ""} ${s.dim ? "dg-dim" : ""}`}
              style={{ animationDelay: delay(s.key), transformOrigin: `${s.cx}px ${s.cy}px` }}
              onClick={partAsk(label, id)}
            >
              <g className={anim} style={{ transformOrigin: `${s.cx}px ${s.cy}px` }}>
                {s.fill && <path d={s.d} fill={fill} stroke="none" className="dg-fill" style={{ animationDelay: delay(s.key) }} />}
                {s.hatch && s.fill && <path d={s.d} fill={`url(#${mid}-h)`} stroke="none" className="dg-fill" style={{ animationDelay: delay(s.key) }} />}
                <path
                  d={s.d}
                  pathLength={1}
                  className="dg-draw"
                  style={{ animationDelay: delay(s.key) }}
                  fill="none"
                  stroke={s.closed ? (s.state === "bad" ? STROKES.red : s.state === "ok" ? STROKES.green : INK) : c}
                  strokeWidth={s.state === "active" ? s.width + 1.4 : s.width}
                  strokeDasharray={s.dashed ? "0.025 0.02" : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  markerEnd={s.arrow ? `url(#${mid}-a)` : undefined}
                />
              </g>
            </g>
          );
        })}
        {D.arrows.map((a) => {
          const c = col(a.color, STROKES.red);
          const { hx, hy, head } = arrowShape(a);
          return (
            <g key={a.key} data-k={a.key} className={`dg-force ${a.dim ? "dg-dim" : ""}`} style={{ animationDelay: delay(a.key), transformOrigin: `${a.x0}px ${a.y0}px` }}>
              <circle cx={a.x0} cy={a.y0} r={4.2} fill={c} stroke={INK} strokeWidth={1.4} />
              <line x1={a.x0} y1={a.y0} x2={hx} y2={hy} stroke={INK} strokeWidth={7.5} strokeLinecap="round" />
              <line x1={a.x0} y1={a.y0} x2={hx} y2={hy} stroke={c} strokeWidth={4.5} strokeLinecap="round" />
              <path
                d={head}
                fill={c}
                stroke={INK}
                strokeWidth={1.6}
                strokeLinejoin="round"
              />
            </g>
          );
        })}
        {D.labels.map((l) => {
          const c = l.kind === "part" || l.kind === "text" ? INK : col(l.color);
          const { id, label } = l.kind === "part" ? partOf(l.key.slice(2)) : { id: undefined, label: undefined };
          return (
            <g key={l.key} data-k={l.key} className={`dg-label dg-l-${l.kind} ${l.dim ? "dg-dim" : ""}`} onClick={partAsk(label, id)}>
              {l.leader && (
                <>
                  <line x1={l.leader[0]} y1={l.leader[1]} x2={l.leader[2]} y2={l.leader[3]} className="dg-leader" />
                  <circle cx={l.leader[0]} cy={l.leader[1]} r={2.6} fill={INK} />
                </>
              )}
              <rect x={l.box.x} y={l.box.y} width={l.box.w} height={l.box.h} rx={l.kind === "part" ? 11 : 6} className="dg-pill" stroke={l.kind === "part" ? INK : c} />
              <text x={l.box.x + l.box.w / 2} y={l.box.y + l.box.h / 2} textAnchor="middle" dominantBaseline="central" fill={c}>
                {l.text}
              </text>
            </g>
          );
        })}
        {D.errors.length > 0 && !D.shapes.length && !D.labels.length && (
          <text x={D.W / 2} y={D.H / 2} textAnchor="middle" className="g-error">
            couldn't draw: {D.errors[0]}
          </text>
        )}
      </svg>
      {moves && <PlayBar play={moves} />}
      <Sliders specs={slidersOf(item).filter((s) => s.name !== play?.name)} values={params} onChange={setParam} />
      {item.text && <div className="graph-label">{item.text}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- steps (a process or cycle in stages)

type Stage = { title: string; text?: string; icon?: string; color?: string; state?: string };
export function stagesOf(it: BoardItem): Stage[] {
  const a = any(it);
  const raw = Array.isArray(a.stages) ? a.stages : Array.isArray(a.steps) ? a.steps : [];
  return (raw as unknown[])
    .map((s): Stage | null => {
      if (typeof s === "string") return { title: s };
      if (!s || typeof s !== "object") return null;
      const o = s as Record<string, unknown>;
      const title = String(o.title ?? o.name ?? o.label ?? o.text ?? "").trim();
      if (!title) return null;
      const text = o.title || o.name || o.label ? (typeof o.text === "string" ? o.text : typeof o.note === "string" ? o.note : undefined) : undefined;
      return { title, text, icon: typeof o.icon === "string" ? o.icon : undefined, color: typeof o.color === "string" ? o.color : undefined, state: typeof o.state === "string" ? o.state : undefined };
    })
    .filter((s): s is Stage => !!s)
    .slice(0, 6);
}

function StepsView({ item, refFn, onAsk }: Props) {
  const stages = stagesOf(item);
  const a = any(item);
  const cycle = !!a.cycle;
  const active = Number(a.active);
  const ask = useAsk(item, onAsk);
  const n = stages.length;
  const W = n <= 4 ? 148 : 124;
  const GAP = 34;
  const total = n * W + Math.max(0, n - 1) * GAP;
  return (
    <div ref={refFn} data-id={item.id} className="node widget w-steps" {...ask}>
      <div className="st-row" style={{ width: total }}>
        {stages.map((s, i) => {
          const Ico = findIcon(s.icon);
          const on = s.state === "active" || active === i + 1;
          const done = s.state === "done";
          return (
            <div key={`${i}-${s.title}`} className="st-wrap" style={{ animationDelay: `${i * 160}ms` }}>
              <div
                className={`st-card ${on ? "st-on" : ""} ${done ? "st-done" : ""}`}
                style={{ width: W, background: FILLS[s.color ?? ""] ?? undefined }}
                onClick={(e) => {
                  if (!onAsk) return;
                  e.stopPropagation();
                  onAsk({ ...item, text: s.title }, { x: e.clientX, y: e.clientY });
                }}
              >
                <div className="st-top">
                  <span className="st-n">{i + 1}</span>
                  {Ico && <Ico size={18} color={INK} strokeWidth={1.9} />}
                </div>
                <div className="st-title">{s.title}</div>
                {s.text && <div className="st-text">{s.text}</div>}
              </div>
              {i < n - 1 && (
                <svg className="st-arrow" width={GAP} height={16} viewBox={`0 0 ${GAP} 16`}>
                  <path d={`M4 8H${GAP - 6}M${GAP - 11} 3L${GAP - 5} 8L${GAP - 11} 13`} fill="none" stroke={INK} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </div>
          );
        })}
      </div>
      {cycle && n > 1 && (
        <svg className="st-cycle" width={total} height={36} viewBox={`0 0 ${total} 36`}>
          <path
            d={`M${total - W / 2} 2V18Q${total - W / 2} 26 ${total - W / 2 - 8} 26H${W / 2 + 8}Q${W / 2} 26 ${W / 2} 18V8`}
            fill="none"
            stroke={INK}
            strokeWidth={2}
            strokeDasharray="5 5"
            strokeLinecap="round"
          />
          <path d={`M${W / 2 - 5} 9L${W / 2} 2L${W / 2 + 5} 9`} fill="none" stroke={INK} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
          {typeof a.loop === "string" && (
            <text x={total / 2} y={26} textAnchor="middle" dominantBaseline="central" className="st-loop">
              {a.loop}
            </text>
          )}
        </svg>
      )}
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
const readNum = (v: number, digits: number) => (Math.abs(v) < 0.5 * 10 ** -digits ? 0 : v).toFixed(digits).replace("-", "−");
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
