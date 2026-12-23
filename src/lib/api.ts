import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { PlotAxis, PlotFollow, PlotMark, PlotSeries } from "../board/plot";

export type Picture = { url: string; width: number; height: number; page: string; title: string; credit: string };

export type BoardItem = {
  type: string;
  id?: string;
  text?: string;
  latex?: string;
  from?: string;
  to?: string;
  target?: string;
  points?: [number, number][];
  // graph: a real plot (see board/plot.ts)
  axes?: { x?: PlotAxis; y?: PlotAxis };
  series?: PlotSeries[]; // curves from formulas ("expr") or "points"
  params?: Record<string, number>; // named numbers the formulas use
  marks?: PlotMark[]; // labelled reference lines
  follow?: PlotFollow[] | PlotFollow; // dots that ride on the curves
  play?: unknown; // what moves by itself (see board/motion.ts)
  rows?: string[][];
  label?: string;
  shape?: string; // rect, ellipse, diamond, triangle, hexagon, parallelogram, cylinder, cloud, document, person, note
  color?: string;
  targets?: string[]; // group
  dashed?: boolean; // arrow
  both?: boolean; // arrow with two heads
  x?: number; // set by the board once placed
  y?: number;
  // Richer visuals
  icon?: string; // icon item / icon inside a box: "user", "skull", "server"… (Lucide names or plain words)
  fill?: string; // box fill: solid (default), hachure, cross, dots, zigzag, none
  in?: string; // the frame (panel) this item belongs to
  lang?: string; // code
  highlight?: number[]; // code: 1-based lines to mark
  actors?: (string | { name: string; icon?: string; color?: string })[]; // sequence
  steps?: { from?: string; to?: string; text?: string; color?: string; dashed?: boolean; note?: string; over?: string }[]; // sequence
  objects?: Model3DObject[]; // model3d
  links?: (string[] | { from: string; to: string; flow?: boolean; color?: string; label?: string; arrow?: boolean; arc?: boolean; dashed?: boolean })[]; // model3d
  on?: string | string[]; // focus3d: the part(s) to fly to ("all" or nothing = whole scene)
  spin?: boolean; // model3d: slow turntable
  history?: unknown[]; // scene: every version of it the lesson sent, oldest first
  query?: string; // image: what to look for ("Voyager 1 spacecraft")
};

export type Model3DObject = {
  id?: string;
  kind?: string; // a ready-made part: server, laptop, monitor, phone, database, cloud, person, attacker, router, firewall, lock, key, shield, globe, document, packet, cookie, chip, atom, sun, planet, dna
  scale?: number; // size of a ready-made part (1 = about one unit tall)
  anim?: string; // spin, bob, pulse, orbit
  around?: string; // orbit: the part to circle
  radius?: number;
  speed?: number;
  shape?: string; // box, sphere, cylinder, cone, torus, capsule, plane, ring
  pos?: [number, number, number];
  size?: number | [number, number, number];
  rot?: [number, number, number]; // degrees
  color?: string;
  label?: string;
  opacity?: number;
};

/** A mark on the learner's real screen (see core.txt, SCREEN). Points at a line
 *  of ON SCREEN NOW by number, words in it by quoting them, or a picture. */
export type ScreenAction = {
  type: string;
  line?: number;
  lines?: [number, number];
  text?: string;
  figure?: number;
  /** A spot inside the picture, as fractions of its width and height. */
  at?: [number, number];
  size?: number;
  to_line?: number;
  to_text?: string;
  to_figure?: number;
  label?: string;
  color?: string;
  /** The number on a "number" mark. */
  n?: number;
};

export type Step = {
  say?: string;
  board?: BoardItem[];
  screen?: ScreenAction[];
  /** How to deliver it: excited, curious, serious, warning, calm, reveal, quick, recap… */
  tone?: string;
  /** A natural pause to check in ("Make sense so far?"): Maven waits for a reply. */
  checkin?: boolean;
  /** Maven's question before teaching ("Did you mean SSR or SSRF?"): the lesson waits for the answer. */
  clarify?: boolean;
};

/** Maven wasn't sure what was meant and asked first; answering restarts the lesson the same way. */
export type Clarify = {
  ask: string;
  options: string[];
  retry: { mode: string; selection?: string; question?: string | null; focus?: string | null; where_text?: string | null };
};

export type Settings = {
  hotkey: string;
  voice: string;
  speed: number;
  quiet: boolean;
  pronunciations: Record<string, string>;
  monthly_cap: number;
  notes_dir: string;
  denylist: string[];
  routing: { quick: string; question: string; deeper: string; expert: string; utility: string; visualize: string; chat: string };
  annotations: boolean;
  theme: "auto" | "dark" | "light";
  gemini_free_tier: boolean;
  onboarded: boolean;
  last_learning_question: string;
  launch_at_login: boolean;
  lasso: boolean;
  capture_mode: "lasso" | "text";
  listen: boolean;
  voice_input: boolean;
  barge_in: boolean;
  cursor_color: string;
  /** Lessons may search the web when a question needs fresh facts. */
  web_search?: boolean;
  /** A small picture of the screen goes with a question when it shows pictures, so Maven can mark inside them. */
  screen_vision?: boolean;
};

export type ModelDef = {
  provider: string;
  id: string;
  label: string;
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
  free_tier?: boolean;
};
export type ModelsConfig = {
  providers: Record<string, { label: string; base: string }>;
  models: Record<string, ModelDef>;
  max_tokens: Record<string, number>;
};

export type UsageRow = {
  ts: string;
  mode: string;
  model: string;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
  cost: number;
  ttft_ms: number;
  total_ms: number;
};

export type Voice = { id: string; name: string; lang: string; quality: string };

/** One page in the notes library (see src-tauri/src/notes.rs). */
export type NotePage = {
  path: string;
  name: string;
  kind: "lesson" | "md";
  title: string;
  created: number;
  modified: number;
  domain?: string | null;
  level?: string | null;
  steps: number;
  thumb?: string | null;
  tags: string[];
  links: string[];
  sources: number;
  excerpt: string;
  text: string;
};
export type NotesListing = {
  root: string;
  folders: { path: string; name: string; modified: number }[];
  pages: NotePage[];
  library: { starred?: string[]; colors?: Record<string, string>; recent?: string[] };
};

export const api = {
  startLesson: (args: {
    mode: string;
    selection?: string;
    question?: string;
    board?: string;
    prior?: { selection: string; script: string };
    where_text?: string;
    focus?: string; // what the learner said they want (e.g. "visualize the handshake")
    clarified?: boolean; // answers Maven's clarifying question
    aside?: boolean; // asked in the middle of a lesson: runs beside it, the lesson waits
  }) => invoke<string>("start_lesson", { args }),
  /** A question with no lesson to belong to (after small talk): answered from the start, like the first one. */
  askAnew: (question: string) => invoke("ask_anew", { question }),
  /** A lesson is on (the hotkey then cuts in with a question instead of starting over). */
  lessonLive: (on: boolean) => invoke("lesson_live", { on }),
  cancelLesson: () => invoke("cancel_lesson"),
  closeBoard: (keepMarks = false) => invoke("close_board", { keepMarks }),
  revealBoard: () => invoke("reveal_board"),
  // Extra boards (one per panel) and the wires between boards.
  openSheet: (index: number) => invoke("open_sheet", { index }),
  growSheet: (width: number, height: number) => invoke("grow_sheet", { width, height }),
  closeSheet: () => invoke("close_sheet"),
  closeSheets: () => invoke("close_sheets"),
  closeSheetLabel: (label: string) => invoke("close_sheet_label", { label }),
  hideMainBoard: () => invoke("hide_main_board"),
  setWires: (wires: { from: string; to: string; text?: string; color?: string }[]) => invoke("set_wires", { wires }),
  focusBoard: () => invoke("focus_board"),
  native: <T = unknown>(cmd: string, args: Record<string, unknown> = {}) => invoke<T>("native_call", { cmd, args }),
  annotate: (actions: ScreenAction[]) => invoke("annotate", { actions }),
  clearAnnotations: () => invoke("clear_annotations"),
  keep: (args: { term: string; transcript: string[]; script: string; png?: string; as_example: boolean; downloads?: string }) =>
    invoke<string>("keep", { args }),
  getSettings: () => invoke<Settings>("get_settings"),
  saveSettings: (settings: Settings) => invoke("save_settings", { settings }),
  getModels: () => invoke<ModelsConfig>("get_models"),
  keyStatus: () => invoke<Record<string, boolean>>("key_status"),
  setKey: (provider: string, key: string) => invoke<string>("set_key", { provider, key }),
  testKey: (provider: string) => invoke<string>("test_key", { provider }),
  spend: () => invoke<{ spend: number; cap: number; downgrade: boolean; stopped: boolean }>("spend_status"),
  usageRows: () => invoke<UsageRow[]>("usage_rows"),
  benchmark: () =>
    invoke<{ key: string; label: string; ttft_ms: number | null; total_ms: number | null; error: string | null }[]>(
      "benchmark",
    ),
  readFile: (name: string) => invoke<string>("read_file", { name }),
  /** Your own scene objects (~/Maven/objects/*.json), by name. */
  listObjects: () => invoke<Record<string, string>>("list_objects"),
  writeFile: (name: string, body: string) => invoke("write_file", { name, body }),
  openPath: (which: string) => invoke("open_path", { which }),
  openUrl: (url: string) => invoke("open_url", { url }),
  /** A real picture for a board "image" item (Wikipedia / Wikimedia Commons), or null. */
  findPicture: (query: string) => invoke<Picture | null>("find_picture", { query }),
  openSettings: (tab?: string) => invoke("open_settings_cmd", { tab }),
  extStatus: () => invoke<boolean>("ext_status"),
  interviewDraft: (answers: { q: string; a: string }[]) =>
    invoke<{ section: string; text: string }[]>("interview_draft", { answers }),
  saveProfile: (lines: { section: string; text: string }[]) => invoke("save_profile", { lines }),
  useSampleProfile: () => invoke("use_sample_profile"),
  startInterview: () => invoke("start_interview"),
  learningCheck: () => invoke<string | null>("learning_check"),
  proposeLine: (question: string, answer: string) =>
    invoke<{ section: string; text: string }>("propose_line", { question, answer }),
  appendProfileLine: (section: string, text: string) => invoke("append_profile_line", { section, text }),
  growBoard: (width: number, height: number) => invoke("grow_board", { width, height }),
  // The notes library (~/Maven/notes): folders, lesson revision pages, Markdown pages.
  notesOpen: (path?: string) => invoke("notes_open", { path }),
  notesList: () => invoke<NotesListing>("notes_list"),
  notesRead: (path: string) => invoke<string>("notes_read", { path }),
  notesImage: (path: string) => invoke<string>("notes_image", { path }),
  notesWrite: (path: string, content: string) => invoke("notes_write", { path, content }),
  notesSaveLesson: (page: unknown, at?: string, png?: string) => invoke<string>("notes_save_lesson", { page, at, png }),
  notesRename: (from: string, to: string) => invoke<string>("notes_rename", { from, to }),
  notesTrash: (path: string) => invoke("notes_trash", { path }),
  notesNewFolder: (parent: string, name: string) => invoke<string>("notes_new_folder", { parent, name }),
  notesNewPage: (parent: string, title: string) => invoke<string>("notes_new_page", { parent, title }),
  notesReveal: (path: string) => invoke("notes_reveal", { path }),
  islandInfo: () => invoke<{ has_notch: boolean; width: number; height: number }>("island_info"),
  islandPanel: (width: number, height: number) => invoke("island_panel", { width, height }),
  islandClosed: (width: number) => invoke("island_closed", { width }),
  islandCollapse: () => invoke("island_collapse"),
  lassoDone: (rect: { x: number; y: number; w: number; h: number }, points: [number, number][]) => invoke("lasso_done", { rect, points }),
  lassoCancel: () => invoke("lasso_cancel"),
  lassoLog: (line: string) => invoke("lasso_log", { line }),
};

export function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return listen<T>(event, (e) => cb(e.payload));
}

export function applyTheme(theme: string) {
  const root = document.documentElement;
  if (theme === "dark" || theme === "light") root.setAttribute("data-theme", theme);
  else root.removeAttribute("data-theme");
}

export function pronounce(text: string, dict: Record<string, string>): string {
  let out = text;
  for (const [k, v] of Object.entries(dict)) {
    if (!k.trim()) continue;
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(^|[^\\w])${esc}(?=[^\\w]|$)`, "g"), `$1${v}`);
  }
  return out;
}

export const hotkeyLabel = (s: string) =>
  s
    .replace(/Control|Ctrl/gi, "⌃")
    .replace(/Alt|Option/gi, "⌥")
    .replace(/Shift/gi, "⇧")
    .replace(/Super|Cmd|Command|Meta/gi, "⌘")
    .replace(/\+/g, "")
    .replace(/Space/i, "Space");
