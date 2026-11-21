// Maven's mark: one hand-drawn loop (a lasso, the way you ask Maven about
// anything on screen) and the warm dot of the pen that drew it. No lettering.
// It draws itself in; while Maven is thinking the dot travels the loop.

import { motion } from "motion/react";

export const LOOP =
  "M8.6 25.2C10 22.6 11.4 21 12.7 19.9C7.6 16.7 8.3 8.6 15.2 6.7C22.3 4.8 27.5 8.7 26.2 13.6C24.9 18.3 18.6 21.4 12.7 19.9";
const DOT = { x: 8.6, y: 25.2 };

export function Mark({ size = 20, busy = false, ink = "currentColor", dot = "#d97757", draw = true }: { size?: number; busy?: boolean; ink?: string; dot?: string; draw?: boolean }) {
  return (
    <motion.svg width={size} height={size} viewBox="0 0 32 32" fill="none" whileHover="hover" initial="from" animate="to" style={{ overflow: "visible" }} aria-hidden>
      <motion.path
        d={LOOP}
        stroke={ink}
        strokeWidth={2.6}
        strokeLinecap="round"
        strokeLinejoin="round"
        variants={{
          from: { pathLength: draw ? 0 : 1 },
          to: { pathLength: 1, transition: { duration: 0.9, ease: [0.65, 0, 0.35, 1] } },
          hover: { pathLength: [0, 1], transition: { duration: 0.8, ease: [0.65, 0, 0.35, 1] } },
        }}
      />
      {busy ? (
        <circle r={2.9} fill={dot} style={{ offsetPath: `path("${LOOP}")`, animation: "mark-travel 1.6s cubic-bezier(.65,0,.35,1) infinite" } as React.CSSProperties} />
      ) : (
        <motion.circle
          cx={DOT.x}
          cy={DOT.y}
          r={2.9}
          fill={dot}
          variants={{ from: { scale: draw ? 0 : 1 }, to: { scale: 1, transition: { type: "spring", stiffness: 500, damping: 18, delay: draw ? 0.75 : 0 } } }}
          style={{ transformOrigin: `${DOT.x}px ${DOT.y}px` }}
        />
      )}
      <style>{"@keyframes mark-travel { from { offset-distance: 0% } to { offset-distance: 100% } }"}</style>
    </motion.svg>
  );
}
