// The graph of the library, Obsidian style: every page a dot, [[links]] as
// lines, each subject's lessons gathered round their subject. Drag dots,
// scroll to zoom, drag the background to pan, hover to see a page's
// neighbours, click to open it.

import { useEffect, useMemo, useRef, useState } from "react";
import type { NotePage } from "../lib/api";
import { subjectColor, subjectName } from "../board/BoardHeading";
import { resolveLink } from "./data";

type N = { id: string; label: string; kind: "lesson" | "md" | "subject" | "tag"; color: string; x: number; y: number; vx: number; vy: number; r: number; fixed?: boolean; page?: NotePage };
type E = { a: number; b: number; soft?: boolean };

export function Graph({ pages, onOpen, onSubject, showTags }: { pages: NotePage[]; onOpen: (path: string) => void; onSubject: (domain: string) => void; showTags: boolean }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<N | null>(null);
  const { nodes, edges } = useMemo(() => {
    const nodes: N[] = [];
    const edges: E[] = [];
    const idx = new Map<string, number>();
    const add = (n: Omit<N, "x" | "y" | "vx" | "vy">) => {
      const a = Math.random() * Math.PI * 2;
      const d = 80 + Math.random() * 220;
      idx.set(n.id, nodes.length);
      nodes.push({ ...n, x: Math.cos(a) * d, y: Math.sin(a) * d, vx: 0, vy: 0 });
      return nodes.length - 1;
    };
    for (const p of pages) add({ id: p.path, label: p.title, kind: p.kind, color: p.kind === "lesson" ? subjectColor(p.domain) : "#6f685f", r: 5, page: p });
    for (const p of pages) {
      const a = idx.get(p.path)!;
      for (const l of p.links) {
        const t = resolveLink(pages, l);
        if (t && t.path !== p.path) edges.push({ a, b: idx.get(t.path)! });
      }
      if (p.kind === "lesson" && p.domain) {
        const sid = `subject:${p.domain}`;
        const s = idx.get(sid) ?? add({ id: sid, label: subjectName(p.domain), kind: "subject", color: subjectColor(p.domain), r: 9 });
        edges.push({ a, b: s, soft: true });
      }
      if (showTags)
        for (const t of p.tags) {
          const tid = `tag:${t}`;
          const s = idx.get(tid) ?? add({ id: tid, label: `#${t}`, kind: "tag", color: "#a49c90", r: 4 });
          edges.push({ a, b: s, soft: true });
        }
    }
    // Bigger dots for pages with more connections.
    const deg = new Map<number, number>();
    for (const e of edges) {
      deg.set(e.a, (deg.get(e.a) ?? 0) + 1);
      deg.set(e.b, (deg.get(e.b) ?? 0) + 1);
    }
    nodes.forEach((n, i) => (n.r = n.r + Math.min(7, Math.sqrt(deg.get(i) ?? 0) * 1.6)));
    return { nodes, edges };
  }, [pages, showTags]);

  const view = useRef({ x: 0, y: 0, z: 1 });
  const hoverRef = useRef<N | null>(null);
  hoverRef.current = hover;

  useEffect(() => {
    const c = cv.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    let alpha = 1;
    let t0 = performance.now();
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      c.width = c.clientWidth * dpr;
      c.height = c.clientHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    const neighbours = (n: N | null) => {
      const s = new Set<N>();
      if (!n) return s;
      const i = nodes.indexOf(n);
      for (const e of edges) {
        if (e.a === i) s.add(nodes[e.b]);
        if (e.b === i) s.add(nodes[e.a]);
      }
      return s;
    };
    const tick = () => {
      // Forces: everything repels, links pull, everything drifts to the middle.
      if (alpha > 0.002) {
        for (let i = 0; i < nodes.length; i++) {
          const a = nodes[i];
          for (let j = i + 1; j < nodes.length; j++) {
            const b = nodes[j];
            let dx = a.x - b.x;
            let dy = a.y - b.y;
            let d2 = dx * dx + dy * dy;
            if (d2 < 1) {
              dx = Math.random() - 0.5;
              dy = Math.random() - 0.5;
              d2 = 1;
            }
            const f = (5200 * alpha) / Math.max(d2, 400);
            const d = Math.sqrt(d2);
            a.vx += (dx / d) * f;
            a.vy += (dy / d) * f;
            b.vx -= (dx / d) * f;
            b.vy -= (dy / d) * f;
          }
        }
        for (const e of edges) {
          const a = nodes[e.a];
          const b = nodes[e.b];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.sqrt(dx * dx + dy * dy) || 1;
          const want = e.soft ? 110 : 140;
          const f = ((d - want) / d) * 0.06 * alpha;
          a.vx += dx * f;
          a.vy += dy * f;
          b.vx -= dx * f;
          b.vy -= dy * f;
        }
        for (const n of nodes) {
          n.vx -= n.x * 0.0025 * alpha;
          n.vy -= n.y * 0.0025 * alpha;
          if (!n.fixed) {
            n.x += n.vx;
            n.y += n.vy;
          }
          n.vx *= 0.6;
          n.vy *= 0.6;
        }
        alpha *= 0.992;
      }
      // Draw.
      const w = c.clientWidth;
      const h = c.clientHeight;
      const { x: vx, y: vy, z } = view.current;
      const appear = Math.min(1, (performance.now() - t0) / 700);
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2 + vx, h / 2 + vy);
      ctx.scale(z, z);
      const hv = hoverRef.current;
      const near = neighbours(hv);
      for (const e of edges) {
        const a = nodes[e.a];
        const b = nodes[e.b];
        const lit = hv && (a === hv || b === hv);
        ctx.strokeStyle = lit ? "rgba(201,100,66,.8)" : e.soft ? "rgba(31,29,27,.07)" : "rgba(31,29,27,.2)";
        ctx.lineWidth = (lit ? 1.8 : 1) / Math.sqrt(z);
        ctx.globalAlpha = appear * (hv && !lit ? 0.4 : 1);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
      for (const n of nodes) {
        const dim = hv && n !== hv && !near.has(n);
        ctx.globalAlpha = appear * (dim ? 0.22 : 1);
        ctx.beginPath();
        ctx.arc(n.x, n.y, n.r * (n === hv ? 1.35 : 1) * (0.4 + 0.6 * appear), 0, Math.PI * 2);
        ctx.fillStyle = n.kind === "md" ? "#fffdf8" : n.color;
        ctx.fill();
        if (n.kind === "md" || n.kind === "subject") {
          ctx.lineWidth = n.kind === "subject" ? 3 : 1.6;
          ctx.strokeStyle = n.kind === "subject" ? "#fffdf8" : "#6f685f";
          ctx.stroke();
        }
        const showLabel = n.kind === "subject" || z > 0.9 || n === hv || near.has(n);
        if (showLabel) {
          ctx.globalAlpha = appear * (dim ? 0.3 : n.kind === "subject" ? 1 : 0.85);
          ctx.font = `${n.kind === "subject" ? 650 : 500} ${n.kind === "subject" ? 13 : 11.5}px "Geist Variable", system-ui, sans-serif`;
          ctx.textAlign = "center";
          ctx.fillStyle = n.kind === "subject" ? n.color : "#3d3832";
          const label = n.label.length > 34 ? `${n.label.slice(0, 32)}…` : n.label;
          ctx.lineWidth = 4;
          ctx.strokeStyle = "rgba(250,248,243,.9)";
          ctx.strokeText(label, n.x, n.y + n.r + 14);
          ctx.fillText(label, n.x, n.y + n.r + 14);
        }
      }
      ctx.restore();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    // Pointer: hover, drag a dot, pan, click to open.
    const toWorld = (e: PointerEvent | WheelEvent) => {
      const r = c.getBoundingClientRect();
      const { x, y, z } = view.current;
      return [(e.clientX - r.left - r.width / 2 - x) / z, (e.clientY - r.top - r.height / 2 - y) / z];
    };
    const hit = (e: PointerEvent) => {
      const [wx, wy] = toWorld(e);
      let best: N | null = null;
      let bd = Infinity;
      for (const n of nodes) {
        const d = Math.hypot(n.x - wx, n.y - wy);
        if (d < n.r + 6 && d < bd) {
          best = n;
          bd = d;
        }
      }
      return best;
    };
    let drag: { n: N | null; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null = null;
    const down = (e: PointerEvent) => {
      c.setPointerCapture(e.pointerId);
      const n = hit(e);
      drag = { n, sx: e.clientX, sy: e.clientY, vx: view.current.x, vy: view.current.y, moved: false };
      if (n) n.fixed = true;
    };
    const move = (e: PointerEvent) => {
      if (!drag) {
        const n = hit(e);
        if (n !== hoverRef.current) setHover(n);
        c.style.cursor = n ? "pointer" : "grab";
        return;
      }
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 3) drag.moved = true;
      if (drag.n) {
        const [wx, wy] = toWorld(e);
        drag.n.x = wx;
        drag.n.y = wy;
        alpha = Math.max(alpha, 0.3);
      } else {
        view.current.x = drag.vx + e.clientX - drag.sx;
        view.current.y = drag.vy + e.clientY - drag.sy;
        c.style.cursor = "grabbing";
      }
    };
    const up = () => {
      if (drag?.n) {
        drag.n.fixed = false;
        if (!drag.moved) {
          if (drag.n.page) onOpen(drag.n.page.path);
          else if (drag.n.kind === "subject") onSubject(drag.n.id.slice(8));
        }
      }
      drag = null;
      c.style.cursor = "grab";
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const v = view.current;
      const z = Math.max(0.25, Math.min(3, v.z * Math.exp(-e.deltaY * 0.0016)));
      const r = c.getBoundingClientRect();
      const px = e.clientX - r.left - r.width / 2;
      const py = e.clientY - r.top - r.height / 2;
      v.x = px - ((px - v.x) * z) / v.z;
      v.y = py - ((py - v.y) * z) / v.z;
      v.z = z;
    };
    c.addEventListener("pointerdown", down);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerup", up);
    c.addEventListener("wheel", wheel, { passive: false });
    t0 = performance.now();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      c.removeEventListener("pointerdown", down);
      c.removeEventListener("pointermove", move);
      c.removeEventListener("pointerup", up);
      c.removeEventListener("wheel", wheel);
    };
  }, [nodes, edges, onOpen, onSubject]);

  return (
    <div className="graph">
      <canvas ref={cv} className="graph-cv" />
      {hover?.page && (
        <div className="graph-tip">
          <b>{hover.page.title}</b>
          <span>{hover.page.excerpt.slice(0, 120)}</span>
        </div>
      )}
      {!pages.length && <div className="graph-empty">Your lessons and pages will appear here, joined by their links.</div>}
    </div>
  );
}
