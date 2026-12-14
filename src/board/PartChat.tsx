// A small chat bubble that opens where you click a part of a drawing: ask
// anything about that part, or tap a ready question. While Maven works on the
// answer the bubble says so, and the part itself pulses (Canvas.busy).

import { Mic, SendHorizontal, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Key } from "./Key";

/** A clicked part: what it is, where it was clicked (inside the bubble's
 *  container), and, once asked, what was asked. */
export type PartAsk = {
  label: string;
  where: string;
  /** The board item it belongs to, and for a scene the part's own id. */
  item?: string;
  part?: string;
  x: number;
  y: number;
  thinking?: boolean;
  asked?: string;
};

/** Ready questions; an empty one means "explain this part". */
export const QUICK_ASKS = [
  { label: "Explain this", q: "" },
  { label: "How it connects", q: "How does it connect to the rest, step by step?" },
  { label: "Show an example", q: "Walk me through a concrete example with real values." },
];

/** The part's name as the bubble shows it. */
export const partTitle = (label: string) => label.replace(/^this code: /, "Code: ");

const W = 300;
const GAP = 14;

export function PartChat({
  at,
  value,
  onChange,
  onAsk,
  onClose,
  listening,
  onMic,
}: {
  at: PartAsk;
  value: string;
  onChange: (v: string) => void;
  onAsk: (question: string) => void;
  onClose: () => void;
  listening?: boolean;
  onMic?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number; tail: number; up: boolean } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // Beside the click and inside the board: below it, or above when there's no room.
  useLayoutEffect(() => {
    const el = box.current;
    const host = el?.offsetParent as HTMLElement | null;
    if (!el || !host) return;
    const bw = host.clientWidth;
    const bh = host.clientHeight;
    const h = el.offsetHeight;
    const left = Math.round(Math.min(Math.max(10, at.x - 34), Math.max(10, bw - W - 10)));
    const below = at.y + GAP + h <= bh - 8;
    const up = !below && at.y - GAP - h >= 8;
    const top = Math.round(below ? at.y + GAP : up ? at.y - GAP - h : Math.max(8, bh - h - 8));
    const tail = below || up ? Math.min(Math.max(18, at.x - left), W - 18) : -1;
    setPlace((p) => (p && p.left === left && p.top === top && p.tail === tail && p.up === up ? p : { left, top, tail, up }));
  });

  // Ready to type as soon as it's placed (it can't take focus while hidden for measuring).
  const placed = place !== null;
  useEffect(() => {
    if (placed && !at.thinking) input.current?.focus();
  }, [placed, at.label, at.x, at.y, at.thinking]);

  // A click anywhere else closes it (a click on another part opens a new one there).
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) close.current();
    };
    const t = setTimeout(() => document.addEventListener("pointerdown", down, true), 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down, true);
    };
  }, []);

  const tail = place?.tail ?? 24;
  return (
    <motion.div
      ref={box}
      className={`part-chat${at.thinking ? " pc-waiting" : ""}${place?.up ? " up" : ""}`}
      style={
        {
          left: place?.left ?? at.x,
          top: place?.top ?? at.y,
          width: W,
          visibility: place ? "visible" : "hidden",
          transformOrigin: `${tail}px ${place?.up ? "100%" : "0%"}`,
          "--tail": `${tail}px`,
        } as React.CSSProperties
      }
      initial={{ opacity: 0, scale: 0.9 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.12 } }}
      transition={{ type: "spring", stiffness: 520, damping: 30, mass: 0.7 }}
      role="dialog"
      aria-label={`Ask about ${partTitle(at.label)}`}
    >
      {place && place.tail >= 0 && <span className="pc-tail" aria-hidden />}
      <div className="pc-head">
        <span className="pc-dot" aria-hidden />
        <span className="pc-label" title={partTitle(at.label)}>
          {partTitle(at.label)}
        </span>
        <button className="pc-x" title="Close (Esc)" aria-label="Close" onClick={onClose}>
          <X size={13} />
        </button>
      </div>
      {at.thinking ? (
        <div className="pc-think" role="status" aria-live="polite">
          <span className="pc-dots" aria-hidden>
            {[0, 1, 2].map((k) => (
              <motion.i key={k} animate={{ y: [0, -5, 0], opacity: [0.35, 1, 0.35] }} transition={{ repeat: Infinity, duration: 0.85, delay: k * 0.13, ease: "easeInOut" }} />
            ))}
          </span>
          <span className="pc-think-t">
            Maven is thinking
            {at.asked ? (
              <>
                {" about "}
                <q>{at.asked}</q>
              </>
            ) : (
              " about this part"
            )}
            …
          </span>
        </div>
      ) : (
        <>
          <div className="pc-quick">
            {QUICK_ASKS.map((c) => (
              <button key={c.label} type="button" className="pc-chip" onClick={() => onAsk(c.q)}>
                {c.label}
              </button>
            ))}
          </div>
          <form
            className="pc-ask"
            onSubmit={(e) => {
              e.preventDefault();
              onAsk(value);
            }}
          >
            <input ref={input} value={value} onChange={(e) => onChange(e.target.value)} placeholder={listening ? "Listening…" : "Ask anything about it…"} spellCheck={false} />
            {onMic && (
              <Key round small on={listening} className={`mic${listening ? " live" : ""}`} title={listening ? "Stop listening" : "Ask by voice"} onClick={onMic}>
                <Mic size={14} />
              </Key>
            )}
            <Key round small tone="peach" submit title={value.trim() ? "Ask (Enter)" : "Explain this (Enter)"}>
              <SendHorizontal size={14} />
            </Key>
          </form>
        </>
      )}
    </motion.div>
  );
}
