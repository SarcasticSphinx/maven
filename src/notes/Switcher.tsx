// ⌘K: jump to any page by name or by what it says, or make a new one.

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { FilePlus2, FileText, Folder, GraduationCap, Search } from "lucide-react";
import type { NotePage, NotesListing } from "../lib/api";
import { subjectColor } from "../board/BoardHeading";
import { dirname, fuzzy, snippet, when } from "./data";

type Hit = { kind: "page"; p: NotePage; s: number; body?: string } | { kind: "folder"; path: string; name: string; s: number } | { kind: "new"; title: string; s: number };

export function Switcher({ open, listing, onClose, onPage, onFolder, onNew }: { open: boolean; listing: NotesListing | null; onClose: () => void; onPage: (path: string) => void; onFolder: (path: string) => void; onNew: (title: string) => void }) {
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) {
      setQ("");
      setPick(0);
      setTimeout(() => input.current?.focus(), 20);
    }
  }, [open]);
  const hits = useMemo<Hit[]>(() => {
    if (!listing) return [];
    const pages = listing.pages;
    if (!q.trim()) return [...pages].sort((a, b) => b.modified - a.modified).slice(0, 8).map((p) => ({ kind: "page" as const, p, s: 1 }));
    const out: Hit[] = [];
    for (const p of pages) {
      const t = fuzzy(q, p.title) * 2;
      const inBody = p.text.toLowerCase().includes(q.trim().toLowerCase());
      const s = Math.max(t, inBody ? 40 : 0, p.tags.some((x) => x.includes(q.toLowerCase().replace(/^#/, ""))) ? 50 : 0);
      if (s > 0) out.push({ kind: "page", p, s, body: t ? undefined : snippet(p.text, q) });
    }
    for (const f of listing.folders) {
      const s = fuzzy(q, f.name);
      if (s > 0) out.push({ kind: "folder", path: f.path, name: f.name, s: s * 1.5 });
    }
    out.sort((a, b) => b.s - a.s);
    const res = out.slice(0, 9);
    if (!pages.some((p) => p.title.toLowerCase() === q.trim().toLowerCase())) res.push({ kind: "new", title: q.trim(), s: 0 });
    return res;
  }, [q, listing]);
  useEffect(() => setPick(0), [q]);
  const choose = (h: Hit) => {
    onClose();
    if (h.kind === "page") onPage(h.p.path);
    else if (h.kind === "folder") onFolder(h.path);
    else onNew(h.title);
  };
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="sw-back" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} onMouseDown={onClose}>
          <motion.div
            className="sw"
            initial={{ opacity: 0, y: -18, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.98 }}
            transition={{ type: "spring", stiffness: 480, damping: 36 }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="sw-in">
              <Search size={17} />
              <input
                ref={input}
                value={q}
                placeholder="Search lessons, pages, folders… or type a new page's name"
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") onClose();
                  else if (e.key === "ArrowDown") (e.preventDefault(), setPick((p) => Math.min(hits.length - 1, p + 1)));
                  else if (e.key === "ArrowUp") (e.preventDefault(), setPick((p) => Math.max(0, p - 1)));
                  else if (e.key === "Enter" && hits[pick]) choose(hits[pick]);
                }}
              />
              <kbd>esc</kbd>
            </div>
            <div className="sw-list">
              {!q.trim() && hits.length > 0 && <div className="sw-h">Recent</div>}
              {hits.map((h, k) => (
                <motion.button
                  key={h.kind === "page" ? h.p.path : h.kind === "folder" ? `f:${h.path}` : "new"}
                  className={`sw-row${k === pick ? " on" : ""}`}
                  onMouseEnter={() => setPick(k)}
                  onClick={() => choose(h)}
                  initial={{ opacity: 0, x: -6 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: Math.min(k, 8) * 0.018 }}
                >
                  {k === pick && <motion.span className="sw-sel" layoutId="sw-sel" transition={{ type: "spring", stiffness: 600, damping: 40 }} />}
                  {h.kind === "page" ? (
                    <>
                      <span className="sw-ico" style={{ color: h.p.kind === "lesson" ? subjectColor(h.p.domain) : undefined }}>
                        {h.p.kind === "lesson" ? <GraduationCap size={16} /> : <FileText size={16} />}
                      </span>
                      <span className="sw-t">
                        <b>{h.p.title}</b>
                        <i>{h.body ?? (dirname(h.p.path) || "Library")}</i>
                      </span>
                      <span className="sw-w">{when(h.p.modified)}</span>
                    </>
                  ) : h.kind === "folder" ? (
                    <>
                      <span className="sw-ico">
                        <Folder size={16} />
                      </span>
                      <span className="sw-t">
                        <b>{h.name}</b>
                        <i>{h.path}</i>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="sw-ico new">
                        <FilePlus2 size={16} />
                      </span>
                      <span className="sw-t">
                        <b>Create “{h.title}”</b>
                        <i>A new page</i>
                      </span>
                    </>
                  )}
                </motion.button>
              ))}
              {!hits.length && <div className="sw-none">Nothing in your library yet.</div>}
            </div>
            <div className="sw-foot">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>↵</kbd> open
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
