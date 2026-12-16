// Markdown for the learner's own pages, Obsidian style: [[links]] to other
// pages (a missing page shows as a link that creates it), #tags, $maths$ and
// $$display maths$$ rendered with KaTeX, - [ ] checkboxes. The HTML is
// cleaned before it is shown (no scripts, no event handlers).

import katex from "katex";
import { Marked, type TokenizerAndRendererExtension } from "marked";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function tex(src: string, display: boolean) {
  try {
    return katex.renderToString(src, { displayMode: display, throwOnError: false, output: "html" });
  } catch {
    return `<code>${esc(src)}</code>`;
  }
}

export type LinkCheck = (target: string) => boolean;

export function makeMarked(exists: LinkCheck) {
  const wiki: TokenizerAndRendererExtension = {
    name: "wiki",
    level: "inline",
    start: (src) => src.indexOf("[["),
    tokenizer(src) {
      const m = /^\[\[([^\]\n|#]+)(#[^\]\n|]*)?(?:\|([^\]\n]+))?\]\]/.exec(src);
      if (m) return { type: "wiki", raw: m[0], target: m[1].trim(), shown: (m[3] ?? m[1]).trim() };
    },
    renderer(t) {
      const ok = exists(t.target);
      return `<a class="wl${ok ? "" : " wl-new"}" data-wiki="${esc(t.target)}" href="#">${esc(t.shown)}</a>`;
    },
  };
  const mathBlock: TokenizerAndRendererExtension = {
    name: "mathBlock",
    level: "block",
    start: (src) => src.indexOf("$$"),
    tokenizer(src) {
      const m = /^\$\$([\s\S]+?)\$\$(?:\n|$)/.exec(src);
      if (m) return { type: "mathBlock", raw: m[0], text: m[1].trim() };
    },
    renderer: (t) => `<div class="md-math">${tex(t.text, true)}</div>`,
  };
  const mathInline: TokenizerAndRendererExtension = {
    name: "mathInline",
    level: "inline",
    start: (src) => src.indexOf("$"),
    tokenizer(src) {
      const m = /^\$([^$\n]+?)\$(?!\d)/.exec(src);
      if (m) return { type: "mathInline", raw: m[0], text: m[1] };
    },
    renderer: (t) => tex(t.text, false),
  };
  const tag: TokenizerAndRendererExtension = {
    name: "tag",
    level: "inline",
    start: (src) => {
      const m = /(^|\s)#[\p{L}][\p{L}\p{N}_/-]*/u.exec(src);
      return m ? m.index + m[1].length : undefined;
    },
    tokenizer(src) {
      const m = /^#([\p{L}][\p{L}\p{N}_/-]*)/u.exec(src);
      if (m) return { type: "tag", raw: m[0], text: m[1].toLowerCase() };
    },
    renderer: (t) => `<a class="md-tag" data-tag="${esc(t.text)}" href="#">#${esc(t.text)}</a>`,
  };
  const m = new Marked({ gfm: true, breaks: true });
  m.use({ extensions: [mathBlock, wiki, mathInline, tag] });
  return m;
}

/** Remove anything that could run: scripts, frames, inline handlers, javascript: links. */
export function clean(html: string): string {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html");
  const root = doc.body.firstElementChild!;
  root.querySelectorAll("script, iframe, object, embed, style, link, meta, form").forEach((e) => e.remove());
  root.querySelectorAll("*").forEach((el) => {
    for (const a of [...el.attributes]) {
      const v = a.value.trim().toLowerCase();
      if (a.name.startsWith("on") || ((a.name === "href" || a.name === "src") && v.startsWith("javascript:"))) el.removeAttribute(a.name);
    }
    if (el.tagName === "INPUT") el.removeAttribute("disabled");
  });
  return root.innerHTML;
}

export function render(md: string, exists: LinkCheck): string {
  // The page's own title line is shown as the page heading, not twice.
  const body = md.replace(/^\s*# [^\n]*\n?/, "");
  return clean(makeMarked(exists).parse(body, { async: false }) as string);
}

/** Plain text of a Markdown page (for the inline maths in excerpts and search). */
export function plain(md: string): string {
  return md
    .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b ?? a)
    .replace(/[#*_>`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
