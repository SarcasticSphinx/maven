// The heading at the top of a board: the topic the lesson named, written in
// word by word with a hand-drawn underline. A new part of the lesson (a
// "heading" item) slides the old heading away and writes the new one.

import { AnimatePresence, motion } from "motion/react";

const SUBJECT_COLORS = ["#c96442", "#3b7dd8", "#2f9e6e", "#8a5cd6", "#d08a1f", "#d0496b", "#1f9bb0", "#6b7f2a", "#b0562f", "#4f5bd5"];
// The usual subjects get colours that stay apart from each other.
const KNOWN: Record<string, string> = {
  algorithms: "#3b7dd8", "data-structures": "#1f9bb0", networks: "#2f9e6e", networking: "#2f9e6e", security: "#d0496b",
  systems: "#6b7f2a", "operating-systems": "#6b7f2a", databases: "#b0562f", ai: "#8a5cd6", "machine-learning": "#8a5cd6",
  calculus: "#c96442", algebra: "#d08a1f", "linear-algebra": "#4f5bd5", geometry: "#2f9e6e", probability: "#d0496b",
  statistics: "#d0496b", "discrete-math": "#1f9bb0", "number-theory": "#b0562f", physics: "#4f5bd5",
};

/** The same subject always gets the same colour (on the board and in the notes library). */
export function subjectColor(domain?: string | null): string {
  if (!domain) return SUBJECT_COLORS[0];
  const key = domain.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (KNOWN[key]) return KNOWN[key];
  let h = 7;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return SUBJECT_COLORS[h % SUBJECT_COLORS.length];
}

export function subjectName(domain?: string | null): string {
  return (domain ?? "")
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(" ");
}

export function BoardHeading({ text, domain, n }: { text: string; domain?: string; n: number }) {
  const words = text.split(/\s+/);
  const color = subjectColor(domain);
  return (
    <motion.div
      className="board-heading"
      data-tauri-drag-region
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: "auto", opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ type: "spring", stiffness: 260, damping: 30 }}
    >
      <AnimatePresence mode="popLayout" initial={true}>
        <motion.div
          key={n}
          className="bh-inner"
          data-tauri-drag-region
          initial={{ opacity: 1 }}
          exit={{ opacity: 0, y: -14, filter: "blur(3px)", transition: { duration: 0.22 } }}
        >
          {domain && (
            <motion.div
              className="bh-kicker"
              style={{ color }}
              data-tauri-drag-region
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.05, duration: 0.3 }}
            >
              <span className="bh-dot" style={{ background: color }} />
              {subjectName(domain)}
            </motion.div>
          )}
          <h1 className="bh-title" data-tauri-drag-region>
            {words.map((w, k) => (
              <motion.span
                key={k}
                className="bh-word"
                data-tauri-drag-region
                initial={{ opacity: 0, y: 9, filter: "blur(4px)" }}
                animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                transition={{ delay: 0.08 + k * 0.055, type: "spring", stiffness: 380, damping: 28 }}
              >
                {w}
                {k < words.length - 1 ? " " : ""}
              </motion.span>
            ))}
          </h1>
          <svg className="bh-line" viewBox="0 0 200 8" preserveAspectRatio="none" aria-hidden>
            <motion.path
              d="M2 5.2 C 40 2.4, 90 6.6, 130 3.8 S 186 4.4, 198 3.2"
              fill="none"
              stroke={color}
              strokeWidth={2.4}
              strokeLinecap="round"
              initial={{ pathLength: 0, opacity: 0.9 }}
              animate={{ pathLength: 1, opacity: 0.85 }}
              transition={{ delay: 0.12 + words.length * 0.055, duration: 0.55, ease: [0.3, 0.7, 0.2, 1] }}
            />
          </svg>
        </motion.div>
      </AnimatePresence>
    </motion.div>
  );
}
