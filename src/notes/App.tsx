// Maven Notes: the library of everything Maven has taught, and your own pages.
//
// A folder tree like a file manager (real folders in ~/Maven/notes: drag
// pages between them, rename, colour, show in Finder), notebooks and page
// thumbnails like GoodNotes, and linked pages like Obsidian ([[links]],
// backlinks, #tags, a graph, ⌘K to jump anywhere). Every lesson lands here by
// itself as a revision page.

import { AnimatePresence, LayoutGroup, motion, useMotionValue, useSpring, useTransform } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  Clock,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  GraduationCap,
  Hash,
  Home,
  LayoutGrid,
  List,
  Network,
  PenLine,
  Search,
  Sparkles,
  Star,
  Eye,
} from "lucide-react";
import { api, on, type NotePage, type NotesListing } from "../lib/api";
import { subjectColor, subjectName } from "../board/BoardHeading";
import { backlinks, basename, dirname, forgetImage, resolveLink, useImage, useLibrary, when, type Meta } from "./data";
import { Graph } from "./Graph";
import { LessonView } from "./LessonView";
import { MdDoc } from "./Markdown";
import type { LessonPage } from "./record";
import { Switcher } from "./Switcher";

type Route =
  | { view: "home" }
  | { view: "folder"; path: string }
  | { view: "page"; path: string }
  | { view: "starred" }
  | { view: "recent" }
  | { view: "all" }
  | { view: "tag"; tag: string }
  | { view: "subject"; domain: string }
  | { view: "graph" };

type MenuItem = { label: string; icon?: React.ReactNode; danger?: boolean; run?: () => void; colors?: string[]; pick?: (c: string) => void; sub?: MenuItem[] } | "sep";
type Menu = { x: number; y: number; items: MenuItem[] };
type Ask = { title: string; label?: string; value: string; ok: string; danger?: boolean; noInput?: boolean; run: (v: string) => void };

const SPRING = { type: "spring" as const, stiffness: 380, damping: 32 };
const FOLDER_COLORS = ["#c96442", "#3b7dd8", "#2f9e6e", "#8a5cd6", "#d08a1f", "#d0496b", "#1f9bb0", "#5f5a52"];
const routeKey = (r: Route) => JSON.stringify(r);
const isTyping = (e: KeyboardEvent) => !!(e.target as HTMLElement)?.closest("input, textarea, [contenteditable]");

export function App() {
  const { listing, error, refresh, setMeta, meta } = useLibrary();
  const [hist, setHist] = useState<{ list: Route[]; at: number }>(() => {
    const hash = decodeURIComponent(location.hash.slice(1));
    return { list: [hash ? { view: "page", path: hash } : { view: "home" }], at: 0 };
  });
  const route = hist.list[hist.at];
  const [switcher, setSwitcher] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [mode, setMode] = useState<"grid" | "list">(() => (localStorage.getItem("nl-mode") as "grid" | "list") || "grid");
  const [dragging, setDragging] = useState<string | null>(null);
  const [sidebar, setSidebar] = useState(true);

  const go = useCallback((r: Route) => {
    setMenu(null);
    setHist((h) => {
      if (routeKey(h.list[h.at]) === routeKey(r)) return h;
      const list = [...h.list.slice(0, h.at + 1), r];
      return { list, at: list.length - 1 };
    });
  }, []);
  const back = () => setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) }));
  const fwd = () => setHist((h) => ({ ...h, at: Math.min(h.list.length - 1, h.at + 1) }));

  const flash = (t: string) => {
    setToast(t);
    window.setTimeout(() => setToast((x) => (x === t ? null : x)), 2600);
  };

  const pages = listing?.pages ?? [];
  const starred = new Set(meta.starred ?? []);
  const openPage = useCallback(
    (path: string) => {
      go({ view: "page", path });
      setMeta((m) => ({ ...m, recent: [path, ...(m.recent ?? []).filter((p) => p !== path)].slice(0, 30) }));
    },
    [go, setMeta],
  );

  // Opened from the board ("Saved to Notes"): show that page.
  useEffect(() => {
    const sub = on<{ path: string }>("notes:open", (p) => void refresh().then(() => openPage(p.path)));
    return () => void sub.then((u) => u());
  }, [openPage, refresh]);

  const toggleStar = (path: string) =>
    setMeta((m) => {
      const s = new Set(m.starred ?? []);
      if (s.has(path)) s.delete(path);
      else s.add(path);
      return { ...m, starred: [...s] };
    });

  /** A page or folder moved: stars, colours and recents follow it. */
  const moved = (from: string, to: string) => {
    const fix = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
    setMeta((m) => ({
      ...m,
      starred: (m.starred ?? []).map(fix),
      recent: (m.recent ?? []).map(fix),
      colors: Object.fromEntries(Object.entries(m.colors ?? {}).map(([k, v]) => [fix(k), v])),
    }));
    setHist((h) => ({ ...h, list: h.list.map((r) => ("path" in r ? { ...r, path: fix(r.path) } : r)) }));
  };

  const move = async (from: string, folder: string) => {
    if (dirname(from) === folder) return;
    const to = folder ? `${folder}/${basename(from)}` : basename(from);
    try {
      const r = await api.notesRename(from, to);
      moved(from, r);
      await refresh();
      flash(`Moved to ${folder ? basename(folder) : "Library"}`);
    } catch (e) {
      flash(String(e));
    }
  };

  const rename = (path: string, isFolder: boolean) => {
    const ext = isFolder ? "" : basename(path).slice(basename(path).lastIndexOf("."));
    const cur = isFolder ? basename(path) : basename(path).slice(0, -ext.length);
    setAsk({
      title: isFolder ? "Rename folder" : "Rename page",
      value: cur,
      ok: "Rename",
      run: async (v) => {
        const name = v.trim().replace(/[/\\:]/g, " ");
        if (!name || name === cur) return;
        const dir = dirname(path);
        try {
          const r = await api.notesRename(path, `${dir ? `${dir}/` : ""}${name}${ext}`);
          moved(path, r);
          await refresh();
        } catch (e) {
          flash(String(e));
        }
      },
    });
  };

  const remove = (path: string, isFolder: boolean) =>
    setAsk({
      title: isFolder ? `Delete “${basename(path)}” and everything in it?` : "Delete this page?",
      label: "It goes to the library's .trash folder, so you can still get it back from Finder.",
      value: "",
      ok: "Delete",
      danger: true,
      noInput: true,
      run: async () => {
        try {
          await api.notesTrash(path);
          setMeta((m) => ({ ...m, starred: (m.starred ?? []).filter((p) => p !== path), recent: (m.recent ?? []).filter((p) => p !== path) }));
          if (route.view === "page" && route.path === path) go({ view: "folder", path: dirname(path) });
          await refresh();
          flash("Moved to trash");
        } catch (e) {
          flash(String(e));
        }
      },
    });

  const newFolder = (parent: string) =>
    setAsk({
      title: "New folder",
      value: "",
      label: parent ? `Inside ${basename(parent)}` : "In your library",
      ok: "Create",
      run: async (v) => {
        try {
          const p = await api.notesNewFolder(parent, v.trim() || "New folder");
          await refresh();
          go({ view: "folder", path: p });
        } catch (e) {
          flash(String(e));
        }
      },
    });

  const newPage = async (parent: string, title = "Untitled") => {
    try {
      const p = await api.notesNewPage(parent, title);
      await refresh();
      go({ view: "page", path: p });
      editNext.current = p;
    } catch (e) {
      flash(String(e));
    }
  };
  const editNext = useRef<string | null>(null);
  const hereFolder = route.view === "folder" ? route.path : route.view === "page" ? dirname(route.path) : "";

  // Links between pages: open it, or make it when it doesn't exist yet.
  const followLink = (target: string) => {
    const p = resolveLink(pages, target);
    if (p) openPage(p.path);
    else void newPage(hereFolder, target);
  };

  const pageMenu = (e: React.MouseEvent, p: NotePage) => {
    e.preventDefault();
    const folders = listing?.folders ?? [];
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Open", icon: <BookOpen size={14} />, run: () => openPage(p.path) },
        { label: starred.has(p.path) ? "Unstar" : "Star", icon: <Star size={14} />, run: () => toggleStar(p.path) },
        "sep",
        { label: "Rename…", icon: <PenLine size={14} />, run: () => rename(p.path, false) },
        {
          label: "Move to",
          icon: <Folder size={14} />,
          sub: [{ label: "Library (top level)", run: () => void move(p.path, "") }, ...folders.filter((f) => f.path !== dirname(p.path)).map((f) => ({ label: f.path, run: () => void move(p.path, f.path) }))],
        },
        { label: "Show in Finder", icon: <FolderOpen size={14} />, run: () => void api.notesReveal(p.path) },
        "sep",
        { label: "Delete", danger: true, run: () => remove(p.path, false) },
      ],
    });
  };
  const folderMenu = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Open", icon: <FolderOpen size={14} />, run: () => go({ view: "folder", path }) },
        { label: "New page here", icon: <FilePlus2 size={14} />, run: () => void newPage(path) },
        { label: "New folder inside", icon: <FolderPlus size={14} />, run: () => newFolder(path) },
        "sep",
        { label: "Rename…", icon: <PenLine size={14} />, run: () => rename(path, true) },
        { label: "Colour", colors: FOLDER_COLORS, pick: (c) => setMeta((m) => ({ ...m, colors: { ...(m.colors ?? {}), [path]: c } })) },
        { label: "Show in Finder", icon: <FolderOpen size={14} />, run: () => void api.notesReveal(path) },
        "sep",
        { label: "Delete folder", danger: true, run: () => remove(path, true) },
      ],
    });
  };

  // Keys: ⌘K search, ⌘N new page, ⇧⌘N new folder, ⌘[ ⌘] back and forward, ⌘G graph.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === "k" || e.key === "p" || e.key === "o")) {
        e.preventDefault();
        setSwitcher(true);
      } else if (mod && e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (e.shiftKey) newFolder(hereFolder);
        else void newPage(hereFolder);
      } else if (mod && e.key === "[") (e.preventDefault(), back());
      else if (mod && e.key === "]") (e.preventDefault(), fwd());
      else if (mod && e.key === "g") (e.preventDefault(), go({ view: "graph" }));
      else if (mod && e.key === "\\") (e.preventDefault(), setSidebar((s) => !s));
      else if (e.key === "Escape" && !isTyping(e)) setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const colorOf = (path: string) => meta.colors?.[path] ?? subjectColor(basename(path).toLowerCase().replace(/\s+/g, "-"));

  return (
    <div className={`nl${sidebar ? "" : " no-side"}`} onClick={() => setMenu(null)}>
      <AnimatePresence initial={false}>
        {sidebar && (
          <Sidebar
            listing={listing}
            route={route}
            meta={meta}
            go={go}
            openSearch={() => setSwitcher(true)}
            onFolderMenu={folderMenu}
            onDrop={(from, to) => void move(from, to)}
            dragging={dragging}
            colorOf={colorOf}
            onNewFolder={() => newFolder("")}
          />
        )}
      </AnimatePresence>
      <main className="nl-main">
        <TopBar
          route={route}
          listing={listing}
          canBack={hist.at > 0}
          canFwd={hist.at < hist.list.length - 1}
          back={back}
          fwd={fwd}
          go={go}
          mode={mode}
          setMode={(m) => (setMode(m), localStorage.setItem("nl-mode", m))}
          onNewPage={() => void newPage(hereFolder)}
          onNewFolder={() => newFolder(hereFolder)}
          toggleSidebar={() => setSidebar((s) => !s)}
        />
        <div className="nl-view">
          <AnimatePresence mode="wait">
            <motion.div
              key={route.view === "page" ? `page:${route.path}` : routeKey(route)}
              className="nl-pane"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: [0.25, 0.8, 0.3, 1] }}
            >
              {error && <div className="nl-error">Couldn't read the notes folder: {error}</div>}
              {!listing && !error && <Loading />}
              {listing && route.view === "home" && (
                <HomeView listing={listing} meta={meta} openPage={openPage} go={go} pageMenu={pageMenu} folderMenu={folderMenu} colorOf={colorOf} setDragging={setDragging} dragging={dragging} onDrop={(f, t) => void move(f, t)} starred={starred} toggleStar={toggleStar} />
              )}
              {listing && route.view !== "home" && route.view !== "page" && route.view !== "graph" && (
                <Collection
                  route={route}
                  listing={listing}
                  meta={meta}
                  mode={mode}
                  openPage={openPage}
                  go={go}
                  pageMenu={pageMenu}
                  folderMenu={folderMenu}
                  colorOf={colorOf}
                  setDragging={setDragging}
                  dragging={dragging}
                  onDrop={(f, t) => void move(f, t)}
                  starred={starred}
                  toggleStar={toggleStar}
                  onNewPage={() => void newPage(hereFolder)}
                />
              )}
              {listing && route.view === "graph" && <GraphView pages={pages} openPage={openPage} go={go} />}
              {listing && route.view === "page" && (
                <PageView
                  key={route.path}
                  path={route.path}
                  pages={pages}
                  refresh={refresh}
                  starred={starred.has(route.path)}
                  onStar={() => toggleStar(route.path)}
                  onLink={followLink}
                  onTag={(t) => go({ view: "tag", tag: t })}
                  onOpen={openPage}
                  onDelete={() => remove(route.path, false)}
                  startEditing={editNext.current === route.path ? ((editNext.current = null), true) : false}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </main>

      <Switcher open={switcher} listing={listing} onClose={() => setSwitcher(false)} onPage={openPage} onFolder={(p) => go({ view: "folder", path: p })} onNew={(t) => void newPage(hereFolder, t)} />
      <ContextMenu menu={menu} close={() => setMenu(null)} />
      <AskDialog ask={ask} close={() => setAsk(null)} />
      <AnimatePresence>
        {toast && (
          <motion.div className="nl-toast" initial={{ opacity: 0, y: 16, scale: 0.94 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10 }} transition={SPRING}>
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ------------------------------------------------------------------ sidebar

type Tree = { path: string; name: string; kids: Tree[] };
function treeOf(folders: { path: string; name: string }[]): Tree[] {
  const root: Tree[] = [];
  const by = new Map<string, Tree>();
  for (const f of [...folders].sort((a, b) => a.path.localeCompare(b.path))) {
    const t: Tree = { path: f.path, name: f.name, kids: [] };
    by.set(f.path, t);
    const parent = by.get(dirname(f.path));
    (parent ? parent.kids : root).push(t);
  }
  return root;
}

function Sidebar(p: {
  listing: NotesListing | null;
  route: Route;
  meta: Meta;
  go: (r: Route) => void;
  openSearch: () => void;
  onFolderMenu: (e: React.MouseEvent, path: string) => void;
  onDrop: (from: string, to: string) => void;
  dragging: string | null;
  colorOf: (path: string) => string;
  onNewFolder: () => void;
}) {
  const tree = useMemo(() => treeOf(p.listing?.folders ?? []), [p.listing]);
  const tags = useMemo(() => {
    const m = new Map<string, number>();
    for (const pg of p.listing?.pages ?? []) for (const t of pg.tags) m.set(t, (m.get(t) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 14);
  }, [p.listing]);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const pg of p.listing?.pages ?? []) {
      let d = dirname(pg.path);
      while (d) {
        m.set(d, (m.get(d) ?? 0) + 1);
        d = dirname(d);
      }
    }
    return m;
  }, [p.listing]);
  const r = p.route;
  const nav = (label: string, icon: React.ReactNode, route: Route, on: boolean, n?: number) => (
    <button className={`sb-item${on ? " on" : ""}`} onClick={() => p.go(route)}>
      {on && <motion.span className="sb-sel" layoutId="sb-sel" transition={SPRING} />}
      <span className="sb-ico">{icon}</span>
      <span className="sb-label">{label}</span>
      {n != null && n > 0 && <span className="sb-n">{n}</span>}
    </button>
  );
  const [rootOver, setRootOver] = useState(false);
  return (
    <motion.aside className="sb" initial={{ x: -40, opacity: 0, width: 0 }} animate={{ x: 0, opacity: 1, width: 252 }} exit={{ x: -40, opacity: 0, width: 0 }} transition={SPRING}>
      <div className="sb-drag" data-tauri-drag-region />
      <button className="sb-search" onClick={p.openSearch}>
        <Search size={14} />
        <span>Search</span>
        <kbd>⌘K</kbd>
      </button>
      <LayoutGroup id="sb">
        <nav className="sb-nav">
          {nav("Home", <Home size={15} />, { view: "home" }, r.view === "home")}
          {nav("All pages", <BookOpen size={15} />, { view: "all" }, r.view === "all", p.listing?.pages.length)}
          {nav("Recent", <Clock size={15} />, { view: "recent" }, r.view === "recent")}
          {nav("Starred", <Star size={15} />, { view: "starred" }, r.view === "starred", p.meta.starred?.length)}
          {nav("Graph", <Network size={15} />, { view: "graph" }, r.view === "graph")}
        </nav>
        <div
          className={`sb-h${rootOver ? " over" : ""}`}
          onDragOver={(e) => p.dragging && (e.preventDefault(), setRootOver(true))}
          onDragLeave={() => setRootOver(false)}
          onDrop={(e) => {
            setRootOver(false);
            const from = e.dataTransfer.getData("text/maven-path");
            if (from) p.onDrop(from, "");
          }}
        >
          <span>Folders</span>
          <button title="New folder (⇧⌘N)" onClick={p.onNewFolder}>
            <FolderPlus size={14} />
          </button>
        </div>
        <div className="sb-tree">
          {tree.map((t) => (
            <TreeRow key={t.path} t={t} depth={0} {...p} counts={counts} />
          ))}
          {!tree.length && <div className="sb-hint">Lessons are filed by subject here as Maven teaches them.</div>}
        </div>
        {tags.length > 0 && (
          <>
            <div className="sb-h">
              <span>Tags</span>
            </div>
            <div className="sb-tags">
              {tags.map(([t, n]) => (
                <button key={t} className={`sb-tag${r.view === "tag" && r.tag === t ? " on" : ""}`} onClick={() => p.go({ view: "tag", tag: t })}>
                  <Hash size={11} />
                  {t}
                  <span>{n}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </LayoutGroup>
      <button className="sb-finder" onClick={() => void api.notesReveal("")}>
        <FolderOpen size={14} /> Open in Finder
      </button>
    </motion.aside>
  );
}

function TreeRow(p: {
  t: Tree;
  depth: number;
  route: Route;
  go: (r: Route) => void;
  onFolderMenu: (e: React.MouseEvent, path: string) => void;
  onDrop: (from: string, to: string) => void;
  dragging: string | null;
  colorOf: (path: string) => string;
  counts: Map<string, number>;
}) {
  const { t, depth, route } = p;
  const on = route.view === "folder" && route.path === t.path;
  const inside = (route.view === "folder" || route.view === "page") && route.path.startsWith(`${t.path}/`);
  const [open, setOpen] = useState(depth === 0 ? inside : inside);
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (inside) setOpen(true);
  }, [inside]);
  const color = p.colorOf(t.path);
  return (
    <div>
      <motion.button
        className={`sb-item tree${on ? " on" : ""}${over ? " over" : ""}`}
        style={{ paddingLeft: 10 + depth * 14 }}
        onClick={() => p.go({ view: "folder", path: t.path })}
        onContextMenu={(e) => p.onFolderMenu(e, t.path)}
        onDragOver={(e) => {
          if (!p.dragging || p.dragging === t.path) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          const from = e.dataTransfer.getData("text/maven-path");
          if (from && from !== t.path) p.onDrop(from, t.path);
        }}
        animate={over ? { scale: 1.03 } : { scale: 1 }}
        transition={SPRING}
      >
        {on && <motion.span className="sb-sel" layoutId="sb-sel" transition={SPRING} />}
        <span
          className={`sb-chev${t.kids.length ? "" : " none"}`}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((o) => !o);
          }}
        >
          <motion.span animate={{ rotate: open ? 90 : 0 }} transition={SPRING} style={{ display: "inline-flex" }}>
            <ChevronRight size={12} />
          </motion.span>
        </span>
        <span className="sb-ico" style={{ color }}>
          {open && t.kids.length ? <FolderOpen size={15} /> : <Folder size={15} fill={color} fillOpacity={0.18} />}
        </span>
        <span className="sb-label">{t.name}</span>
        {(p.counts.get(t.path) ?? 0) > 0 && <span className="sb-n">{p.counts.get(t.path)}</span>}
      </motion.button>
      <AnimatePresence initial={false}>
        {open && t.kids.length > 0 && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={SPRING} style={{ overflow: "hidden" }}>
            {t.kids.map((k) => (
              <TreeRow key={k.path} {...p} t={k} depth={depth + 1} />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// ------------------------------------------------------------------ top bar

function TopBar(p: {
  route: Route;
  listing: NotesListing | null;
  canBack: boolean;
  canFwd: boolean;
  back: () => void;
  fwd: () => void;
  go: (r: Route) => void;
  mode: "grid" | "list";
  setMode: (m: "grid" | "list") => void;
  onNewPage: () => void;
  onNewFolder: () => void;
  toggleSidebar: () => void;
}) {
  const r = p.route;
  const crumbs: { label: string; route?: Route }[] = [{ label: "Library", route: { view: "home" } }];
  if (r.view === "folder" || r.view === "page") {
    const parts = (r.view === "folder" ? r.path : dirname(r.path)).split("/").filter(Boolean);
    parts.forEach((name, k) => crumbs.push({ label: name, route: { view: "folder", path: parts.slice(0, k + 1).join("/") } }));
    if (r.view === "page") crumbs.push({ label: p.listing?.pages.find((x) => x.path === r.path)?.title ?? basename(r.path) });
  } else if (r.view !== "home") {
    crumbs.push({ label: r.view === "tag" ? `#${r.tag}` : r.view === "subject" ? subjectName(r.domain) : r.view === "all" ? "All pages" : r.view[0].toUpperCase() + r.view.slice(1) });
  }
  const grid = r.view !== "home" && r.view !== "page" && r.view !== "graph";
  return (
    <div className="tb" data-tauri-drag-region>
      <div className="tb-nav">
        <button onClick={p.toggleSidebar} title="Sidebar (⌘\\)" className="tb-side">
          <LayoutGrid size={15} />
        </button>
        <button disabled={!p.canBack} onClick={p.back} title="Back (⌘[)">
          <ArrowLeft size={15} />
        </button>
        <button disabled={!p.canFwd} onClick={p.fwd} title="Forward (⌘])">
          <ArrowRight size={15} />
        </button>
      </div>
      <div className="tb-crumbs" data-tauri-drag-region>
        <AnimatePresence initial={false} mode="popLayout">
          {crumbs.map((c, k) => (
            <motion.span key={`${k}:${c.label}`} className="tb-crumb-wrap" initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={SPRING}>
              {k > 0 && <ChevronRight size={13} className="tb-sep" />}
              <button className={`tb-crumb${k === crumbs.length - 1 ? " cur" : ""}`} onClick={() => c.route && p.go(c.route)} disabled={!c.route}>
                {c.label}
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
      <div className="tb-actions">
        {grid && (
          <div className="tb-seg">
            {(["grid", "list"] as const).map((m) => (
              <button key={m} className={p.mode === m ? "on" : ""} onClick={() => p.setMode(m)} title={m === "grid" ? "Pages as thumbnails" : "Pages as a list"}>
                {p.mode === m && <motion.span className="tb-seg-bg" layoutId="tb-seg" transition={SPRING} />}
                {m === "grid" ? <LayoutGrid size={14} /> : <List size={14} />}
              </button>
            ))}
          </div>
        )}
        <button className="tb-btn" onClick={p.onNewFolder} title="New folder (⇧⌘N)">
          <FolderPlus size={15} />
        </button>
        <button className="tb-btn primary" onClick={p.onNewPage} title="New page (⌘N)">
          <FilePlus2 size={15} /> New page
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ cards

type CardProps = {
  p: NotePage;
  k: number;
  open: (path: string) => void;
  menu: (e: React.MouseEvent, p: NotePage) => void;
  setDragging: (p: string | null) => void;
  starred: boolean;
  toggleStar: (path: string) => void;
  big?: boolean;
};

/** A page as a sheet of paper: its board's picture (or a cover), its title; it tilts toward the pointer. */
function PageCard({ p, k, open, menu, setDragging, starred, toggleStar, big }: CardProps) {
  const img = useImage(p.thumb);
  const mx = useMotionValue(0.5);
  const my = useMotionValue(0.5);
  const rx = useSpring(useTransform(my, [0, 1], [5, -5]), { stiffness: 260, damping: 22 });
  const ry = useSpring(useTransform(mx, [0, 1], [-6, 6]), { stiffness: 260, damping: 22 });
  const color = p.kind === "lesson" ? subjectColor(p.domain) : "#6f685f";
  return (
    <motion.div
      className={`pc${big ? " big" : ""}`}
      layout
      initial={{ opacity: 0, y: 18, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ ...SPRING, delay: Math.min(k, 14) * 0.035 }}
      style={{ rotateX: rx, rotateY: ry, transformPerspective: 900 }}
      onMouseMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        mx.set((e.clientX - r.left) / r.width);
        my.set((e.clientY - r.top) / r.height);
      }}
      onMouseLeave={() => (mx.set(0.5), my.set(0.5))}
      whileHover={{ y: -6 }}
      whileTap={{ scale: 0.97 }}
      onClick={() => open(p.path)}
      onContextMenu={(e) => menu(e, p)}
      draggable
      onDragStartCapture={(e: React.DragEvent) => {
        e.dataTransfer.setData("text/maven-path", p.path);
        e.dataTransfer.effectAllowed = "move";
        setDragging(p.path);
      }}
      onDragEndCapture={() => setDragging(null)}
    >
      <div className="pc-paper">
        {img ? (
          <img src={img} alt="" draggable={false} />
        ) : (
          <div className="pc-cover" style={{ ["--c" as string]: color }}>
            <div className="pc-cover-lines" />
            <div className="pc-cover-ico">{p.kind === "lesson" ? <GraduationCap size={20} /> : <FileText size={20} />}</div>
            <div className="pc-cover-text">{p.excerpt || p.title}</div>
          </div>
        )}
        <div className="pc-shine" />
        <button
          className={`pc-star${starred ? " on" : ""}`}
          onClick={(e) => {
            e.stopPropagation();
            toggleStar(p.path);
          }}
          title={starred ? "Unstar" : "Star"}
        >
          <Star size={13} fill={starred ? "currentColor" : "none"} />
        </button>
        {p.kind === "lesson" && <span className="pc-tag" style={{ background: color }}>{subjectName(p.domain) || "Lesson"}</span>}
      </div>
      <div className="pc-info">
        <div className="pc-title">{p.title}</div>
        <div className="pc-meta">
          {when(p.modified)}
          {p.kind === "lesson" && p.steps > 0 && <> · {p.steps} steps</>}
          {p.kind === "md" && <> · note</>}
        </div>
      </div>
    </motion.div>
  );
}

function PageRow({ p, k, open, menu, setDragging, starred, toggleStar }: CardProps) {
  const color = p.kind === "lesson" ? subjectColor(p.domain) : "#6f685f";
  return (
    <motion.div
      className="pr"
      layout
      initial={{ opacity: 0, x: -10 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ ...SPRING, delay: Math.min(k, 20) * 0.02 }}
      onClick={() => open(p.path)}
      onContextMenu={(e) => menu(e, p)}
      draggable
      onDragStartCapture={(e: React.DragEvent) => {
        e.dataTransfer.setData("text/maven-path", p.path);
        setDragging(p.path);
      }}
      onDragEndCapture={() => setDragging(null)}
      whileHover={{ x: 3 }}
    >
      <span className="pr-ico" style={{ color }}>
        {p.kind === "lesson" ? <GraduationCap size={16} /> : <FileText size={16} />}
      </span>
      <span className="pr-t">
        <b>{p.title}</b>
        <i>{p.excerpt}</i>
      </span>
      {p.kind === "lesson" && <span className="pr-sub" style={{ color }}>{subjectName(p.domain)}</span>}
      <span className="pr-when">{when(p.modified)}</span>
      <button
        className={`pr-star${starred ? " on" : ""}`}
        onClick={(e) => {
          e.stopPropagation();
          toggleStar(p.path);
        }}
      >
        <Star size={13} fill={starred ? "currentColor" : "none"} />
      </button>
    </motion.div>
  );
}

/** A folder as a notebook: a coloured cover with a spine and a band; drop pages on it to move them. */
function Notebook({ path, name, count, k, color, go, menu, onDrop, dragging }: { path: string; name: string; count: number; k: number; color: string; go: (r: Route) => void; menu: (e: React.MouseEvent, path: string) => void; onDrop: (from: string, to: string) => void; dragging: string | null }) {
  const [over, setOver] = useState(false);
  return (
    <motion.button
      className={`nb${over ? " over" : ""}`}
      style={{ ["--c" as string]: color }}
      layout
      initial={{ opacity: 0, y: 16, rotate: -2 }}
      animate={{ opacity: 1, y: 0, rotate: 0, scale: over ? 1.06 : 1 }}
      transition={{ ...SPRING, delay: Math.min(k, 10) * 0.04 }}
      whileHover={{ y: -6, rotate: -1.2 }}
      whileTap={{ scale: 0.96 }}
      onClick={() => go({ view: "folder", path })}
      onContextMenu={(e) => menu(e, path)}
      onDragOver={(e) => {
        if (!dragging || dragging === path) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const from = e.dataTransfer.getData("text/maven-path");
        if (from && from !== path) onDrop(from, path);
      }}
    >
      <span className="nb-pages" />
      <span className="nb-cover">
        <span className="nb-spine" />
        <span className="nb-band" />
        <span className="nb-label">
          <b>{name}</b>
          <i>
            {count} page{count === 1 ? "" : "s"}
          </i>
        </span>
      </span>
    </motion.button>
  );
}

// ------------------------------------------------------------------ views

type ViewProps = {
  listing: NotesListing;
  meta: Meta;
  openPage: (path: string) => void;
  go: (r: Route) => void;
  pageMenu: (e: React.MouseEvent, p: NotePage) => void;
  folderMenu: (e: React.MouseEvent, path: string) => void;
  colorOf: (path: string) => string;
  setDragging: (p: string | null) => void;
  dragging: string | null;
  onDrop: (from: string, to: string) => void;
  starred: Set<string>;
  toggleStar: (path: string) => void;
};

const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Up late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
};

function Count({ to }: { to: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const step = () => {
      const t = Math.min(1, (performance.now() - t0) / 700);
      setN(Math.round(to * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [to]);
  return <>{n}</>;
}

function HomeView(v: ViewProps) {
  const pages = v.listing.pages;
  const lessons = pages.filter((p) => p.kind === "lesson");
  const recent = [...lessons].sort((a, b) => b.modified - a.modified).slice(0, 4);
  const top = v.listing.folders.filter((f) => !f.path.includes("/"));
  const week = Date.now() - 7 * 86400000;
  const subjects = new Set(lessons.map((p) => p.domain).filter(Boolean)).size;
  const count = (path: string) => pages.filter((p) => p.path.startsWith(`${path}/`)).length;
  const latest = [...pages].sort((a, b) => b.modified - a.modified).slice(0, 8);
  if (!pages.length)
    return (
      <div className="home empty">
        <motion.div className="empty-art" initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={SPRING}>
          {[0, 1, 2].map((k) => (
            <motion.span key={k} className="empty-sheet" initial={{ rotate: 0, y: 20 }} animate={{ rotate: (k - 1) * 9, y: 0 }} transition={{ ...SPRING, delay: 0.1 + k * 0.08 }} />
          ))}
          <Sparkles className="empty-spark" size={22} />
        </motion.div>
        <h1>Your library is ready</h1>
        <p>Every lesson Maven teaches is saved here by itself, as a page you can revise from: the same words, the same drawings, in the same order. Your own pages and folders live here too.</p>
      </div>
    );
  return (
    <div className="home">
      <motion.div className="home-hero" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={SPRING}>
        <div>
          <div className="home-kicker">{greeting()}</div>
          <h1>Your library</h1>
        </div>
        <div className="home-stats">
          {[
            { n: lessons.length, l: "lessons" },
            { n: pages.length - lessons.length, l: "notes" },
            { n: subjects, l: "subjects" },
            { n: pages.filter((p) => p.created > week).length, l: "this week" },
          ].map((s, k) => (
            <motion.div key={s.l} className="home-stat" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ ...SPRING, delay: 0.08 + k * 0.05 }}>
              <b>
                <Count to={s.n} />
              </b>
              <span>{s.l}</span>
            </motion.div>
          ))}
        </div>
      </motion.div>

      {recent.length > 0 && (
        <section>
          <h2 className="home-h">
            <Eye size={15} /> Continue revising
          </h2>
          <div className="grid big">
            {recent.map((p, k) => (
              <PageCard key={p.path} p={p} k={k} open={v.openPage} menu={v.pageMenu} setDragging={v.setDragging} starred={v.starred.has(p.path)} toggleStar={v.toggleStar} big />
            ))}
          </div>
        </section>
      )}

      {top.length > 0 && (
        <section>
          <h2 className="home-h">
            <BookOpen size={15} /> Notebooks
          </h2>
          <div className="shelf">
            {top.map((f, k) => (
              <Notebook key={f.path} path={f.path} name={f.name} count={count(f.path)} k={k} color={v.colorOf(f.path)} go={v.go} menu={v.folderMenu} onDrop={v.onDrop} dragging={v.dragging} />
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="home-h">
          <Clock size={15} /> Latest
        </h2>
        <div className="rows">
          {latest.map((p, k) => (
            <PageRow key={p.path} p={p} k={k} open={v.openPage} menu={v.pageMenu} setDragging={v.setDragging} starred={v.starred.has(p.path)} toggleStar={v.toggleStar} />
          ))}
        </div>
      </section>
    </div>
  );
}

function Collection(v: ViewProps & { route: Route; mode: "grid" | "list"; onNewPage: () => void }) {
  const { route } = v;
  const [sort, setSort] = useState<"modified" | "title" | "created">("modified");
  const all = v.listing.pages;
  let title = "";
  let list: NotePage[] = [];
  let folders: { path: string; name: string }[] = [];
  let icon: React.ReactNode = null;
  if (route.view === "folder") {
    title = basename(route.path) || "Library";
    list = all.filter((p) => dirname(p.path) === route.path);
    folders = v.listing.folders.filter((f) => dirname(f.path) === route.path);
    icon = <Folder size={22} style={{ color: v.colorOf(route.path) }} fill={v.colorOf(route.path)} fillOpacity={0.18} />;
  } else if (route.view === "starred") {
    title = "Starred";
    list = all.filter((p) => v.starred.has(p.path));
    icon = <Star size={22} />;
  } else if (route.view === "recent") {
    title = "Recent";
    const order = v.meta.recent ?? [];
    const opened = order.map((path) => all.find((p) => p.path === path)).filter((p): p is NotePage => !!p);
    list = [...opened, ...all.filter((p) => !order.includes(p.path)).sort((a, b) => b.modified - a.modified)].slice(0, 40);
    icon = <Clock size={22} />;
  } else if (route.view === "all") {
    title = "All pages";
    list = all;
    icon = <BookOpen size={22} />;
  } else if (route.view === "tag") {
    title = `#${route.tag}`;
    list = all.filter((p) => p.tags.includes(route.tag));
    icon = <Hash size={22} />;
  } else if (route.view === "subject") {
    title = subjectName(route.domain);
    list = all.filter((p) => p.domain === route.domain);
    icon = <GraduationCap size={22} />;
  }
  if (route.view !== "recent")
    list = [...list].sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title) : sort === "created" ? b.created - a.created : b.modified - a.modified));
  const count = (path: string) => all.filter((p) => p.path.startsWith(`${path}/`)).length;
  const Card = v.mode === "grid" ? PageCard : PageRow;
  return (
    <div className="coll">
      <div className="coll-head">
        <motion.div className="coll-ico" initial={{ scale: 0.6, rotate: -12 }} animate={{ scale: 1, rotate: 0 }} transition={SPRING}>
          {icon}
        </motion.div>
        <div>
          <h1>{title}</h1>
          <div className="coll-sub">
            {list.length} page{list.length === 1 ? "" : "s"}
            {folders.length > 0 && ` · ${folders.length} folder${folders.length === 1 ? "" : "s"}`}
          </div>
        </div>
        {route.view !== "recent" && (
          <select className="coll-sort" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
            <option value="modified">Last changed</option>
            <option value="created">Date taught</option>
            <option value="title">Name</option>
          </select>
        )}
      </div>
      {folders.length > 0 && (
        <div className="shelf">
          {folders.map((f, k) => (
            <Notebook key={f.path} path={f.path} name={f.name} count={count(f.path)} k={k} color={v.colorOf(f.path)} go={v.go} menu={v.folderMenu} onDrop={v.onDrop} dragging={v.dragging} />
          ))}
        </div>
      )}
      <LayoutGroup>
        <div className={v.mode === "grid" ? "grid" : "rows"}>
          <AnimatePresence>
            {list.map((p, k) => (
              <Card key={p.path} p={p} k={k} open={v.openPage} menu={v.pageMenu} setDragging={v.setDragging} starred={v.starred.has(p.path)} toggleStar={v.toggleStar} />
            ))}
          </AnimatePresence>
        </div>
      </LayoutGroup>
      {!list.length && !folders.length && (
        <motion.div className="coll-empty" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>
          {route.view === "starred" ? "Star a page to keep it here." : route.view === "folder" ? "This folder is empty. Drag pages here, or make one." : "Nothing here yet."}
          {route.view === "folder" && (
            <button className="tb-btn primary" onClick={v.onNewPage}>
              <FilePlus2 size={14} /> New page
            </button>
          )}
        </motion.div>
      )}
    </div>
  );
}

function GraphView({ pages, openPage, go }: { pages: NotePage[]; openPage: (p: string) => void; go: (r: Route) => void }) {
  const [tags, setTags] = useState(false);
  const onSubject = useCallback((d: string) => go({ view: "subject", domain: d }), [go]);
  return (
    <div className="gv">
      <div className="gv-bar">
        <h1>Graph</h1>
        <span>Pages joined by their [[links]], lessons gathered by subject. Drag, scroll to zoom, click to open.</span>
        <label className="gv-toggle">
          <input type="checkbox" checked={tags} onChange={(e) => setTags(e.target.checked)} />
          <span className="gv-sw" />
          Tags
        </label>
      </div>
      <Graph pages={pages} onOpen={openPage} onSubject={onSubject} showTags={tags} />
    </div>
  );
}

/** A page: loaded from its file, saved back a moment after each change. */
function PageView(p: {
  path: string;
  pages: NotePage[];
  refresh: () => Promise<void>;
  starred: boolean;
  onStar: () => void;
  onLink: (t: string) => void;
  onTag: (t: string) => void;
  onOpen: (path: string) => void;
  onDelete: () => void;
  startEditing: boolean;
}) {
  const [raw, setRaw] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const timer = useRef(0);
  const pending = useRef<string | null>(null);
  const isLesson = p.path.toLowerCase().endsWith(".maven");
  useEffect(() => {
    let live = true;
    api
      .notesRead(p.path)
      .then((t) => live && setRaw(t))
      .catch((e) => live && setErr(String(e)));
    return () => {
      live = false;
    };
  }, [p.path]);
  const flush = useCallback(() => {
    window.clearTimeout(timer.current);
    if (pending.current == null) return;
    const body = pending.current;
    pending.current = null;
    void api.notesWrite(p.path, body).then(() => p.refresh()).catch((e) => setErr(String(e)));
  }, [p.path, p.refresh]);
  useEffect(() => () => flush(), [flush]);
  const write = (body: string) => {
    setRaw(body);
    pending.current = body;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  };
  const entry = p.pages.find((x) => x.path === p.path);
  if (err) return <div className="nl-error">{err}</div>;
  if (raw == null || !entry) return <Loading />;
  if (isLesson) {
    let doc: LessonPage | null = null;
    try {
      doc = JSON.parse(raw);
    } catch {
      return <div className="nl-error">This lesson file couldn't be read.</div>;
    }
    if (!doc || !Array.isArray(doc.parts)) return <div className="nl-error">This lesson file couldn't be read.</div>;
    return (
      <LessonView
        entry={entry}
        doc={{ ...doc, sources: doc.sources ?? [] }}
        save={(d) => write(JSON.stringify(d, null, 2))}
        pages={p.pages}
        starred={p.starred}
        onStar={p.onStar}
        onLink={p.onLink}
        onTag={p.onTag}
        onOpen={p.onOpen}
        onDelete={p.onDelete}
      />
    );
  }
  return <MdPage {...p} entry={entry} raw={raw} write={write} />;
}

function MdPage(p: { path: string; entry: NotePage; raw: string; write: (s: string) => void; pages: NotePage[]; starred: boolean; onStar: () => void; onLink: (t: string) => void; onTag: (t: string) => void; onOpen: (path: string) => void; onDelete: () => void; startEditing: boolean }) {
  const [editing, setEditing] = useState(p.startEditing || !p.raw.replace(/^\s*# [^\n]*\n?/, "").trim());
  const title = /^\s*# ([^\n]*)/.exec(p.raw)?.[1] ?? p.entry.title;
  const links = useMemo(() => backlinks(p.pages, p.entry), [p.pages, p.entry]);
  const setTitle = (t: string) => p.write(/^\s*# [^\n]*/.test(p.raw) ? p.raw.replace(/^\s*# [^\n]*/, `# ${t}`) : `# ${t}\n\n${p.raw}`);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "e") {
        e.preventDefault();
        setEditing((x) => !x);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => () => forgetImage(p.path), [p.path]);
  return (
    <div className="mp">
      <div className="mp-inner">
        <div className="mp-kicker">
          <FileText size={13} /> Note · {when(p.entry.modified)}
        </div>
        <input className="mp-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Untitled" />
        <div className="mp-actions">
          <button className={`lv-btn${editing ? " on" : ""}`} onClick={() => setEditing((x) => !x)} title="Write or read (⌘E)">
            {editing ? <Eye size={14} /> : <PenLine size={14} />} {editing ? "Read" : "Edit"}
          </button>
          <button className={`lv-btn icon${p.starred ? " starred" : ""}`} onClick={p.onStar} title="Star">
            <Star size={15} fill={p.starred ? "currentColor" : "none"} />
          </button>
          <button className="lv-btn icon" onClick={() => void api.notesReveal(p.path)} title="Show in Finder">
            <FolderOpen size={15} />
          </button>
        </div>
        <MdDoc value={p.raw} onChange={p.write} editing={editing} setEditing={setEditing} pages={p.pages} at={p.path} onLink={p.onLink} onTag={p.onTag} className="mp-doc" />
        {links.length > 0 && (
          <section className="lv-links single">
            <div>
              <h3>Linked from</h3>
              {links.map((x) => (
                <button key={x.path} className="lv-linkrow" onClick={() => p.onOpen(x.path)}>
                  {x.kind === "lesson" ? <GraduationCap size={13} /> : <FileText size={13} />} {x.title}
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="nl-loading">
      {[0, 1, 2].map((k) => (
        <motion.span key={k} animate={{ y: [0, -6, 0], opacity: [0.35, 1, 0.35] }} transition={{ repeat: Infinity, duration: 0.9, delay: k * 0.13 }} />
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ menus and dialogs

function ContextMenu({ menu, close }: { menu: Menu | null; close: () => void }) {
  const [sub, setSub] = useState<number | null>(null);
  useEffect(() => setSub(null), [menu]);
  if (!menu) return null;
  const x = Math.min(menu.x, window.innerWidth - 230);
  const y = Math.min(menu.y, window.innerHeight - menu.items.length * 32 - 20);
  return (
    <AnimatePresence>
      <motion.div className="cm" style={{ left: x, top: y }} initial={{ opacity: 0, scale: 0.94, y: -4 }} animate={{ opacity: 1, scale: 1, y: 0 }} transition={{ duration: 0.12 }} onClick={(e) => e.stopPropagation()}>
        {menu.items.map((it, k) =>
          it === "sep" ? (
            <div key={k} className="cm-sep" />
          ) : it.colors ? (
            <div key={k} className="cm-colors">
              <span>{it.label}</span>
              {it.colors.map((c) => (
                <button key={c} style={{ background: c }} onClick={() => (it.pick?.(c), close())} />
              ))}
            </div>
          ) : (
            <div key={k} className="cm-row-wrap" onMouseEnter={() => setSub(it.sub ? k : null)}>
              <button
                className={`cm-row${it.danger ? " danger" : ""}`}
                onClick={() => {
                  if (it.sub) return setSub(k);
                  it.run?.();
                  close();
                }}
              >
                <span className="cm-ico">{it.icon}</span>
                {it.label}
                {it.sub && <ChevronRight size={13} className="cm-more" />}
              </button>
              {it.sub && sub === k && (
                <motion.div className="cm sub" initial={{ opacity: 0, x: -4 }} animate={{ opacity: 1, x: 0 }}>
                  {it.sub.map((s, j) =>
                    s === "sep" ? null : (
                      <button
                        key={j}
                        className="cm-row"
                        onClick={() => {
                          s.run?.();
                          close();
                        }}
                      >
                        <span className="cm-ico">
                          <Folder size={13} />
                        </span>
                        {s.label}
                      </button>
                    ),
                  )}
                </motion.div>
              )}
            </div>
          ),
        )}
      </motion.div>
    </AnimatePresence>
  );
}

function AskDialog({ ask, close }: { ask: Ask | null; close: () => void }) {
  const [v, setV] = useState("");
  useEffect(() => setV(ask?.value ?? ""), [ask]);
  const ok = () => {
    ask?.run(v);
    close();
  };
  return (
    <AnimatePresence>
      {ask && (
        <motion.div className="dlg-back" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={close}>
          <motion.div className="dlg" initial={{ opacity: 0, scale: 0.94, y: 10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={SPRING} onMouseDown={(e) => e.stopPropagation()}>
            <h3>{ask.title}</h3>
            {ask.label && <p>{ask.label}</p>}
            {!ask.noInput && (
              <input
                autoFocus
                value={v}
                onChange={(e) => setV(e.target.value)}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") ok();
                  if (e.key === "Escape") close();
                }}
              />
            )}
            <div className="dlg-row">
              <button className="dlg-cancel" onClick={close}>
                Cancel
              </button>
              <button className={`dlg-ok${ask.danger ? " danger" : ""}`} onClick={ok} autoFocus={ask.noInput}>
                {ask.ok}
              </button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
