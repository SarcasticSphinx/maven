// The library's data: the listing from ~/Maven/notes, the library's own
// settings (stars, folder colours, recently opened), pictures, links.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, on, type NotePage, type NotesListing } from "../lib/api";

export type Meta = NotesListing["library"];

export const basename = (p: string) => p.split("/").pop() ?? p;
export const dirname = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const extOf = (p: string) => (basename(p).includes(".") ? basename(p).slice(basename(p).lastIndexOf(".")) : "");

export function useLibrary() {
  const [listing, setListing] = useState<NotesListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const meta = useRef<Meta>({});
  const refresh = useCallback(async () => {
    try {
      const l = await api.notesList();
      meta.current = l.library ?? {};
      setListing(l);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const subs = [on("notes:changed", () => void refresh())];
    // Coming back to the window: pick up anything changed in Finder meanwhile.
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      subs.forEach((s) => void s.then((u) => u()));
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  /** Change the library's own settings (saved to .library.json). */
  const setMeta = useCallback((fn: (m: Meta) => Meta) => {
    meta.current = fn({ ...meta.current });
    setListing((l) => (l ? { ...l, library: meta.current } : l));
    void api.notesWrite(".library.json", JSON.stringify(meta.current, null, 2)).catch(() => {});
  }, []);

  return { listing, error, refresh, setMeta, meta: listing?.library ?? {} };
}

const images = new Map<string, Promise<string | null>>();
/** A picture from the library as a data URL (cached). */
export function useImage(path?: string | null): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return setSrc(null);
    let live = true;
    if (!images.has(path)) images.set(path, api.notesImage(path).catch(() => null));
    void images.get(path)!.then((s) => live && setSrc(s));
    return () => {
      live = false;
    };
  }, [path]);
  return src;
}
export function forgetImage(path: string) {
  images.delete(path);
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

/** The page a [[link]] points at: by title, by file name, or by path. */
export function resolveLink(pages: NotePage[], target: string): NotePage | undefined {
  const t = norm(target.replace(/\.(md|maven)$/i, ""));
  return pages.find((p) => norm(p.title) === t) ?? pages.find((p) => norm(p.name) === t) ?? pages.find((p) => norm(p.path.replace(/\.(md|maven)$/i, "")) === t);
}

/** Pages that link to this one. */
export function backlinks(pages: NotePage[], page: NotePage): NotePage[] {
  return pages.filter((p) => p.path !== page.path && p.links.some((l) => resolveLink(pages, l)?.path === page.path));
}

/** A loose match of a query against text: higher is better, 0 is no match. */
export function fuzzy(q: string, text: string): number {
  const query = q.trim().toLowerCase();
  if (!query) return 1;
  const t = text.toLowerCase();
  const at = t.indexOf(query);
  if (at >= 0) return 100 - Math.min(at, 60) + (at === 0 ? 30 : 0);
  // Every query letter, in order.
  let k = 0;
  let score = 0;
  let last = -2;
  for (let i = 0; i < t.length && k < query.length; i++) {
    if (t[i] === query[k]) {
      score += i === last + 1 ? 3 : 1;
      last = i;
      k++;
    }
  }
  return k === query.length ? score : 0;
}

/** A short piece of text around where the query appears. */
export function snippet(text: string, q: string, n = 120): string {
  const t = text.replace(/\s+/g, " ");
  const at = t.toLowerCase().indexOf(q.trim().toLowerCase());
  if (at < 0 || !q.trim()) return t.slice(0, n);
  const from = Math.max(0, at - 40);
  return (from > 0 ? "…" : "") + t.slice(from, from + n) + (from + n < t.length ? "…" : "");
}

export function when(ms: number): string {
  if (!ms) return "";
  const d = new Date(ms);
  const now = new Date();
  const days = Math.floor((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86400000);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  if (days < 7) return d.toLocaleDateString([], { weekday: "long" });
  return d.toLocaleDateString([], { day: "numeric", month: "short", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
