// A Markdown page you can read and write: rendered when reading ([[links]]
// open pages, #tags filter the library, checkboxes tick), plain text when
// writing, with "[[" suggesting the pages you can link to.

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NotePage } from "../lib/api";
import { dirname, fuzzy, resolveLink } from "./data";
import { render } from "./markdown";
import { api } from "../lib/api";

type Props = {
  value: string;
  onChange: (v: string) => void;
  editing: boolean;
  setEditing?: (on: boolean) => void;
  pages: NotePage[];
  /** Where the page lives (relative pictures are found from here). */
  at?: string;
  onLink: (target: string) => void;
  onTag: (tag: string) => void;
  placeholder?: string;
  className?: string;
};

export function MdDoc({ value, onChange, editing, setEditing, pages, at, onLink, onTag, placeholder, className }: Props) {
  const html = useMemo(() => render(value, (t) => !!resolveLink(pages, t)), [value, pages]);
  const view = useRef<HTMLDivElement>(null);

  // Pictures kept beside the page (a board saved as PNG) are read from the library.
  useEffect(() => {
    const el = view.current;
    if (!el || editing) return;
    for (const img of el.querySelectorAll<HTMLImageElement>("img")) {
      const src = img.getAttribute("src") ?? "";
      if (!src || /^(data:|https?:)/.test(src)) continue;
      const dir = at ? dirname(at) : "";
      const path = decodeURI(dir ? `${dir}/${src}` : src);
      img.removeAttribute("src");
      void api.notesImage(path).then((d) => (img.src = d)).catch(() => {});
    }
  }, [html, editing, at]);

  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const wiki = t.closest<HTMLElement>("[data-wiki]");
    if (wiki) {
      e.preventDefault();
      onLink(wiki.dataset.wiki!);
      return;
    }
    const tag = t.closest<HTMLElement>("[data-tag]");
    if (tag) {
      e.preventDefault();
      onTag(tag.dataset.tag!);
      return;
    }
    const a = t.closest<HTMLAnchorElement>("a[href]");
    if (a && /^https?:/.test(a.href)) {
      e.preventDefault();
      void api.openUrl(a.href).catch(() => window.open(a.href, "_blank"));
      return;
    }
    if (t instanceof HTMLInputElement && t.type === "checkbox") {
      // Tick the n-th checkbox in the source.
      const boxes = [...(view.current?.querySelectorAll('input[type="checkbox"]') ?? [])];
      const n = boxes.indexOf(t);
      let k = -1;
      onChange(value.replace(/^(\s*[-*+] \[)( |x|X)(\])/gm, (m, a, x, b) => (++k === n ? `${a}${x === " " ? "x" : " "}${b}` : m)));
    }
  };

  return (
    <div className={`md ${className ?? ""}`}>
      <AnimatePresence mode="wait" initial={false}>
        {editing ? (
          <motion.div key="edit" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
            <Editor value={value} onChange={onChange} pages={pages} placeholder={placeholder} onDone={() => setEditing?.(false)} />
          </motion.div>
        ) : (
          <motion.div key="read" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.12 }}>
            {value.replace(/^\s*# [^\n]*\n?/, "").trim() ? (
              <div ref={view} className="md-view" onClick={onClick} onDoubleClick={() => setEditing?.(true)} dangerouslySetInnerHTML={{ __html: html }} />
            ) : (
              <button className="md-empty" onClick={() => setEditing?.(true)}>
                {placeholder ?? "Empty page. Click to write."}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Editor({ value, onChange, pages, placeholder, onDone }: { value: string; onChange: (v: string) => void; pages: NotePage[]; placeholder?: string; onDone: () => void }) {
  const ta = useRef<HTMLTextAreaElement>(null);
  const [suggest, setSuggest] = useState<{ q: string; at: number; pick: number } | null>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 4}px`;
  }, [value]);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const found = useMemo(
    () =>
      suggest
        ? pages
            .map((p) => ({ p, s: fuzzy(suggest.q, p.title) }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s)
            .slice(0, 7)
            .map((x) => x.p)
        : [],
    [suggest, pages],
  );
  const check = (el: HTMLTextAreaElement) => {
    const before = el.value.slice(0, el.selectionStart);
    const m = /\[\[([^\]\n]*)$/.exec(before);
    setSuggest(m ? { q: m[1], at: before.length - m[1].length, pick: 0 } : null);
  };
  const insert = (title: string) => {
    const el = ta.current;
    if (!el || !suggest) return;
    const end = el.selectionStart;
    const after = value.slice(end).startsWith("]]") ? value.slice(end + 2) : value.slice(end);
    const next = `${value.slice(0, suggest.at)}${title}]]${after}`;
    onChange(next);
    setSuggest(null);
    const caret = suggest.at + title.length + 2;
    requestAnimationFrame(() => el.setSelectionRange(caret, caret));
  };
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggest && found.length) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const d = e.key === "ArrowDown" ? 1 : -1;
        setSuggest({ ...suggest, pick: (suggest.pick + d + found.length) % found.length });
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        insert(found[suggest.pick].title);
        return;
      }
    }
    if (e.key === "Escape") {
      if (suggest) setSuggest(null);
      else onDone();
    }
    // Lists carry on to the next line.
    if (e.key === "Enter" && !e.shiftKey) {
      const el = e.currentTarget;
      const line = value.slice(0, el.selectionStart).split("\n").pop() ?? "";
      const m = /^(\s*)([-*+] \[[ xX]\] |[-*+] |(\d+)\. )/.exec(line);
      if (m) {
        e.preventDefault();
        if (line.trim() === m[2].trim()) {
          // An empty item ends the list.
          const start = el.selectionStart - line.length;
          onChange(value.slice(0, start) + value.slice(el.selectionStart));
          requestAnimationFrame(() => el.setSelectionRange(start, start));
          return;
        }
        const bullet = m[3] ? `${Number(m[3]) + 1}. ` : m[2].replace(/\[[xX]\]/, "[ ]");
        const ins = `\n${m[1]}${bullet}`;
        const pos = el.selectionStart;
        onChange(value.slice(0, pos) + ins + value.slice(el.selectionEnd));
        requestAnimationFrame(() => el.setSelectionRange(pos + ins.length, pos + ins.length));
      }
    }
  };
  return (
    <div className="md-edit-wrap">
      <textarea
        ref={ta}
        className="md-edit"
        value={value}
        spellCheck
        placeholder={placeholder ?? "Write in Markdown. [[ links a page, #tag, $x^2$ for maths."}
        onChange={(e) => {
          onChange(e.target.value);
          check(e.target);
        }}
        onKeyDown={onKey}
        onClick={(e) => check(e.currentTarget)}
        onBlur={() => setTimeout(() => setSuggest(null), 150)}
      />
      <AnimatePresence>
        {suggest && found.length > 0 && (
          <motion.div className="wl-suggest" initial={{ opacity: 0, y: -4, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.14 }}>
            <div className="wl-suggest-h">Link to a page</div>
            {found.map((p, k) => (
              <button key={p.path} className={k === suggest.pick ? "on" : ""} onMouseDown={(e) => (e.preventDefault(), insert(p.title))}>
                <span className={`wl-kind ${p.kind}`} />
                <span className="wl-t">{p.title}</span>
                <span className="wl-p">{dirname(p.path) || "Library"}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
