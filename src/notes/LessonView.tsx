// A lesson's revision page: the lesson exactly as Maven taught it, to learn
// again. The text on the left is what was said, in order, cut into sections
// by the board's headings, with formulas, derivations and code set in the
// text. The board on the right is the real board: it rebuilds itself to the
// step you are reading and draws that step's part as you reach it. Scroll,
// click a paragraph, use the arrow keys, or press play to replay the lesson.

import katex from "katex";
import { AnimatePresence, motion, useScroll, useSpring } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  FolderOpen,
  Lightbulb,
  Link2,
  MessageCircleQuestionMark,
  PenLine,
  Play,
  Pause,
  Printer,
  Quote,
  Sparkles,
  Star,
  Trash2,
} from "lucide-react";
import { api, type BoardItem, type NotePage, type Step } from "../lib/api";
import { Canvas, type CanvasHandle } from "../board/Canvas";
import { subjectColor, subjectName } from "../board/BoardHeading";
import { backlinks, when } from "./data";
import { InkLayer, InkTools, PEN_COLORS, type Tool } from "./Ink";
import { boardAt, boardFor, keyTerms, layout, readMinutes, titleAt, type Layout, type PageStep } from "./lesson";
import { MdDoc } from "./Markdown";
import type { Ink, LessonPage, Picture } from "./record";

type Props = {
  entry: NotePage;
  doc: LessonPage;
  save: (d: LessonPage) => void;
  pages: NotePage[];
  starred: boolean;
  onStar: () => void;
  onLink: (target: string) => void;
  onTag: (tag: string) => void;
  onOpen: (path: string) => void;
  onDelete: () => void;
};

const TONES: Record<string, { label: string; icon: typeof Lightbulb } | undefined> = {
  warning: { label: "Watch out", icon: AlertTriangle },
  recap: { label: "In short", icon: BookOpen },
  reveal: { label: "Key idea", icon: Lightbulb },
  excited: { label: "", icon: Sparkles },
};

export function LessonView({ entry, doc, save, pages, starred, onStar, onLink, onTag, onOpen, onDelete }: Props) {
  const lay = useMemo(() => layout(doc), [doc.parts]);
  const terms = useMemo(() => keyTerms(doc), [doc.parts]);
  const [g, setG] = useState(0);
  const [pinned, setPinned] = useState<string | null>(null); // a board tab picked by hand
  const [playing, setPlaying] = useState(false);
  const [notesEdit, setNotesEdit] = useState(false);
  const [inking, setInking] = useState(false);
  const [tool, setTool] = useState<Tool>({ kind: "pen", color: PEN_COLORS[0] });
  const [redo, setRedo] = useState<Ink[][]>([]);
  const scroller = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(0);
  const total = lay.steps.length;
  const color = subjectColor(doc.domain);
  const { scrollYProgress } = useScroll({ container: scroller });
  const progress = useSpring(scrollYProgress, { stiffness: 260, damping: 40 });

  // Which paragraph is being read: the one at about a third of the way down.
  const onScroll = useCallback(() => {
    if (performance.now() < autoScroll.current) return;
    const el = scroller.current;
    if (!el) return;
    const line = el.getBoundingClientRect().top + el.clientHeight * 0.36;
    let best = -1;
    for (const p of el.querySelectorAll<HTMLElement>("[data-g]")) {
      if (p.getBoundingClientRect().top <= line) best = Number(p.dataset.g);
      else break;
    }
    if (best < 0) best = 0;
    setG((cur) => (cur === best ? cur : best));
    setPinned(null);
  }, []);

  const goTo = useCallback(
    (k: number, scroll = true) => {
      const n = Math.max(0, Math.min(total - 1, k));
      setG(n);
      setPinned(null);
      if (scroll) {
        const p = scroller.current?.querySelector<HTMLElement>(`[data-g="${n}"]`);
        if (p) {
          autoScroll.current = performance.now() + 700;
          p.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    },
    [total],
  );

  // Replay: one step after another, at about the pace it was spoken.
  useEffect(() => {
    if (!playing) return;
    if (g >= total - 1) {
      const t = window.setTimeout(() => setPlaying(false), 1500);
      return () => window.clearTimeout(t);
    }
    const words = (lay.steps[g]?.step.say ?? "").split(/\s+/).length;
    const t = window.setTimeout(() => goTo(g + 1), Math.min(9000, 1400 + words * 330));
    return () => window.clearTimeout(t);
  }, [playing, g, total, lay.steps, goTo]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea")) return;
      if (inking && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redoInk();
        else undoInk();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "ArrowDown" || e.key === "j" || e.key === "ArrowRight") {
        e.preventDefault();
        goTo(g + 1);
      } else if (e.key === "ArrowUp" || e.key === "k" || e.key === "ArrowLeft") {
        e.preventDefault();
        goTo(g - 1);
      } else if (e.key === " ") {
        e.preventDefault();
        setPlaying((p) => !p);
      } else if (e.key === "Escape" && inking) setInking(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const ink = doc.ink ?? [];
  const setInk = (s: Ink[]) => {
    setRedo([]);
    save({ ...doc, ink: s });
  };
  const undoInk = () => {
    if (!ink.length) return;
    setRedo((r) => [...r, ink.slice(-1)]);
    save({ ...doc, ink: ink.slice(0, -1) });
  };
  const redoInk = () => {
    const last = redo[redo.length - 1];
    if (!last) return;
    setRedo((r) => r.slice(0, -1));
    save({ ...doc, ink: [...ink, ...last] });
  };

  const links = useMemo(() => backlinks(pages, entry), [pages, entry]);
  const related = useMemo(
    () => pages.filter((p) => p.kind === "lesson" && p.path !== entry.path && doc.domain && p.domain === doc.domain).sort((a, b) => b.modified - a.modified).slice(0, 4),
    [pages, entry.path, doc.domain],
  );
  let n = 0;

  return (
    <div className="lv" ref={scroller} onScroll={onScroll}>
      <motion.div className="lv-progress" style={{ scaleX: progress, background: color }} />
      <header className="lv-hero">
        <motion.div className="lv-kicker" style={{ color }} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.05 }}>
          <span className="lv-dot" style={{ background: color }} />
          {subjectName(doc.domain) || "Lesson"}
          {doc.level && <span className="lv-level">{doc.level}</span>}
        </motion.div>
        <motion.h1 className="lv-title" layoutId={`title-${entry.path}`} transition={{ type: "spring", stiffness: 300, damping: 34 }}>
          {doc.title}
        </motion.h1>
        <motion.div className="lv-meta" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.12 }}>
          <span>{when(doc.created)}</span>
          <span className="lv-sep" />
          <span>
            <Clock size={13} /> {readMinutes(doc)} min read
          </span>
          <span className="lv-sep" />
          <span>{total} steps</span>
          {(doc.source?.doc || doc.source?.app) && (
            <>
              <span className="lv-sep" />
              <span className="lv-from" title={doc.source.location ?? ""}>
                from {doc.source.doc || doc.source.app}
              </span>
            </>
          )}
        </motion.div>
        <motion.div className="lv-actions" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.16 }}>
          <button className="lv-btn primary" onClick={() => (g >= total - 1 ? (goTo(0), setPlaying(true)) : setPlaying((p) => !p))}>
            {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? "Pause" : g > 0 && g < total - 1 ? "Resume" : "Replay lesson"}
          </button>
          <button className={`lv-btn${inking ? " on" : ""}`} onClick={() => setInking((v) => !v)} title="Write on the page">
            <PenLine size={14} /> Pen
          </button>
          <button className={`lv-btn icon${starred ? " starred" : ""}`} onClick={onStar} title={starred ? "Unstar" : "Star"}>
            <motion.span key={String(starred)} initial={{ scale: 0.6, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: "spring", stiffness: 500, damping: 18 }}>
              <Star size={15} fill={starred ? "currentColor" : "none"} />
            </motion.span>
          </button>
          <button className="lv-btn icon" onClick={() => window.print()} title="Print or save as PDF">
            <Printer size={15} />
          </button>
          <button className="lv-btn icon" onClick={() => void api.notesReveal(entry.path)} title="Show in Finder">
            <FolderOpen size={15} />
          </button>
          <button className="lv-btn icon danger" onClick={onDelete} title="Delete page">
            <Trash2 size={15} />
          </button>
        </motion.div>
        {doc.source?.selection && (
          <motion.blockquote className="lv-asked" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.2 }}>
            <Quote size={14} />
            <span>{doc.source.selection.length > 280 ? `${doc.source.selection.slice(0, 277)}…` : doc.source.selection}</span>
          </motion.blockquote>
        )}
      </header>

      <div className="lv-body">
        <article className="lv-text">
          <InkLayer strokes={ink} active={inking} tool={tool} onChange={setInk} />
          {lay.sections.map((sec, si) => {
            const numbered = !!sec.title && sec.kind === "lesson";
            if (numbered) n++;
            return (
              <motion.section
                key={si}
                className={`lv-sec ${sec.kind}`}
                initial={{ opacity: 0, y: 18 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(si, 6) * 0.05 + 0.1, type: "spring", stiffness: 260, damping: 30 }}
              >
                {sec.ask && (
                  <div className="lv-q">
                    <MessageCircleQuestionMark size={15} />
                    <div>
                      <div className="lv-q-k">You asked</div>
                      <div className="lv-q-t">{sec.ask}</div>
                    </div>
                  </div>
                )}
                {sec.title && (
                  <h2 className="lv-h2">
                    {numbered && <span className="lv-num" style={{ color }}>{String(n).padStart(2, "0")}</span>}
                    {sec.title}
                  </h2>
                )}
                {sec.steps.map((ps) => (
                  <Para key={ps.g} ps={ps} active={ps.g === g} done={ps.g < g} terms={terms} color={color} onClick={() => goTo(ps.g, false)} />
                ))}
              </motion.section>
            );
          })}

          {doc.sources?.length > 0 && (
            <section className="lv-sources">
              <h3>
                <Link2 size={15} /> Sources
              </h3>
              <div className="lv-src-list">
                {doc.sources.map((s, k) => {
                  let host = s.url;
                  try {
                    host = new URL(s.url).hostname.replace(/^www\./, "");
                  } catch {
                    /* keep the url */
                  }
                  return (
                    <motion.button key={s.url} className="lv-src" onClick={() => void api.openUrl(s.url).catch(() => {})} whileHover={{ y: -2 }} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: k * 0.04 }}>
                      <span className="lv-src-ico">{host[0]?.toUpperCase()}</span>
                      <span className="lv-src-t">
                        <b>{s.title || host}</b>
                        <i>{host}</i>
                      </span>
                      <ExternalLink size={13} />
                    </motion.button>
                  );
                })}
              </div>
            </section>
          )}

          <section className="lv-notes">
            <h3>
              <PenLine size={15} /> My notes
              {!notesEdit && (
                <button className="lv-link" onClick={() => setNotesEdit(true)}>
                  {doc.notes?.trim() ? "Edit" : "Add"}
                </button>
              )}
              {notesEdit && (
                <button className="lv-link" onClick={() => setNotesEdit(false)}>
                  Done
                </button>
              )}
            </h3>
            <MdDoc
              value={doc.notes ?? ""}
              onChange={(v) => save({ ...doc, notes: v })}
              editing={notesEdit}
              setEditing={setNotesEdit}
              pages={pages}
              at={entry.path}
              onLink={onLink}
              onTag={onTag}
              placeholder="Your own notes on this lesson: what clicked, what to remember. [[ links another page, #exam tags it."
            />
          </section>

          {(links.length > 0 || related.length > 0) && (
            <section className="lv-links">
              {links.length > 0 && (
                <div>
                  <h3>Linked from</h3>
                  {links.map((p) => (
                    <button key={p.path} className="lv-linkrow" onClick={() => onOpen(p.path)}>
                      <Link2 size={13} /> {p.title}
                    </button>
                  ))}
                </div>
              )}
              {related.length > 0 && (
                <div>
                  <h3>More in {subjectName(doc.domain)}</h3>
                  {related.map((p) => (
                    <button key={p.path} className="lv-linkrow" onClick={() => onOpen(p.path)}>
                      <BookOpen size={13} /> {p.title}
                    </button>
                  ))}
                </div>
              )}
            </section>
          )}
          <div className="lv-end" />
        </article>

        <aside className="lv-stage-wrap">
          <Stage lay={lay} g={g} pinned={pinned} setPinned={setPinned} color={color} />
          <div className="lv-stepper">
            <button onClick={() => goTo(g - 1)} disabled={g <= 0} title="Previous step (↑)">
              <ChevronUp size={16} />
            </button>
            <div className="lv-track" onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              goTo(Math.round(((e.clientX - r.left) / r.width) * (total - 1)));
            }}>
              <motion.div className="lv-fill" style={{ background: color }} animate={{ width: `${total > 1 ? (g / (total - 1)) * 100 : 100}%` }} transition={{ type: "spring", stiffness: 300, damping: 36 }} />
              {lay.steps.map((s) => (
                <span key={s.g} className={`lv-tick${s.g <= g ? " done" : ""}${s.board ? " drew" : ""}`} style={{ left: `${total > 1 ? (s.g / (total - 1)) * 100 : 0}%` }} />
              ))}
            </div>
            <span className="lv-count">
              {g + 1} / {total}
            </span>
            <button onClick={() => goTo(g + 1)} disabled={g >= total - 1} title="Next step (↓)">
              <ChevronDown size={16} />
            </button>
          </div>
        </aside>
      </div>
      <AnimatePresence>
        {inking && <InkTools tool={tool} setTool={setTool} onUndo={undoInk} onRedo={redoInk} canUndo={ink.length > 0} canRedo={redo.length > 0} onDone={() => setInking(false)} />}
      </AnimatePresence>
    </div>
  );
}

/** One step: what was said, styled by its tone, with its formulas and code set in the text. */
function Para({ ps, active, done, terms, color, onClick }: { ps: PageStep; active: boolean; done: boolean; terms: string[]; color: string; onClick: () => void }) {
  const tone = TONES[ps.step.tone ?? ""];
  const say = ps.step.say?.trim() ?? "";
  const callout = tone && tone.label;
  const Icon = tone?.icon;
  return (
    <div className={`lv-p${active ? " active" : ""}${done ? " done" : ""}${callout ? ` callout ${ps.step.tone}` : ""}`} data-g={ps.g} onClick={onClick}>
      <motion.span className="lv-bar" style={{ background: color }} animate={{ scaleY: active ? 1 : 0, opacity: active ? 1 : 0 }} transition={{ type: "spring", stiffness: 420, damping: 32 }} />
      {callout && Icon && (
        <div className="lv-tone">
          <Icon size={13} /> {tone.label}
        </div>
      )}
      {say && <p>{emphasise(say, terms)}</p>}
      {ps.inline.map((it, k) => (
        <Inline key={k} it={it} />
      ))}
    </div>
  );
}

/** Names of things on the board, in bold where the text first says them. */
function emphasise(text: string, terms: string[]): React.ReactNode {
  if (!terms.length) return text;
  const re = new RegExp(`\\b(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i");
  const out: React.ReactNode[] = [];
  let rest = text;
  const used = new Set<string>();
  for (let k = 0; k < 4; k++) {
    const m = re.exec(rest);
    if (!m || used.has(m[1].toLowerCase())) break;
    used.add(m[1].toLowerCase());
    out.push(rest.slice(0, m.index), <strong key={k}>{m[1]}</strong>);
    rest = rest.slice(m.index + m[1].length);
  }
  out.push(rest);
  return out;
}

function Tex({ src, display }: { src: string; display?: boolean }) {
  const html = useMemo(() => {
    try {
      return katex.renderToString(src, { displayMode: !!display, throwOnError: false });
    } catch {
      return src;
    }
  }, [src, display]);
  return <span className={display ? "lv-tex d" : "lv-tex"} dangerouslySetInnerHTML={{ __html: html }} />;
}

function Inline({ it }: { it: BoardItem }) {
  const x = it as BoardItem & { lines?: { latex?: string; text?: string; why?: string; box?: boolean }[] };
  const pic = (it as { picture?: Picture }).picture;
  if (pic) {
    const cap = pic.caption || it.text;
    return (
      <figure className="lv-pic">
        <img src={pic.image} alt={cap || pic.title || pic.query} loading="lazy" />
        {(cap || pic.credit || pic.url) && (
          <figcaption>
            {cap && <span>{cap}</span>}
            {(pic.credit || pic.url) && (
              <button className="lv-pic-src" onClick={() => pic.url && api.openUrl(pic.url)} disabled={!pic.url}>
                {pic.credit || pic.title || "Source"}
              </button>
            )}
          </figcaption>
        )}
      </figure>
    );
  }
  if (it.type === "formula") {
    const src = it.latex ?? it.text ?? "";
    return src ? (
      <div className="lv-formula">
        <Tex src={src} display />
        {it.label && <div className="lv-cap">{it.label}</div>}
      </div>
    ) : null;
  }
  if (it.type === "derive" && Array.isArray(x.lines)) {
    return (
      <div className="lv-derive">
        {x.lines.map((l, k) => (
          <div key={k} className={`lv-dl${l.box ? " box" : ""}`}>
            <div className="lv-dl-m">{l.latex ? <Tex src={l.latex} display /> : <span>{l.text}</span>}</div>
            {l.why && <div className="lv-dl-why">{l.why}</div>}
          </div>
        ))}
      </div>
    );
  }
  if (it.type === "code" && it.text) {
    const marked = new Set(it.highlight ?? []);
    return (
      <pre className="lv-code" data-lang={it.lang ?? ""}>
        {it.text.split("\n").map((line, k) => (
          <div key={k} className={marked.has(k + 1) ? "hl" : ""}>
            <span className="ln">{k + 1}</span>
            {line || " "}
          </div>
        ))}
      </pre>
    );
  }
  if (it.type === "table" && it.rows?.length) {
    return (
      <table className="lv-table">
        <tbody>
          {it.rows.map((r, k) => (
            <tr key={k}>{r.map((c, j) => (k === 0 ? <th key={j}>{c}</th> : <td key={j}>{c}</td>))}</tr>
          ))}
        </tbody>
      </table>
    );
  }
  return null;
}

/** The real board, rebuilt to the step being read; that step's part is drawn live. */
function Stage({ lay, g, pinned, setPinned, color }: { lay: Layout; g: number; pinned: string | null; setPinned: (id: string | null) => void; color: string }) {
  const canvas = useRef<CanvasHandle>(null);
  const shown = pinned ?? boardFor(lay, g);
  const board = lay.boards.find((b) => b.id === shown) ?? lay.boards[0];
  const last = useRef<{ id: string; g: number } | null>(null);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !board) return;
    const { before, now } = boardAt(board, g);
    const prev = last.current;
    last.current = { id: board.id, g };
    // The next step on the same board: just draw what it adds.
    if (prev && prev.id === board.id && prev.g === g - 1) {
      if (now.length) c.add(now);
      return;
    }
    // Anywhere else: everything before it at once, then this step drawn live.
    c.clear();
    if (before.length) {
      c.add(before);
      c.set(c.items());
    }
    if (now.length) c.add(now);
  }, [board, g]);
  const empty = !board || !board.adds.some((a) => a.g <= g);
  const title = board ? titleAt(board, g) : "";
  return (
    <div className="lv-stage">
      {lay.boards.length > 1 && (
        <div className="lv-tabs">
          {lay.boards.map((b, k) => (
            <button key={b.id} className={b.id === board?.id ? "on" : ""} onClick={() => setPinned(b.id)} title={titleAt(b, g)}>
              {b.id === board?.id && <motion.span className="lv-tab-bg" layoutId="lv-tab" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
              <span className="lv-tab-n">{k + 1}</span>
              <span className="lv-tab-t">{titleAt(b, g) || `Board ${k + 1}`}</span>
            </button>
          ))}
        </div>
      )}
      <div className="lv-board-head">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div key={title} className="lv-board-title" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ type: "spring", stiffness: 360, damping: 30 }}>
            <span className="lv-dot" style={{ background: color }} />
            {title}
          </motion.div>
        </AnimatePresence>
      </div>
      <div className="board lv-board">
        <Canvas ref={canvas} />
        <AnimatePresence>
          {empty && (
            <motion.div className="lv-board-empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              Nothing drawn yet at this step
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

export type { Step };
