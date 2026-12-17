// An extra board window. When a lesson splits its picture into panels, each
// panel is drawn on its own board instead of crowding one. The main board
// (Board.tsx) decides what goes where and sends it here; this window just draws
// it, grows when the drawing needs room, and passes questions about a clicked
// part (asked in the chat bubble that opens on it) back to the main board.

import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Check, X } from "lucide-react";
import { AnimatePresence, motion, useAnimate } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, on, type BoardItem } from "../lib/api";
import { useDictation } from "../lib/dictation";
import { Canvas, askName, askWhere, type AskAt, type CanvasHandle } from "./Canvas";
import { PartChat, type PartAsk } from "./PartChat";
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
  // Its number (faint, in the corner) and, once Maven asks, a Keep button.
  const [number, setNumber] = useState<number | null>(null);
  const [offer, setOffer] = useState(false);
  const [kept, setKept] = useState(false);
  const keepIt = async () => {
    if (kept) return;
    const png = await canvas.current?.snapshot().catch(() => undefined);
    void emitTo("board", "board:sheet-keep", { label: me, png, title }).catch(() => {});
  };
  const growing = useRef(false);
  const pending = useRef<BoardItem[]>([]);
  // The chat bubble on a clicked part (the main board answers; it says when it starts).
  const [part, setPartState] = useState<PartAsk | null>(null);
  const partRef = useRef<PartAsk | null>(null);
  const setPart = (p: PartAsk | null) => {
    partRef.current = p;
    setPartState(p);
  };
  const [partQ, setPartQ] = useState("");
  const boardEl = useRef<HTMLDivElement>(null);
  const dict = useDictation();

  function openPart(it: BoardItem, at?: AskAt) {
    const r = boardEl.current?.getBoundingClientRect();
    dict.stop();
    setPartQ("");
    setPart({
      label: askName(it),
      where: askWhere(it, `the "${title}" board`),
      item: it.id,
      part: at?.part,
      x: r && at ? at.x - r.left : (r?.width ?? 400) / 2,
      y: r && at ? at.y - r.top : (r?.height ?? 300) / 3,
    });
  }
  function askPart(question: string) {
    const p = partRef.current;
    if (!p || p.thinking) return;
    const q = question.trim();
    dict.stop();
    setPartQ("");
    setPart({ ...p, thinking: true, asked: q || undefined });
    canvas.current?.busy(p.item ?? null, p.part);
    void emitTo("board", "board:ask", { label: p.label, where: p.where, question: q || undefined, sheet: me }).catch(() => {});
  }
  function closePart() {
    const p = partRef.current;
    if (!p) return;
    setPart(null);
    if (!p.thinking && dict.listening) dict.stop();
  }
  const latest = useRef({ closePart });
  latest.current = { closePart };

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
      on<{ to: string; title?: string; color?: string; number?: number; offerKeep?: boolean }>("sheet:open", (p) => {
        if (p.to !== me) return;
        setTitle(p.title ?? "");
        setNumber(p.number ?? null);
        setOffer(!!p.offerKeep);
        setKept(false);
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
      on<{ to: string; on: boolean }>("sheet:offer-keep", (p) => p.to === me && setOffer(!!p.on)),
      on<{ to: string }>("sheet:kept", (p) => p.to === me && setKept(true)),
      // The main board saves this board as a note: send it the picture.
      on<{ to: string; req: string }>("sheet:snap", (p) => {
        if (p.to !== me) return;
        void (canvas.current?.snapshot() ?? Promise.resolve(undefined))
          .catch(() => undefined)
          .then((png) => emitTo("board", "board:sheet-png", { req: p.req, png }))
          .catch(() => {});
      }),
      // The answer to this board's question has started: the pulse and the bubble go.
      on<{ to: string }>("sheet:part-done", (p) => {
        if (p.to !== me) return;
        canvas.current?.busy(null);
        if (partRef.current?.thinking) setPart(null);
      }),
      // Maven paused or carries on: this board's drawing waits with it.
      on<{ to: string; on: boolean }>("sheet:hold", (p) => p.to === me && canvas.current?.hold(!!p.on)),
      on<{ to: string; items: BoardItem[] }>("sheet:add", (p) => {
        if (p.to !== me) return;
        if (growing.current) pending.current.push(...p.items);
        else canvas.current?.add(p.items);
      }),
      on<{ to: string }>("sheet:close", (p) => {
        if (p.to !== me) return;
        setPart(null);
        setOffer(false);
        setKept(false);
        setNumber(null);
        canvas.current?.clear();
        pending.current = [];
        const el = scope.current as HTMLElement | null;
        if (el) {
          el.style.opacity = "0";
          el.style.transform = "scale(0.04)";
        }
      }),
    ];
    // Esc closes the bubble.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && partRef.current) {
        e.preventDefault();
        latest.current.closePart();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      subs.forEach((s) => void s.then((u) => u()));
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <div className="card sheet" ref={scope}>
      <header className="topbar" data-tauri-drag-region>
        <span className="sheet-title" data-tauri-drag-region>
          <span className="sheet-dot" style={{ background: STROKES[color] }} data-tauri-drag-region />
          {/* A new heading slides the old one away. */}
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={title}
              className="sheet-title-text"
              data-tauri-drag-region
              initial={{ opacity: 0, y: 8, filter: "blur(3px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ type: "spring", stiffness: 360, damping: 30 }}
            >
              {title}
            </motion.span>
          </AnimatePresence>
        </span>
        <button
          className="x-close"
          title="Close this board (⌘-click closes all boards)"
          onClick={(e) => {
            // ⌘-click: close every board; a plain click closes only this one.
            if (e.metaKey) void emitTo("board", "board:esc", {}).catch(() => {});
            else void api.closeSheet().catch(() => {});
          }}
        >
          <X size={14} />
        </button>
      </header>
      <div className="board" ref={boardEl}>
        <Canvas ref={canvas} onGrow={(w, h) => void api.growSheet(w, h).catch(() => {})} onAsk={openPart} />
        {number != null && <div className="board-no">{number}</div>}
        <AnimatePresence>
          {offer && (
            <motion.button
              key="keep"
              className={`keep-pill${kept ? " kept" : ""}`}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={{ type: "spring", stiffness: 320, damping: 26 }}
              disabled={kept}
              onClick={() => void keepIt()}
            >
              {kept ? <Check size={13} /> : null}
              {kept ? "Kept" : "Keep"}
            </motion.button>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {part && (
            <PartChat
              key={`${part.x}:${part.y}:${part.label}`}
              at={part}
              value={partQ}
              onChange={setPartQ}
              onAsk={askPart}
              onClose={closePart}
              listening={dict.listening}
              onMic={() => {
                if (dict.listening) dict.stop();
                else dict.start({ set: (t) => setPartQ(t), done: (t) => askPart(t) });
              }}
            />
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}
