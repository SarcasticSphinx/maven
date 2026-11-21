// An extra board window. When a lesson splits its picture into panels, each
// panel is drawn on its own board instead of crowding one. The main board
// (Board.tsx) decides what goes where and sends it here; this window just draws
// it, grows when the drawing needs room, and passes clicks back as questions.

import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { X } from "lucide-react";
import { useAnimate } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, on, type BoardItem } from "../lib/api";
import { Canvas, type CanvasHandle } from "./Canvas";
import { STROKES } from "./shapes";

const me = (() => {
  let label = "";
  try {
    label = getCurrentWindow().label;
  } catch {
    /* not in the app (preview) */
  }
  return label.startsWith("sheet-") ? label : new URLSearchParams(location.search).get("label") ?? "sheet-0";
})();

export function Sheet() {
  const canvas = useRef<CanvasHandle>(null);
  const [scope, animate] = useAnimate();
  const [title, setTitle] = useState("");
  const [color, setColor] = useState("blue");
  const growing = useRef(false);
  const pending = useRef<BoardItem[]>([]);

  // Start invisible: the window may be shown before the first event arrives.
  useLayoutEffect(() => {
    if (scope.current) {
      scope.current.style.opacity = "0";
      scope.current.style.transform = "scale(0.04)";
    }
  }, []);

  const flush = () => {
    if (!growing.current) return;
    growing.current = false;
    (scope.current as HTMLElement | null)?.getAnimations().forEach((a: Animation) => {
      try {
        a.finish();
      } catch {
        a.cancel();
      }
    });
    const items = pending.current;
    pending.current = [];
    if (items.length) canvas.current?.add(items);
  };

  useEffect(() => {
    const subs = [
      on<{ to: string; title?: string; color?: string }>("sheet:open", (p) => {
        if (p.to !== me) return;
        setTitle(p.title ?? "");
        setColor(p.color && STROKES[p.color] ? p.color : "blue");
        canvas.current?.clear();
        pending.current = [];
        const el = scope.current as HTMLElement | null;
        if (!el) return;
        // Grows out of its left edge, where the wire from the previous board arrives.
        el.style.transformOrigin = `0px ${Math.round(innerHeight * 0.3)}px`;
        growing.current = true;
        void animate(
          el,
          { opacity: [0, 1], scale: [0.04, 1], filter: ["blur(8px)", "blur(0px)"] },
          { scale: { type: "spring", stiffness: 300, damping: 22, mass: 0.8 }, opacity: { duration: 0.18 }, filter: { duration: 0.32 } },
        ).then(flush, flush);
        setTimeout(flush, 1200);
      }),
      on<{ to: string; title?: string }>("sheet:title", (p) => p.to === me && setTitle(p.title ?? "")),
      on<{ to: string; items: BoardItem[] }>("sheet:add", (p) => {
        if (p.to !== me) return;
        if (growing.current) pending.current.push(...p.items);
        else canvas.current?.add(p.items);
      }),
      on<{ to: string }>("sheet:close", (p) => {
        if (p.to !== me) return;
        canvas.current?.clear();
        pending.current = [];
        const el = scope.current as HTMLElement | null;
        if (el) {
          el.style.opacity = "0";
          el.style.transform = "scale(0.04)";
        }
      }),
    ];
    return () => subs.forEach((s) => void s.then((u) => u()));
  }, []);

  return (
    <div className="card sheet" ref={scope}>
      <header className="sheet-head" data-tauri-drag-region>
        <span className="sheet-dot" style={{ background: STROKES[color] }} data-tauri-drag-region />
        <span className="sheet-title" data-tauri-drag-region>
          {title}
        </span>
        <button
          className="sheet-close"
          title="Close this board (⌘-click closes all boards)"
          onClick={(e) => {
            // ⌘-click: close every board; a plain click closes only this one.
            if (e.metaKey) void emitTo("board", "board:esc", {}).catch(() => {});
            else void api.closeSheet().catch(() => {});
          }}
        >
          <X size={15} />
        </button>
      </header>
      <div className="board">
      <Canvas
        ref={canvas}
        onGrow={(w, h) => void api.growSheet(w, h).catch(() => {})}
        onAsk={(it) =>
          void emitTo("board", "board:ask", {
            label: it.type === "code" ? `this code: ${(it.text ?? "").split("\n")[0].slice(0, 60)}` : (it.text ?? it.icon ?? it.type).slice(0, 80),
            where: it.type === "model3d" || it.type === "scene" ? "the 3D scene" : `the "${title}" board`,
          }).catch(() => {})
        }
      />
      </div>
    </div>
  );
}
