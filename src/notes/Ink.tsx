// Writing on a page with a pen, GoodNotes style: pens, a highlighter and an
// eraser over the page's text. Strokes are smoothed and saved with the page.

import { motion } from "motion/react";
import { useRef, useState } from "react";
import { Eraser, Highlighter, PenLine, Redo2, Undo2, X } from "lucide-react";
import type { Ink } from "./record";

export type Tool = { kind: "pen" | "marker" | "eraser"; color: string };

export const PEN_COLORS = ["#1f1d1b", "#c4473b", "#2f6fd0", "#2f9e6e"];
export const MARKER_COLORS = ["#f7d54a", "#8fe0b0", "#f6a5c0", "#9cc8ff"];

/** A smooth path through the points (midpoint quadratic curves). */
export function strokePath(points: [number, number][]): string {
  if (!points.length) return "";
  if (points.length < 3) {
    const [x, y] = points[0];
    const [x2, y2] = points[points.length - 1];
    return `M${x} ${y} L${x2 + 0.01} ${y2}`;
  }
  let d = `M${points[0][0]} ${points[0][1]}`;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const [nx, ny] = points[i + 1];
    d += ` Q${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const last = points[points.length - 1];
  return d + ` L${last[0]} ${last[1]}`;
}

export function InkLayer({ strokes, active, tool, onChange }: { strokes: Ink[]; active: boolean; tool: Tool; onChange: (s: Ink[]) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const [live, setLive] = useState<Ink | null>(null);
  const liveRef = useRef<Ink | null>(null);
  const at = (e: React.PointerEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [Math.round((e.clientX - r.left) * 10) / 10, Math.round((e.clientY - r.top) * 10) / 10];
  };
  const erase = (p: [number, number]) => {
    const keep = strokes.filter((s) => !s.points.some(([x, y]) => Math.hypot(x - p[0], y - p[1]) < Math.max(10, s.width)));
    if (keep.length !== strokes.length) onChange(keep);
  };
  const down = (e: React.PointerEvent) => {
    if (!active) return;
    e.preventDefault();
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = at(e);
    if (tool.kind === "eraser") return erase(p);
    const s: Ink = tool.kind === "marker" ? { color: tool.color, width: 16, alpha: 0.38, points: [p] } : { color: tool.color, width: 2.6, points: [p] };
    liveRef.current = s;
    setLive(s);
  };
  const move = (e: React.PointerEvent) => {
    if (!active) return;
    if (tool.kind === "eraser" && e.buttons) return erase(at(e));
    const s = liveRef.current;
    if (!s) return;
    const p = at(e);
    const last = s.points[s.points.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) < 1.5) return;
    // A highlighter runs straight along the line it started on.
    const q: [number, number] = s.alpha ? [p[0], s.points[0][1] + (p[1] - s.points[0][1]) * 0.15] : p;
    const next = { ...s, points: [...s.points, q] };
    liveRef.current = next;
    setLive(next);
  };
  const up = () => {
    const s = liveRef.current;
    liveRef.current = null;
    setLive(null);
    if (s && s.points.length) onChange([...strokes, s]);
  };
  return (
    <svg
      ref={svg}
      className={`ink-layer${active ? " on" : ""}${active && tool.kind === "eraser" ? " erasing" : ""}`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      {[...strokes, ...(live ? [live] : [])].map((s, k) => (
        <path
          key={k}
          d={strokePath(s.points)}
          fill="none"
          stroke={s.color}
          strokeOpacity={s.alpha ?? 1}
          strokeWidth={s.width}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={s.alpha ? { mixBlendMode: "multiply" } : undefined}
        />
      ))}
    </svg>
  );
}

export function InkTools({ tool, setTool, onUndo, onRedo, canUndo, canRedo, onDone }: { tool: Tool; setTool: (t: Tool) => void; onUndo: () => void; onRedo: () => void; canUndo: boolean; canRedo: boolean; onDone: () => void }) {
  return (
    <motion.div className="ink-tools" initial={{ opacity: 0, y: 16, scale: 0.94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: 0.96 }} transition={{ type: "spring", stiffness: 420, damping: 32 }}>
      <button className={tool.kind === "pen" ? "on" : ""} title="Pen" onClick={() => setTool({ kind: "pen", color: tool.kind === "pen" ? tool.color : PEN_COLORS[0] })}>
        <PenLine size={16} />
      </button>
      <button className={tool.kind === "marker" ? "on" : ""} title="Highlighter" onClick={() => setTool({ kind: "marker", color: tool.kind === "marker" ? tool.color : MARKER_COLORS[0] })}>
        <Highlighter size={16} />
      </button>
      <button className={tool.kind === "eraser" ? "on" : ""} title="Eraser" onClick={() => setTool({ kind: "eraser", color: "" })}>
        <Eraser size={16} />
      </button>
      <span className="ink-sep" />
      {(tool.kind === "marker" ? MARKER_COLORS : PEN_COLORS).map((c) => (
        <button key={c} className={`ink-swatch${tool.color === c ? " on" : ""}`} title="Colour" onClick={() => setTool({ kind: tool.kind === "eraser" ? "pen" : tool.kind, color: c })}>
          <motion.span style={{ background: c }} animate={{ scale: tool.color === c ? 1.15 : 1 }} />
        </button>
      ))}
      <span className="ink-sep" />
      <button title="Undo (⌘Z)" disabled={!canUndo} onClick={onUndo}>
        <Undo2 size={16} />
      </button>
      <button title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={onRedo}>
        <Redo2 size={16} />
      </button>
      <button className="ink-done" title="Done writing" onClick={onDone}>
        <X size={15} /> Done
      </button>
    </motion.div>
  );
}
