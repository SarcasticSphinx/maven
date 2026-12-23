import { emit, emitTo } from "@tauri-apps/api/event";
import {
  BookmarkPlus,
  BookOpen,
  Mic,
  ChevronRight,
  FolderOpen,
  MessageCircleQuestionMark,
  Pause,
  Play,
  RotateCcw,
  ScrollText,
  SendHorizontal,
  Star,
  Volume2,
  VolumeX,
  X,
  Check,
  Globe,
} from "lucide-react";
import { AnimatePresence, motion, useAnimate, type Transition } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, applyTheme, hotkeyLabel, on, type BoardItem, type Clarify, type Settings, type Step } from "../lib/api";
import { Mark } from "../lib/Mark";
import { Canvas, KNOWN_TYPES, askName, askWhere, type AskAt, type CanvasHandle } from "./Canvas";
import { normalizeItem } from "./normalize";
import { parseBoardsCommand, type BoardsCommand } from "./boardsVoice";
import { Key } from "./Key";
import { PartChat, partTitle, type PartAsk } from "./PartChat";
import { loadCustom } from "./iso/custom";

/** Your own scene objects from ~/Maven/objects: read at start and again before each lesson. */
const loadObjects = () =>
  void api
    .listObjects()
    .then((files) => loadCustom(files && typeof files === "object" ? files : {}))
    .catch(() => {});
import { Interview } from "./Interview";
import { useDictation } from "../lib/dictation";
import { Player, toneRate } from "./player";
import { Recorder, type LessonPage, type Picture, type Source } from "../notes/record";
import { BoardHeading } from "./BoardHeading";

type Entry = { kind: "say" | "q"; text: string };
const host = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
type Crumb = { term: string; selection: string; items: BoardItem[]; transcript: Entry[]; script: string[] };
type Phase = "idle" | "capturing" | "context" | "lesson" | "empty" | "error" | "interview";
type Status = { model?: string; cost?: number; ttft?: number | null; spend?: number; cap?: number; note?: string | null; source?: string; title?: string };

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
/** Extra board windows (src-tauri/src/sheets.rs COUNT). */
const SHEET_COUNT = 6;
const YES = /^\W*(yes|yeah|yep|yup|sure|ok(ay)?|go on|go ahead|continue|carry on|please|let'?s|sounds good|back to)\b/i;
const NO = /^\W*(no|nope|nah|stop|that'?s (all|enough|it)|i'?m (good|done)|done|never mind|leave it)\b/i;
const SPRING: Transition = { type: "spring", stiffness: 320, damping: 34 };
const pop = { initial: { opacity: 0, y: 8, scale: 0.96 }, animate: { opacity: 1, y: 0, scale: 1 }, exit: { opacity: 0, y: 6, scale: 0.97 }, transition: SPRING };
const short = (s: string, n = 34) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export function Board() {
  const canvas = useRef<CanvasHandle>(null);
  const [scope, animateCard] = useAnimate();
  const input = useRef<HTMLInputElement>(null);
  const lessonId = useRef<string | null>(null);
  const [, force] = useState(0);
  const rerender = () => force((n) => n + 1);

  const [phase, setPhase] = useState<Phase>("idle");
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [selection, setSelection] = useState("");
  const [appName, setAppName] = useState("");
  const [needsAx, setNeedsAx] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({});
  const [loading, setLoading] = useState(false);
  const [crumbs, setCrumbs] = useState<Crumb[]>([]);
  const [transcript, setTranscript] = useState<Entry[]>([]);
  const transcriptRef = useRef<Entry[]>([]);
  const script = useRef<string[]>([]);
  const [caption, setCaption] = useState("");
  const [showTranscript, setShowTranscript] = useState(false);
  const [ended, setEnded] = useState(false);
  const [question, setQuestion] = useState("");
  const [keepMenu, setKeepMenu] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  // Maven's own listening (after a selection or Control + Option); `hold` while the key is down.
  const [listen, setListen] = useState<{ text: string; level: number; hold?: boolean } | null>(null);
  const [learning, setLearning] = useState<{ q: string; a: string; proposal?: { section: string; text: string }; busy?: boolean } | null>(null);
  // Talk instead of typing: text boxes listen by default.
  const dict = useDictation((m) => flash(`Voice input is unavailable: ${m}`));
  const voiceOn = useRef(true);
  // Talking over Maven: while it speaks it listens; your own words (not its
  // script echoing from the speakers) pause it and become a question.
  const bargeOn = useRef(true);
  // Only with headphones: on speakers the mic hears Maven itself (checked each lesson).
  const headphones = useRef(false);
  const bargeRef = useRef<{ sid: string; capturing: boolean; start: number; timer: number; last: string } | null>(null);
  const [bargeText, setBargeText] = useState<string | null>(null);
  // The board starts invisible; it only appears when a lesson starts drawing.
  const [stealth, setStealth] = useState(true);
  const stealthRef = useRef(true);
  const fromRef = useRef<[number, number]>([0, 0]);
  const growing = useRef(false);
  const pendingDraw = useRef<BoardItem[]>([]);
  // Extra boards: panel id -> sheet window, item id -> sheet window, what each holds.
  const sheetOf = useRef(new Map<string, string>());
  const itemSheet = useRef(new Map<string, string>());
  const sheetItems = useRef(new Map<string, BoardItem[]>());
  const sheetTitles = useRef(new Map<string, string>());
  const wires = useRef<{ from: string; to: string; text?: string; color?: string }[]>([]);
  const opening = useRef(new Map<string, Promise<void>>());
  // A clicked part is explained on its own new board: the frame waiting for
  // the next answer, the one the current answer draws on, and the boards made so far.
  const detailNext = useRef<{ id: string; title: string } | null>(null);
  const detailNow = useRef<{ id: string; title: string; made: boolean } | null>(null);
  const detailIds = useRef<string[]>([]);
  const detailN = useRef(0);
  // A clicked part's chat bubble, and the question about it that waits for its answer
  // (since: the lesson playing when it was asked; sheet: the extra board it came from).
  const [part, setPartState] = useState<PartAsk | null>(null);
  const partRef = useRef<PartAsk | null>(null);
  const setPart = (p: PartAsk | null) => {
    partRef.current = p;
    setPartState(p);
  };
  const [partQ, setPartQ] = useState("");
  const partWait = useRef<{ since: string | null; sheet?: string; timer: number } | null>(null);
  // Maven was talking when the bubble opened: it waits, and carries on if you close it.
  const partResume = useRef(false);
  const boardEl = useRef<HTMLDivElement>(null);
  const [greeting, setGreeting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Maven asked what you meant before teaching: the question waits for your answer.
  const [clarify, setClarifyState] = useState<Clarify | null>(null);
  /** Web pages the lesson's answer drew on (when it searched). */
  const [sources, setSources] = useState<Source[]>([]);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const clarifyRef = useRef<Clarify | null>(null);
  const setClarify = (c: Clarify | null) => {
    clarifyRef.current = c;
    setClarifyState(c);
  };

  // A question asked in the middle of a lesson (the hotkey again, a clicked
  // part, talking over Maven): the lesson is set aside where it is, the
  // question gets its own answer on a board of its own, then the lesson carries on.
  const asideId = useRef<string | null>(null);
  const asidePending = useRef(false);
  /** What was just answered was small talk: there is no lesson for a question to belong to. */
  const chatted = useRef(false);
  // An answer's board is titled with its topic (the plan names it), never with what was said.
  const asideDetail = useRef<{ id: string; title: string; made: boolean; topic?: boolean } | null>(null);
  const asideInfo = useRef<{ q: string; about?: string; clarify?: string } | null>(null);
  const interrupted = useRef(false);
  const asideN = useRef(0);
  // Every board gets a number as it appears (the main board too), shown faintly in its corner.
  const boardNo = useRef(0);
  const [mainNo, setMainNoState] = useState<number | null>(null);
  const mainNoRef = useRef<number | null>(null);
  const setMainNo = (n: number | null) => {
    mainNoRef.current = n;
    setMainNoState(n);
  };
  const sheetNo = useRef(new Map<string, number>());
  // End of the lesson: Maven asked whether to keep any boards (it never closes one by itself).
  const [offerKeep, setOfferKeep] = useState(false);
  const [mainKept, setMainKept] = useState(false);
  const endAsked = useRef(false);
  // A line Maven says on its own (outside a lesson), and what follows once it's said.
  const afterSpeech = useRef<{ uid: string; fn: () => void } | null>(null);
  const snaps = useRef(new Map<string, (png?: string) => void>());
  // The board's heading: the topic the lesson named (a "heading" item retitles it for a new part).
  const [heading, setHeadingState] = useState<{ text: string; domain?: string; n: number } | null>(null);
  const headingN = useRef(0);
  const setHeading = (text: string | null, domain?: string) => {
    if (!text?.trim()) return setHeadingState(null);
    setHeadingState((h) => (h?.text === text.trim() ? h : { text: text.trim(), domain: domain ?? h?.domain, n: ++headingN.current }));
  };
  // Every lesson is saved as a revision page in the notes library as it is taught (no model call).
  const thumb = useRef<string | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const recorder = useMemo(
    () =>
      new Recorder(async (page: LessonPage, at?: string) => {
        const path = await api.notesSaveLesson(page, at, thumb.current);
        thumb.current = undefined; // a picture is written once; later saves keep it
        if (path) setSavedAt(path);
        return path;
      }),
    [],
  );

  const pushTranscript = (e: Entry) => {
    transcriptRef.current = [...transcriptRef.current, e];
    setTranscript(transcriptRef.current);
  };
  const setTranscriptAll = (list: Entry[]) => {
    transcriptRef.current = list;
    setTranscript(list);
  };

  const player = useMemo(
    () =>
      new Player({
        apply: (i, step: Step) => {
          if (lessonId.current) recorder.step("lesson", lessonId.current, i, step);
          if (Array.isArray((step as { sources?: Source[] }).sources)) recorder.sources((step as { sources: Source[] }).sources);
          // A scene is built while this step is spoken: it gets the words, their
          // pace and the moment they started, so each part appears as it is named.
          const cue = { __say: step.say ?? "", __rate: player.speed * toneRate(step.tone), __at: performance.now() };
          const board = step.board?.map((b) => (b && b.type === "scene" ? ({ ...b, ...cue } as BoardItem) : b));
          // Panels go to their own boards; only what's left is drawn here.
          const mine = board?.length ? latest.current.route(board) : [];
          if (mine.some((b) => b.type !== "clear")) latest.current.reveal();
          if (mine.length) {
            if (growing.current) pendingDraw.current.push(...mine);
            else canvas.current?.add(mine);
          }
          if (step.say?.trim()) pushTranscript({ kind: "say", text: step.say.trim() });
          if (step.screen?.length) void api.annotate(step.screen).catch(() => {});
        },
        caption: (t) => setCaption(t),
        finished: () => {
          latest.current.stopBarge();
          setEnded(true);
          setCaption("");
          // Maven asked what you meant: listen for the answer (or a tap on an option).
          if (latest.current.clarifying()) {
            latest.current.listenClarify();
            return;
          }
          // The lesson is over: Maven asks whether to keep any boards, and
          // listens for that or for a follow-up. Boards are never closed for you.
          latest.current.endOfLesson();
        },
        change: rerender,
        checkin: () => latest.current.onCheckin(),
      }),
    [],
  );

  // The answer to a question asked mid-lesson plays on its own player, so the
  // lesson's own steps (still arriving) wait untouched in the main one.
  const aside = useMemo(
    () =>
      new Player(
        {
          apply: (i, step: Step) => {
            recorder.step("aside", asideDetail.current?.id ?? asideId.current ?? "aside", i, step);
            if (Array.isArray((step as { sources?: Source[] }).sources)) recorder.sources((step as { sources: Source[] }).sources);
            const cue = { __say: step.say ?? "", __rate: aside.speed * toneRate(step.tone), __at: performance.now() };
            // An answer beside the lesson never wipes the boards.
            const board = step.board?.filter((b) => b && b.type !== "clear").map((b) => (b.type === "scene" ? ({ ...b, ...cue } as BoardItem) : b));
            const mine = board?.length ? latest.current.route(board, asideDetail.current) : [];
            if (mine.length) {
              latest.current.reveal();
              if (growing.current) pendingDraw.current.push(...mine);
              else canvas.current?.add(mine);
            }
            if (step.say?.trim()) pushTranscript({ kind: "say", text: step.say.trim() });
            if (step.screen?.length) void api.annotate(step.screen).catch(() => {});
          },
          caption: (t) => setCaption(t),
          finished: () => latest.current.asideFinished(),
          change: rerender,
          checkin: () => window.setTimeout(() => aside.resume(), 1800),
        },
        1_000_000,
      ),
    [],
  );

  const applySettings = (s: Settings) => {
    setSettings(s);
    for (const pl of [player, aside]) {
      pl.speed = s.speed;
      pl.voice = s.voice;
      pl.dict = s.pronunciations;
      pl.quiet = s.quiet;
    }
    voiceOn.current = s.voice_input !== false;
    bargeOn.current = s.barge_in !== false;
    applyTheme("light"); // the board is always a white whiteboard; Settings follows the theme setting
  };

  // The card starts invisible: the window is shown (click-through) before any
  // event arrives, and must not flash the last board.
  useLayoutEffect(() => {
    if (scope.current) {
      scope.current.style.opacity = "0";
      scope.current.style.transform = "scale(0.04)";
    }
  }, []);

  // ------------------------------------------------ events from the Rust core

  useEffect(loadObjects, []);
  useEffect(() => {
    void api.getSettings().then(applySettings);
    const subs = [
      on<{ phase: string; selection?: string; app?: string; error?: string; accessibility?: boolean; from?: [number, number] | null }>("board:open", (p) => {
        if (p.phase === "capturing" || p.phase === "assist") {
          latest.current.stopDictation();
          latest.current.dropAside();
          setNotice(null);
          // Stay invisible until something is drawn (see reveal()).
          const el = scope.current;
          if (el) {
            el.style.opacity = "0";
            el.style.transform = "scale(0.04)";
          }
          fromRef.current = p.from ?? [0, 0];
          stealthRef.current = true;
          setStealth(true);
          setGreeting(p.phase === "assist");
          player.reset();
          pendingDraw.current = [];
          canvas.current?.clear();
          setTranscriptAll([]);
          script.current = [];
          setCrumbs([]);
          setSelection("");
          setError(null);
          setEnded(false);
          setLearning(null);
          setClarify(null);
          setKeepMenu(false);
          setShowTranscript(false);
          setStatus({});
          setCaption("");
          setAppName(p.app ?? "");
          setHeading(null);
          setSavedAt(null);
          setPhase("capturing");
          setLoading(true);
        } else if (p.phase === "context") {
          setGreeting(false);
          setSelection(p.selection ?? "");
          setCrumbs([{ term: p.selection ?? "", selection: p.selection ?? "", items: [], transcript: [], script: [] }]);
          setPhase("context");
        } else if (p.phase === "empty") {
          latest.current.reveal();
          setNeedsAx(p.accessibility === false);
          setLoading(false);
          setPhase("empty");
        } else if (p.phase === "error") {
          latest.current.reveal();
          setError(p.error ?? "Something went wrong");
          setLoading(false);
          setPhase("error");
        }
      }),
      on<{ id: string; mode: string; selection: string; model: string; note?: string; source?: string; title?: string; location?: string; aside?: boolean; chat?: boolean }>("lesson:start", (p) => {
        if (p.aside) {
          // The answer to a question asked mid-lesson (its id may arrive before the call returns).
          if (!asideId.current && asidePending.current) asideId.current = p.id;
          return;
        }
        lessonId.current = p.id;
        chatted.current = !!p.chat;
        // A new lesson of its own: any answer beside the old one stops.
        latest.current.dropAside();
        loadObjects();
        latest.current.stopDictation();
        latest.current.stopBarge();
        void api
          .native<{ headphones: boolean }>("outputRoute")
          .then((r) => (headphones.current = !!r?.headphones))
          .catch(() => (headphones.current = false));
        detailNow.current = p.mode === "question" && detailNext.current ? { ...detailNext.current, made: false } : null;
        detailNext.current = null;
        if (p.mode !== "question") {
          // A new lesson: a new revision page (the last one is saved first) and no heading until it names its topic.
          recorder.begin(p.id, { app: p.source || undefined, doc: p.title || undefined, location: p.location || undefined, selection: p.selection || undefined, mode: p.mode });
          thumb.current = undefined;
          setSavedAt(null);
          setHeading(null);
          latest.current.partDone(true);
          latest.current.resetSheets();
          latest.current.resetNumbers();
          canvas.current?.clear();
          setTranscriptAll([]);
          script.current = [];
        }
        player.reset();
        if (p.mode !== "question") {
          setSources([]);
          setSourcesOpen(false);
        }
        setClarify(null);
        setEnded(false);
        setError(null);
        setLoading(true);
        setPhase("lesson");
        setStatus((s) => ({ ...s, model: p.model, note: p.note, source: p.source, title: p.title }));
      }),
      // A real picture landed on a board: its page joins the lesson's sources.
      on<{ url: string; title: string }>("lesson:picture", (p) => {
        if (!p?.url) return;
        setSources((had) => (had.some((h) => h.url === p.url) ? had : [...had, { url: p.url, title: p.title }].slice(0, 10)));
      }),
      on<{ id: string; title: string; aside?: boolean; domain?: string | null; level?: string | null }>("lesson:title", (p) => {
        if (!p.title) return;
        if (!p.aside) {
          // The lesson named its topic: it heads the board and titles the lesson's page.
          if (p.id !== lessonId.current) return;
          recorder.title(p.title, { domain: p.domain ?? undefined, level: p.level ?? undefined });
          setHeading(p.title, p.domain ?? undefined);
          return;
        }
        if (asideId.current ? p.id !== asideId.current : !asidePending.current) return;
        const d = asideDetail.current;
        recorder.partTitle(p.title);
        if (!d || !d.topic) return;
        d.title = p.title;
        // Its board is already up: retitle it.
        const label = sheetOf.current.get(d.id);
        if (label) {
          sheetTitles.current.set(label, p.title);
          void emitTo(label, "sheet:title", { to: label, title: p.title }).catch(() => {});
        }
      }),
      on<{ id: string; index: number; step: Step; aside?: boolean }>("lesson:step", (p) => {
        if (p.aside) {
          if (p.id !== asideId.current) return;
          if (partWait.current && partWait.current.since !== p.id) latest.current.partDone();
          setLoading(false);
          aside.push(p.step);
          return;
        }
        if (p.id !== lessonId.current) return;
        // The answer to a clicked part has started: the bubble and the pulse go.
        if (partWait.current && partWait.current.since !== p.id) latest.current.partDone();
        setLoading(false);
        script.current.push(JSON.stringify(p.step));
        player.push(p.step);
      }),
      // Web pages a searched answer used: they go on the lesson's page.
      on<{ id: string; sources?: Source[] }>("lesson:sources", (p) => recorder.sources(p.sources ?? [])),
      on<Partial<Picture>>("lesson:picture", (p) => recorder.picture(p)),
      on<{ id: string; error?: string; cost?: number; ttft_ms?: number; spend?: number; cap?: number; clarify?: Clarify | null; aside?: boolean; about?: string | null; sources?: Source[] }>("lesson:done", (p) => {
        // Pages a searched answer used, kept with the lesson (an answer beside it adds its own).
        const found = p.sources ?? [];
        if (found.length) recorder.sources(found);
        if (found.length && (p.aside ? p.id === asideId.current : p.id === lessonId.current))
          setSources((had) => [...had, ...found.filter((f) => !had.some((h) => h.url === f.url))].slice(0, 8));
        if (p.aside) {
          // It can fail before the call that started it has returned its id.
          if (!asideId.current && asidePending.current) asideId.current = p.id;
          if (p.id !== asideId.current) return;
          asidePending.current = false;
          if (partWait.current && partWait.current.since !== p.id) latest.current.partDone();
          setLoading(false);
          if (asideInfo.current) {
            asideInfo.current.about = p.about ?? undefined;
            if (p.clarify?.ask) asideInfo.current.clarify = p.clarify.ask;
          }
          if (p.error) latest.current.tell(p.error);
          aside.done();
          return;
        }
        // It failed before it could start (no key, the monthly cap): the board
        // has never heard of it, but it is what they are waiting for.
        const at = (id?: string | null) => Number(id?.slice(1)) || 0;
        if (p.error && p.id !== lessonId.current && phaseRef.current !== "idle" && at(p.id) > at(lessonId.current)) {
          lessonId.current = p.id;
          player.reset();
          setPhase("lesson");
        }
        if (p.id !== lessonId.current) return;
        if (partWait.current && partWait.current.since !== p.id) latest.current.partDone();
        setLoading(false);
        if (p.clarify?.ask) {
          // Show the question with its options; the board opens for it.
          setClarify({ ask: p.clarify.ask, options: p.clarify.options ?? [], retry: p.clarify.retry ?? { mode: "quick" } });
          latest.current.reveal();
        }
        if (p.error) {
          latest.current.reveal();
          setError(p.error);
        }
        setStatus((s) => ({ ...s, cost: p.cost, ttft: p.ttft_ms, spend: p.spend ?? s.spend, cap: p.cap ?? s.cap }));
        player.done();
      }),
      on<{ event: string; uid?: string; text?: string; level?: number; sid?: string; reason?: string }>("native", (ev) => {
        if (ev.sid && ev.sid === bargeRef.current?.sid) {
          latest.current.onBarge(ev);
          return;
        }
        // Maven's own listening (after a selection or Control + Option), not the question box.
        const core = !ev.sid?.startsWith("dict-");
        if (ev.event === "listen_partial") core && setListen((l) => (l ? { ...l, text: ev.text ?? "" } : l));
        else if (ev.event === "listen_level") core && setListen((l) => (l ? { ...l, level: ev.level ?? 0 } : l));
        else if (ev.event === "listen_end") {
          /* handled by whoever started that session */
        }
        else {
          // The learning question was read out: now listen for the answer.
          if (ev.event === "speech_end" && ev.uid === "learn:0") latest.current.listenLearn();
          // A line Maven said on its own ("Want to keep any of these boards?"): what follows.
          const after = afterSpeech.current;
          if (ev.event === "speech_end" && after && ev.uid === after.uid) {
            afterSpeech.current = null;
            after.fn();
          }
          player.onNative(ev);
          aside.onNative(ev);
        }
      }),
      // Right after a selection or a circle Maven listens: say which part you want.
      on<{ state: string; text?: string; error?: string; hold?: boolean }>("board:listen", (p) => {
        if (p.state === "start") setListen({ text: "", level: 0, hold: !!p.hold });
        else if (p.state === "mode") setListen((l) => (l ? { ...l, hold: !!p.hold } : l));
        else {
          setListen(null);
          if (p.state === "done" && p.text) pushTranscript({ kind: "q", text: p.text });
          if (p.state === "unavailable" && p.error) flash(`Voice is off: ${p.error}`);
        }
      }),
      on("board:esc", () => void latest.current.close()),
      // The hotkey again while a lesson is on: cut in with a question.
      on<{ held?: boolean; selected?: string | null }>("board:interrupt", (p) => latest.current.interrupt(!!p?.held, p?.selected ?? undefined)),
      // Control + Option during a lesson: pause while you circle and ask…
      on("board:hold-for-ask", () => latest.current.holdForAsk()),
      // …then answer that beside the lesson (nothing asked: carry on).
      on<{ said?: string; circled?: boolean; selected?: string | null }>("board:lasso-ask", (p) => latest.current.lassoAsk(p ?? {})),
      // An extra board was closed (its own ×, or Maven closing it for you).
      on<{ label: string }>("board:sheet-closed", (p) => latest.current.forgetSheet(p.label)),
      // Keep, pressed on an extra board (after Maven asked): save it as a note.
      on<{ label: string; png?: string; title?: string }>("board:sheet-keep", (p) => void latest.current.saveSheet(p.label, p.png, p.title)),
      on<{ req: string; png?: string }>("board:sheet-png", (p) => {
        const f = snaps.current.get(p.req);
        snaps.current.delete(p.req);
        f?.(p.png);
      }),
      on<{ held?: boolean } | null>("board:drill", (p) => latest.current.drill(!!p?.held)),
      // The hotkey was let go: a held voice question is sent (a quick tap keeps listening).
      on<{ held_ms: number }>("board:key_up", (p) => latest.current.keyUp(p?.held_ms ?? 0)),
      on("board:reveal", () => latest.current.reveal()),
      // A question from the chat bubble on an extra board.
      on<{ label: string; where: string; question?: string; sheet?: string }>("board:ask", (p) => latest.current.askFromSheet(p)),
      // A short message (didn't hear anything, voice is off…): the notch shows it.
      on<{ text: string }>("board:notice", (p) => {
        latest.current.tell(p.text);
      }),
      on("board:interview", () => {
        latest.current.reveal();
        player.reset();
        setPhase("interview");
      }),
      on<Settings>("settings:changed", applySettings),
      // Controls from the notch island.
      on<string>("island:cmd", (c) => {
        if (c === "toggle") latest.current.active().togglePause();
        else if (c === "replay") latest.current.active().replay();
        else if (c === "stop") void latest.current.close();
      }),
    ];
    return () => subs.forEach((p) => void p.then((u) => u()));
  }, []);

  // ------------------------------------------------ keyboard

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest("input, textarea");
      if (e.key === "Escape") {
        e.preventDefault();
        // Esc closes a part's chat bubble first, then the board.
        if (partRef.current) latest.current.closePart();
        else void latest.current.close();
      } else if (!typing && e.key === " ") {
        e.preventDefault();
        latest.current.active().togglePause();
      } else if (!typing && e.key === "ArrowLeft") {
        e.preventDefault();
        latest.current.active().replay();
      } else if (/^[1-4]$/.test(e.key) && clarifyRef.current && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // 1-4 picks an option of Maven's question (unless you're typing an answer).
        const opt = clarifyRef.current.options[Number(e.key) - 1];
        if (opt && (!typing || !(typing as HTMLInputElement).value)) {
          e.preventDefault();
          latest.current.answerClarify(opt);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ------------------------------------------------ actions

  async function close(keepMarks = false) {
    void recorder.flush();
    dropAside();
    player.reset();
    endAsked.current = false;
    afterSpeech.current = null;
    setOfferKeep(false);
    setMainKept(false);
    setClarify(null);
    lessonId.current = null;
    chatted.current = false;
    dict.stop();
    stopBarge();
    setGreeting(false);
    // Shrink away first, and stay invisible, so the next opening starts from nothing.
    if (scope.current && !stealthRef.current)
      await animateCard(scope.current, { opacity: 0, scale: 0.85, filter: "blur(4px)" }, { duration: 0.16, ease: "easeIn" }).then(() => {}, () => {});
    stealthRef.current = true;
    setStealth(true);
    setPhase("idle");
    resetSheets();
    resetNumbers(true);
    await api.closeBoard(keepMarks);
  }

  /** Split a step's drawing between boards. Returns what stays on this board. */
  function route(given: BoardItem[], detail = detailNow.current): BoardItem[] {
    // Repaired where the meaning is clear (a "panel" is a frame, a "node" a box…).
    let items = given.map((g) => normalizeItem(g, KNOWN_TYPES)).filter((g): g is BoardItem => !!g);
    const mainIds = new Set((canvas.current?.items() ?? []).map((i) => i.id));
    const pos_known = (key?: string) => !!key && (mainIds.has(key) || here.some((h) => h.id === key));
    const here: BoardItem[] = [];
    const out = new Map<string, BoardItem[]>();
    let wiresChanged = false;
    const send = (label: string, it: BoardItem) => {
      if (it.id) itemSheet.current.set(it.id, label);
      out.set(label, [...(out.get(label) ?? []), it]);
      sheetItems.current.set(label, [...(sheetItems.current.get(label) ?? []), it]);
    };
    // An answer about a clicked part (or a question asked mid-lesson) draws on
    // its own board: open that board with the first drawing, and send everything new there.
    if (detail && !detail.made && items.some((it) => it && it.type !== "clear")) {
      detail.made = true;
      // No topic named yet: the drawing's own caption, never the learner's words.
      const named = detail.title || items.find((it) => it && it.type !== "frame" && typeof it.text === "string" && it.text.trim())?.text || "A closer look";
      items = [{ type: "frame", id: detail.id, text: named, color: "violet" }, ...items];
    }
    const boardFor = (key?: string) => (key ? sheetOf.current.get(key) ?? itemSheet.current.get(key) ?? (key && here.some((h) => h.id === key) ? "board" : undefined) : undefined);
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      if (it.type === "heading") {
        // A new heading for a board: a panel's (by "in"), an answer's own board, or this one.
        const text = (it.text ?? "").trim();
        const label = (it.in && sheetOf.current.get(it.in)) || (detail?.made ? sheetOf.current.get(detail.id) : undefined);
        if (!text) continue;
        if (label) {
          sheetTitles.current.set(label, text);
          void emitTo(label, "sheet:title", { to: label, title: text }).catch(() => {});
        } else if (detail && !detail.made) detail.title = text;
        else setHeading(text);
        continue;
      }
      if (it.type === "clear") {
        // Wipes this board only: other boards are never closed for you.
        here.push(it);
        continue;
      }
      if (it.type === "frame" && it.id) {
        const known = sheetOf.current.get(it.id);
        if (known) {
          sheetTitles.current.set(known, it.text ?? "");
          void emitTo(known, "sheet:title", { to: known, title: it.text ?? "" }).catch(() => {});
          continue;
        }
        // The first free window. Boards are never taken away from you to make
        // room: with every window in use, the panel goes on this board instead.
        const used = new Set(sheetOf.current.values());
        let index = -1;
        for (let k = 0; k < SHEET_COUNT; k++)
          if (!used.has(`sheet-${k}`)) {
            index = k;
            break;
          }
        if (index < 0) {
          here.push(it);
          continue;
        }
        const label = `sheet-${index}`;
        const number = ++boardNo.current;
        sheetNo.current.set(label, number);
        sheetOf.current.set(it.id, label);
        sheetTitles.current.set(label, it.text ?? "");
        opening.current.set(
          label,
          api
            .openSheet(index)
            .then(() => emitTo(label, "sheet:open", { to: label, title: it.text ?? "", color: it.color, number, offerKeep: offerKeepRef.current }))
            .catch(() => {}),
        );
        continue;
      }
      if (it.type === "arrow") {
        const a = boardFor(it.from) ?? "board";
        const b = boardFor(it.to) ?? "board";
        if (a !== b) {
          // Between two boards: a wire across the screen.
          wires.current = [...wires.current.filter((w) => !(w.from === a && w.to === b)), { from: a, to: b, text: it.text ?? it.label, color: it.color }];
          wiresChanged = true;
          continue;
        }
        if (a !== "board") {
          send(a, it);
          continue;
        }
      }
      if (it.type === "arrow" && detail?.made && !pos_known(it.from) && !pos_known(it.to)) {
        // An arrow between two things this answer is about to draw.
        const d = sheetOf.current.get(detail.id);
        if (d) {
          send(d, it);
          continue;
        }
      }
      const home =
        (it.in && sheetOf.current.get(it.in)) ||
        (it.target && itemSheet.current.get(it.target)) ||
        (it.targets?.length && itemSheet.current.get(it.targets[0])) ||
        // New drawings of a click's answer go to its own board (marks on existing items stay with them).
        (detail?.made && !it.in && !it.target && !it.targets?.length && it.type !== "arrow" && sheetOf.current.get(detail.id));
      if (home) {
        const { in: _drop, ...rest } = it;
        send(home, rest);
        continue;
      }
      here.push(it);
    }
    // Each board gets its items once it is open (a new board opens first).
    for (const [label, list] of out) {
      void (opening.current.get(label) ?? Promise.resolve()).then(() => emitTo(label, "sheet:add", { to: label, items: list })).catch(() => {});
    }
    // Wires once both of their boards are on screen.
    if (wiresChanged) void Promise.all(opening.current.values()).then(() => api.setWires(wires.current)).catch(() => {});
    return here;
  }

  function resetSheets() {
    if (sheetOf.current.size || wires.current.length) void api.closeSheets().catch(() => {});
    sheetNo.current.clear();
    sheetOf.current.clear();
    itemSheet.current.clear();
    sheetItems.current.clear();
    sheetTitles.current.clear();
    opening.current.clear();
    wires.current = [];
    detailIds.current = [];
    detailNow.current = null;
    detailNext.current = null;
  }

  /** A question about a clicked part (none: "explain this"): answered on its own new board. */
  function askAbout(label: string, where: string, question?: string) {
    const id = `detail-${++detailN.current}`;
    detailIds.current.push(id);
    const title = partTitle(label);
    const q = question?.trim();
    askAside(
      q
        ? `I clicked "${label}" in ${where} and asked: "${q}" Answer that, about this part in this situation. Draw a fresh picture of just what the answer needs (its inside, its steps, or a concrete example). Don't redraw the whole scene.`
        : `I clicked "${label}" in ${where}. Zoom in on just that: what exactly it is, what it does in this situation, and how it connects to the rest. Draw a fresh, detailed picture of only this part (its inside, its steps, or a concrete example). Don't redraw the whole scene.`,
      { title, shown: q ? `${title}: ${q}` : `Explain ${title}`, detailId: id },
    );
  }

  // ------------------------------------------------ the chat bubble on a clicked part

  /** A part was clicked: open the bubble beside it. Maven waits while you ask. */
  function openPart(it: BoardItem, at?: AskAt) {
    const r = boardEl.current?.getBoundingClientRect();
    const x = r && at ? at.x - r.left : (r?.width ?? 480) / 2;
    const y = r && at ? at.y - r.top : (r?.height ?? 320) / 3;
    dict.stop();
    if (!partResume.current && player.speaking && !player.paused && !player.finishedPlaying) {
      player.hold();
      partResume.current = true;
    }
    setPartQ("");
    setPart({ label: askName(it), where: askWhere(it), item: it.id, part: at?.part, x, y });
  }

  /** Ask the bubble's question (empty: explain the part). */
  function askPart(question?: string) {
    const p = partRef.current;
    if (!p || p.thinking) return;
    const q = (question ?? partQ).trim();
    dict.stop();
    partResume.current = false;
    setPartQ("");
    setPart({ ...p, thinking: true, asked: q || undefined });
    waitForPart(p.item, p.part);
    askAbout(p.label, p.where, q || undefined);
  }

  /** Until the answer starts, the part pulses (on whichever board it's on). */
  function waitForPart(item?: string, partId?: string, sheet?: string) {
    if (partWait.current) clearTimeout(partWait.current.timer);
    canvas.current?.busy(null);
    // No answer at all (no network, no key): stop saying one is coming.
    const timer = window.setTimeout(() => latest.current.partDone(), 60_000);
    partWait.current = { since: lessonId.current, sheet, timer };
    if (!sheet) canvas.current?.busy(item ?? null, partId);
  }

  /** The answer started (or a new lesson did): the pulse stops and a waiting bubble closes. */
  function partDone(all = false) {
    const w = partWait.current;
    partWait.current = null;
    if (w) {
      clearTimeout(w.timer);
      canvas.current?.busy(null);
      if (w.sheet) void emitTo(w.sheet, "sheet:part-done", { to: w.sheet }).catch(() => {});
    }
    if (all) partResume.current = false;
    if (partRef.current && (all || partRef.current.thinking)) setPart(null);
  }

  /** Esc, the x, or a click elsewhere. A question already asked still gets its answer. */
  function closePart() {
    const p = partRef.current;
    if (!p) return;
    setPart(null);
    if (p.thinking) return;
    if (dict.listening) dict.stop();
    setPartQ("");
    // Carry on a moment later, unless that click opened a bubble on another part.
    if (partResume.current)
      window.setTimeout(() => {
        if (partRef.current || !partResume.current) return;
        partResume.current = false;
        player.resume();
      }, 220);
  }

  /** The bubble on an extra board asked: answer here, and tell that board when it starts. */
  function askFromSheet(p: { label: string; where: string; question?: string; sheet?: string }) {
    if (partRef.current && !partRef.current.thinking) setPart(null);
    partResume.current = false;
    waitForPart(undefined, undefined, p.sheet);
    askAbout(p.label, p.where, p.question);
  }

  /** What every board holds, for follow-up questions. */
  function boardSummary() {
    const main = canvas.current?.summary() ?? "";
    const extra = [...sheetItems.current.entries()].map(
      ([label, list]) => `[board "${sheetTitles.current.get(label) ?? label}"] ` + list.map((i) => `${i.id ?? "?"}: ${i.type}${i.text ? ` "${i.text}"` : ""}`).join("; "),
    );
    return [main, ...extra].filter(Boolean).join(" | ");
  }

  // ------------------------------------------------ talking over Maven, check-ins

  const norm = (w: string) => w.toLowerCase().replace(/'s$/, "").replace(/[^a-z0-9]/g, "");
  /** Every word Maven says in this lesson: what the mic hears of its own voice. */
  function scriptWords() {
    const set = new Set<string>();
    for (const st of player.steps)
      for (const w of (st.say ?? "").split(/\s+/)) {
        const n = norm(w);
        if (n) {
          set.add(n);
          set.add(n.replace(/s$/, ""));
        }
      }
    return set;
  }
  const URGENT = new Set(["wait", "stop", "maven"]);
  /** Heard words that are really Maven's own (misheard a little): near-misses count as echo. */
  const near = (a: string, b: string) => {
    if (Math.abs(a.length - b.length) > 2) return false;
    if (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5)) return true;
    const max = Math.max(a.length, b.length) >= 7 ? 2 : 1;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length] <= max;
  };
  const isEcho = (w: string, known: Set<string>) => known.has(w) || known.has(w.replace(/s$/, "")) || (w.length >= 4 && [...known].some((k) => k.length >= 4 && near(w, k)));

  function startBarge() {
    if (bargeRef.current) return;
    const sid = `barge-${Date.now()}`;
    bargeRef.current = { sid, capturing: false, start: 0, timer: 0, last: "" };
    // Listen for as long as Maven talks; the board decides when you've finished.
    api.native("listen", { quiet: 600, pause: 600, max: 600, sid }).catch(() => {
      if (bargeRef.current?.sid === sid) bargeRef.current = null;
    });
  }

  function stopBarge() {
    const b = bargeRef.current;
    if (!b) return;
    bargeRef.current = null;
    window.clearTimeout(b.timer);
    setBargeText(null);
    void api.native("stopListen", { reason: "cancel", sid: b.sid }).catch(() => {});
  }

  /** Listen while Maven speaks; stop listening otherwise. */
  function syncBarge() {
    const want = bargeOn.current && headphones.current && !player.quiet && player.speaking && !player.paused && !player.finishedPlaying && !dict.listening && !listen && !learning;
    if (want) startBarge();
    else if (bargeRef.current && !bargeRef.current.capturing) stopBarge();
  }

  function onBarge(ev: { event: string; text?: string; reason?: string }) {
    const b = bargeRef.current;
    if (!b) return;
    if (ev.event === "listen_partial") {
      const raw = (ev.text ?? "").split(/\s+/).filter(Boolean);
      if (!b.capturing) {
        const known = scriptWords();
        const fresh = raw.map((w, i) => ({ w: norm(w), i })).filter((x) => x.w.length > 1 && !isEcho(x.w, known));
        // Three new words, or one clear "wait"/"stop": it's you, not the echo.
        if (!(fresh.length >= 3 || fresh.some((x) => URGENT.has(x.w)))) return;
        b.capturing = true;
        // Your words start where the new words take over (mostly new from there
        // on), not at a stray word the recogniser misheard in Maven's sentence.
        const isFresh = new Set(fresh.map((x) => x.i));
        const share = (i: number) => {
          let n = 0;
          let f = 0;
          for (let k = i; k < raw.length; k++) {
            if (norm(raw[k]).length <= 1) continue;
            n++;
            if (isFresh.has(k)) f++;
          }
          return n ? f / n : 0;
        };
        b.start = fresh.find((x) => share(x.i) >= 0.6)?.i ?? fresh[fresh.length - 1].i;
        player.hold();
      }
      const q = raw.slice(b.start).join(" ");
      b.last = q;
      setBargeText(q);
      // You've finished when the words stop coming for a moment.
      window.clearTimeout(b.timer);
      b.timer = window.setTimeout(() => void api.native("stopListen", { reason: "done", sid: b.sid }).catch(() => {}), 1400);
    } else if (ev.event === "listen_end") {
      bargeRef.current = null;
      window.clearTimeout(b.timer);
      setBargeText(null);
      if (ev.reason === "replaced" || ev.reason === "cancel") return;
      if (b.capturing) {
        const q = ((ev.text ?? "").trim() ? (ev.text ?? "").split(/\s+/).filter(Boolean).slice(b.start).join(" ") : b.last).trim();
        setQuestion("");
        if (q && !/^(um+|uh+|hmm+|ok(ay)?|sorry)\W*$/i.test(q)) askText(q);
        else player.resume();
      } else window.setTimeout(() => latest.current.syncBarge(), 300);
    }
  }

  /** "Make sense so far?": wait a few seconds for a reply. */
  function onCheckin() {
    stopBarge();
    if (!voiceOn.current) {
      window.setTimeout(() => player.resume(), 2500);
      return;
    }
    dict.start({
      wait: 5,
      set: (t) => setQuestion(t),
      done: (t) => {
        setQuestion("");
        if (/^\W*(yes|yeah|yep|yup|sure|ok(ay)?|got it|makes sense|go on|go ahead|continue|carry on|right|uh-huh|mm-hmm|cool|fine|next|great)\b/i.test(t.trim())) player.resume();
        else askText(t);
      },
      quiet: () => player.resume(),
    });
  }

  /** The main board's ✕: with other boards open, hide just this one (the
   *  lesson and the other boards carry on); ⌘-click, or no other boards, closes all. */
  function closeClick(e: React.MouseEvent) {
    if (e.metaKey || !sheetOf.current.size) {
      void close();
      return;
    }
    stealthRef.current = true;
    setStealth(true);
    void api.hideMainBoard().catch(() => {});
  }

  /** Show the board: it grows out of the pointer, then takes the mouse. */
  function reveal() {
    if (!stealthRef.current) return;
    stealthRef.current = false;
    setStealth(false);
    if (mainNoRef.current == null) setMainNo(++boardNo.current);
    const el = scope.current;
    if (el) {
      const [fx, fy] = fromRef.current;
      el.style.transformOrigin = `${Math.max(0, Math.min(innerWidth, fx))}px ${Math.max(0, Math.min(innerHeight, fy))}px`;
      // While the card is scaled, every measurement the canvas takes (text
      // widths, node boxes, glyph positions) would come out tiny. Drawing that
      // arrives meanwhile waits in `pendingDraw` until the card is full size.
      growing.current = true;
      void animateCard(
        el,
        { opacity: [0, 1], scale: [0.04, 1], filter: ["blur(8px)", "blur(0px)"] },
        { scale: { type: "spring", stiffness: 300, damping: 22, mass: 0.8 }, opacity: { duration: 0.18 }, filter: { duration: 0.32 } },
      ).then(flushDraw, flushDraw);
      // Never let drawing wait on an animation that didn't run.
      setTimeout(flushDraw, 1200);
    }
    void api.revealBoard().catch(() => {});
  }

  function flushDraw() {
    if (!growing.current) return;
    growing.current = false;
    // Land any unfinished grow-in at full size before measuring anything.
    (scope.current as HTMLElement | null)?.getAnimations().forEach((a: Animation) => {
      try {
        a.finish();
      } catch {
        a.cancel();
      }
    });
    const items = pendingDraw.current;
    pendingDraw.current = [];
    if (items.length) canvas.current?.add(items);
  }

  const current = crumbs[crumbs.length - 1];
  const currentSelection = current?.selection || selection;

  function ask(e?: React.FormEvent) {
    e?.preventDefault();
    askText(question);
  }

  /** Ask Maven (shown: how the question reads in the transcript, if not as sent). */
  function askText(text: string, shown?: string) {
    const q = text.trim();
    if (!q) return;
    // Anything said or typed while Maven waits on its question is the answer.
    if (clarifyRef.current) {
      answerClarify(q);
      return;
    }
    // Every question is answered beside the lesson, on a board of its own.
    askAside(q, { shown });
  }

  /** The player whose voice is on now: an answer to a question asked mid-lesson, or the lesson. */
  function active() {
    return asideId.current || (aside.steps.length && !aside.finishedPlaying) ? aside : player;
  }

  /**
   * A question in the middle of the lesson (or after it): the lesson stops
   * where it is, the question is answered with everything taught so far as
   * context, on a new board, and then the lesson carries on from that point.
   */
  function askAside(text: string, o: { title?: string; shown?: string; selected?: string; detailId?: string; circled?: boolean } = {}) {
    const q = text.trim();
    if (!q) return;
    dict.stop();
    stopBarge();
    endAsked.current = false;
    afterSpeech.current = null;
    setQuestion("");
    // So far it was only small talk: nothing has been read or taught that this
    // could be about. It is a first question (something circled has been read).
    if (chatted.current && !o.circled) {
      player.stop();
      setLoading(true);
      void api.askAnew(q).catch((e) => {
        setLoading(false);
        tell(String(e));
      });
      return;
    }
    // A lesson is playing, or still on its way (no steps yet): it waits for this answer.
    const lessonOn = !!lessonId.current && !player.finishedPlaying;
    if (lessonOn && !player.suspended) {
      player.suspend();
      interrupted.current = true;
    }
    // A question while an earlier one is being answered replaces that answer.
    aside.reset();
    asideId.current = null;
    asidePending.current = true;
    asideDetail.current = { id: o.detailId ?? `aside-${++asideN.current}`, title: o.title ?? "", made: false, topic: !o.title };
    asideInfo.current = { q };
    pushTranscript({ kind: "q", text: o.shown ?? q });
    // On the lesson's page the answer gets a part of its own, under the question as they asked it.
    if (!recorder.page) recorder.begin(`ask-${Date.now()}`, { selection: currentSelection || undefined, mode: "ask" });
    recorder.ask("aside", asideDetail.current.id, (o.shown ?? q).replace(/\[[^\]]*\]\s*/g, "").trim(), o.title);
    const taught = player.spokenSoFar();
    const last = [...taught].reverse().find((st) => st.say?.trim())?.say?.trim() ?? "";
    const sel = o.selected?.trim() ? ` They have now selected on their screen: "${short(o.selected.trim(), 700)}".` : "";
    const cut = lessonOn ? `[CUT IN mid-lesson. The last thing you said: "${short(last, 320)}".${sel}] ` : sel ? `[${sel.trim()}] ` : "";
    setLoading(true);
    void api
      .startLesson({
        mode: "question",
        aside: true,
        question: cut + q,
        board: boardSummary(),
        // What was actually taught before they cut in (not what was still to come).
        prior: { selection: currentSelection, script: (lessonOn ? taught.map((st) => JSON.stringify(st)) : script.current).join("\n") },
      })
      .then((id) => {
        if (asidePending.current) asideId.current = id;
      })
      .catch(() => {
        asidePending.current = false;
        setLoading(false);
        resumeLesson();
      });
  }

  /** The answer beside the lesson has been said. */
  function asideFinished() {
    recorder.save();
    asideId.current = null;
    asidePending.current = false;
    setCaption("");
    const info = asideInfo.current;
    // Maven asked what they meant: the next thing said answers it.
    if (info?.clarify) {
      const ask = info.clarify;
      info.clarify = undefined;
      if (voiceOn.current) {
        dict.start({
          wait: 10,
          set: (t) => setQuestion(t),
          done: (t) => latest.current.askAside(`${info.q} [Maven asked first: "${ask}" They answered: "${t}". Teach exactly that now; don't ask again.]`, { title: asideDetail.current?.topic ? undefined : asideDetail.current?.title, shown: t }),
          quiet: () => latest.current.resumeLesson(),
        });
        return;
      }
    }
    if (interrupted.current && player.suspended) {
      if (info?.about === "new") {
        // A new topic: ask before going back to the old lesson.
        speakThen("Shall I carry on with the lesson?", () => {
          if (!voiceOn.current) return latest.current.resumeLesson();
          dict.start({
            wait: 7,
            set: (t) => setQuestion(t),
            done: (t) => {
              if (YES.test(t)) latest.current.resumeLesson();
              else if (NO.test(t)) {
                interrupted.current = false;
                player.finishNow();
                latest.current.endOfLesson();
              } else latest.current.askAside(t);
            },
            quiet: () => latest.current.resumeLesson(),
          });
        });
      } else window.setTimeout(() => latest.current.resumeLesson(), 450);
      return;
    }
    endOfLesson();
  }

  /** Back to the lesson, from where it was cut off. */
  function resumeLesson() {
    interrupted.current = false;
    if (player.suspended) player.unsuspend();
    else if (player.finishedPlaying || !player.steps.length) endOfLesson();
  }

  /** Stop any answer beside the lesson (a new lesson, or the board closing). */
  function dropAside() {
    if (asideId.current || aside.steps.length) aside.reset();
    asideId.current = null;
    asidePending.current = false;
    asideDetail.current = null;
    asideInfo.current = null;
    interrupted.current = false;
  }

  /**
   * The hotkey again while a lesson is on: Maven stops talking and listens.
   * Held: until you let go. Said nothing: it carries on (or, with something
   * newly selected on your screen, explains that).
   */
  function interrupt(held: boolean, selected?: string) {
    stopBarge();
    dict.stop();
    const atEnd = endAsked.current;
    afterSpeech.current = null;
    const asideOn = !!asideId.current || (aside.steps.length > 0 && !aside.finishedPlaying);
    if (asideOn) aside.hold();
    else if (lessonId.current && !player.finishedPlaying && !player.suspended) {
      player.suspend();
      interrupted.current = true;
    }
    if (!voiceOn.current) {
      flash("Voice input is off (Settings): turn it on to ask by voice.");
      if (asideOn) aside.resume();
      else resumeLesson();
      return;
    }
    dict.start({
      hold: held,
      wait: 6,
      set: (t) => setQuestion(t),
      done: (t) => {
        // Maven had just asked about keeping boards: that may be the answer.
        if (atEnd && latest.current.handleEnd(t)) return;
        latest.current.askAside(t, { selected });
      },
      quiet: () => {
        setQuestion("");
        if (selected) latest.current.askAside("Explain what I've just selected, in the context of what we're doing.", { selected, shown: "Explain this" });
        else if (asideOn) aside.resume();
        else if (atEnd) latest.current.listenEnd();
        else latest.current.resumeLesson();
      },
    });
  }

  /** Control + Option during a lesson: stop talking (nothing is cleared) while they circle and ask. */
  const lassoHeld = useRef<{ aside: boolean; atEnd: boolean } | null>(null);
  function holdForAsk() {
    stopBarge();
    dict.stop();
    const atEnd = endAsked.current;
    afterSpeech.current = null;
    const asideOn = !!asideId.current || (aside.steps.length > 0 && !aside.finishedPlaying);
    if (asideOn) aside.hold();
    else if (lessonId.current && !player.finishedPlaying && !player.suspended) {
      player.suspend();
      interrupted.current = true;
    }
    lassoHeld.current = { aside: asideOn, atEnd };
  }

  /** What they circled and said (either may be missing): answered beside the lesson. */
  function lassoAsk(p: { said?: string; circled?: boolean; selected?: string | null }) {
    const held = lassoHeld.current ?? { aside: false, atEnd: false };
    lassoHeld.current = null;
    setListen(null);
    const said = p.said?.trim() ?? "";
    const selected = p.circled ? p.selected?.trim() || "(the part of the screen they circled; see the image)" : undefined;
    if (said && held.atEnd && !selected && handleEnd(said)) return;
    if (said || selected) {
      askAside(said || "Explain what I've just circled, in the context of what we're doing.", { selected, circled: !!selected, shown: said || "Explain this" });
      return;
    }
    // Nothing asked: carry on.
    if (held.aside) aside.resume();
    else if (held.atEnd) listenEnd();
    else resumeLesson();
  }

  /** Say one line (not part of a lesson), then do `then` once it has been said. */
  function speakThen(text: string, then: () => void) {
    const uid = `say:${Date.now()}`;
    if (player.quiet) {
      setCaption(text);
      window.setTimeout(() => {
        setCaption((c) => (c === text ? "" : c));
        then();
      }, 1800);
      return;
    }
    afterSpeech.current = { uid, fn: then };
    void api.native("speak", { uid, text, rate: player.speed, voice: player.voice || undefined }).catch(() => {
      afterSpeech.current = null;
      then();
    });
  }

  /** How many boards are on screen, by number. */
  function boardsOnScreen() {
    const list: { no: number; label: string }[] = [];
    if (!stealthRef.current && mainNoRef.current != null) list.push({ no: mainNoRef.current, label: "board" });
    for (const label of new Set(sheetOf.current.values())) {
      const no = sheetNo.current.get(label);
      if (no != null) list.push({ no, label });
    }
    return list.sort((a, b) => a.no - b.no);
  }

  /** The lesson is over: ask whether to keep any boards, then listen for that or a follow-up. */
  function endOfLesson() {
    stopBarge();
    // The lesson is on its page now; the board's picture becomes the page's thumbnail.
    if (recorder.hasContent()) {
      const shot = !stealthRef.current && canvas.current?.items().length ? canvas.current.snapshot().catch(() => undefined) : Promise.resolve(undefined);
      void shot.then((png) => {
        if (png) thumb.current = png;
        recorder.save();
      });
    }
    const boards = boardsOnScreen();
    if (!boards.length) {
      // Nothing on screen: listen for a follow-up; silence puts Maven away.
      latest.current.listenAsk(true);
      return;
    }
    endAsked.current = true;
    const n = boards.length;
    speakThen(n > 1 ? `Want to keep any of these ${n} boards? Say which numbers, or close them all.` : "Want to keep this board?", () => latest.current.listenEnd());
  }

  function listenEnd() {
    if (!endAsked.current) return;
    if (!voiceOn.current) {
      setOffer(true);
      return;
    }
    dict.start({
      wait: 9,
      set: (t) => setQuestion(t),
      done: (t) => {
        if (!latest.current.handleEnd(t)) latest.current.askAside(t);
      },
      // Nothing said: everything stays as it is.
      quiet: () => {
        endAsked.current = false;
      },
    });
  }

  /** What was said after "Want to keep any boards?". False: it wasn't about the boards. */
  function handleEnd(said: string): boolean {
    const cmd = parseBoardsCommand(said);
    if (!cmd) return false;
    endAsked.current = false;
    void applyBoards(cmd);
    return true;
  }

  const offerKeepRef = useRef(false);
  function setOffer(on: boolean) {
    offerKeepRef.current = on;
    setOfferKeep(on);
    for (const label of new Set(sheetOf.current.values())) void emitTo(label, "sheet:offer-keep", { to: label, on }).catch(() => {});
  }

  async function applyBoards(cmd: BoardsCommand) {
    const boards = boardsOnScreen();
    const known = new Set(boards.map((b) => b.no));
    if (cmd.kind === "closeAll") return void close();
    if (cmd.kind === "leave") return;
    if (cmd.kind === "offer") {
      setOffer(true);
      endAsked.current = true;
      speakThen("Tap Keep on the ones you want, or tell me their numbers.", () => latest.current.listenEnd());
      return;
    }
    if (cmd.kind === "keepAll") {
      await keepThenAsk(boards);
      return;
    }
    const named = cmd.nums.filter((n) => known.has(n));
    if (!named.length) {
      flash(`There's no board ${cmd.nums.join(", ")} (open: ${[...known].join(", ")})`);
      endAsked.current = true;
      latest.current.listenEnd();
      return;
    }
    if (cmd.kind === "keep") {
      await keepThenAsk(boards.filter((b) => named.includes(b.no)));
      return;
    }
    // "Close 2 and 4": just those.
    const closing = boards.filter((b) => named.includes(b.no));
    if (closing.length === boards.length) return void close();
    for (const b of closing) closeBoardLabel(b.label);
  }

  /** Words for a list of board numbers: "board 2", "boards 1, 3 and 5". */
  const boardWords = (nos: number[]) =>
    nos.length === 1 ? `board ${nos[0]}` : `boards ${nos.slice(0, -1).join(", ")} and ${nos[nos.length - 1]}`;

  /**
   * Save these boards to Downloads, say where they went, then ask whether to
   * close the boards (yes closes them all; anything else leaves them up).
   */
  async function keepThenAsk(list: { no: number; label: string }[]) {
    setOffer(false);
    flash("Saving…");
    const saved: number[] = [];
    for (const b of list) if (await saveBoard(b.label, b.no)) saved.push(b.no);
    if (!saved.length) {
      speakThen("Sorry, I couldn't save that.", () => {});
      return;
    }
    flash(`Saved ${boardWords(saved)} to Downloads`);
    endAsked.current = false;
    speakThen(`Done. I saved ${boardWords(saved)} to your Downloads folder. Shall I close the boards now?`, () => latest.current.askToClose());
  }

  /** After saving: "Shall I close the boards now?" Yes closes them; no or silence leaves them. */
  function askToClose() {
    if (!voiceOn.current) return;
    dict.start({
      wait: 8,
      set: (t) => setQuestion(t),
      done: (t) => {
        const cmd = parseBoardsCommand(t);
        if (YES.test(t) || cmd?.kind === "closeAll") void latest.current.close();
        else if (cmd && cmd.kind !== "offer") void latest.current.applyBoards(cmd);
        else if (!NO.test(t)) latest.current.askAside(t);
      },
    });
  }

  /** Close one board (the main board only hides while others stay). */
  function closeBoardLabel(label: string) {
    if (label === "board") {
      stealthRef.current = true;
      setStealth(true);
      void api.hideMainBoard().catch(() => {});
    } else void api.closeSheetLabel(label).catch(() => {});
  }

  /** Save a board: its picture to Downloads (named by its number), and a note. */
  async function saveBoard(label: string, no?: number): Promise<boolean> {
    const which = `board ${no ?? (label === "board" ? mainNoRef.current : sheetNo.current.get(label)) ?? ""}`.trim();
    if (label === "board") {
      try {
        const png = await canvas.current?.snapshot().catch(() => undefined);
        await api.keep({
          term: current?.term || status.title || selection || "lesson",
          transcript: transcriptRef.current.filter((t) => t.kind !== "q").map((t) => t.text),
          script: script.current.join("\n"),
          png,
          as_example: false,
          downloads: which,
        });
        setMainKept(true);
        return true;
      } catch (e) {
        flash(`Keep failed: ${e}`);
        return false;
      }
    }
    const req = `${label}:${Date.now()}`;
    const png = await new Promise<string | undefined>((res) => {
      snaps.current.set(req, res);
      void emitTo(label, "sheet:snap", { to: label, req }).catch(() => res(undefined));
      window.setTimeout(() => {
        if (snaps.current.delete(req)) res(undefined);
      }, 4000);
    });
    return saveSheet(label, png, undefined, which);
  }

  /** Save an extra board. Pressed on the board itself (no `which`): say where it went. */
  async function saveSheet(label: string, png?: string, title?: string, which?: string): Promise<boolean> {
    const spoken = !which;
    const name = which ?? `board ${sheetNo.current.get(label) ?? ""}`.trim();
    try {
      await api.keep({
        term: title || sheetTitles.current.get(label) || current?.term || selection || "board",
        transcript: transcriptRef.current.filter((t) => t.kind !== "q").map((t) => t.text),
        script: script.current.join("\n"),
        png,
        as_example: false,
        downloads: name,
      });
      void emitTo(label, "sheet:kept", { to: label }).catch(() => {});
      if (spoken) {
        flash(`Saved ${name} to Downloads`);
        speakThen(`Saved ${name} to your Downloads folder.`, () => {});
      }
      return true;
    } catch (e) {
      flash(`Keep failed: ${e}`);
      return false;
    }
  }

  /** An extra board was closed: its window is free again. */
  function forgetSheet(label: string) {
    for (const [k, v] of [...sheetOf.current]) if (v === label) sheetOf.current.delete(k);
    for (const [k, v] of [...itemSheet.current]) if (v === label) itemSheet.current.delete(k);
    sheetItems.current.delete(label);
    sheetTitles.current.delete(label);
    opening.current.delete(label);
    sheetNo.current.delete(label);
    if (wires.current.some((w) => w.from === label || w.to === label)) {
      wires.current = wires.current.filter((w) => w.from !== label && w.to !== label);
      void api.setWires(wires.current).catch(() => {});
    }
    rerender();
  }

  /** Numbers start again with a new lesson (the main board keeps its number while it's up). */
  function resetNumbers(all = false) {
    sheetNo.current.clear();
    if (all || stealthRef.current) setMainNo(null);
    boardNo.current = mainNoRef.current ?? 0;
    setOffer(false);
    setMainKept(false);
  }

  /** The answer to Maven's clarifying question: the same lesson again, now aimed at what was meant. */
  function answerClarify(answer: string) {
    const c = clarifyRef.current;
    const a = answer.trim();
    if (!c || !a) return;
    setClarify(null);
    dict.stop();
    player.stop();
    setQuestion("");
    pushTranscript({ kind: "q", text: a });
    const said = (c.retry.mode === "question" ? c.retry.question : c.retry.focus)?.trim();
    const meant = `${said ? `${said} ` : ""}[Maven asked first: "${c.ask}" They answered: "${a}". Teach exactly that now; don't ask again.]`;
    if (c.retry.mode === "question") {
      void api.startLesson({ mode: "question", question: meant, board: boardSummary(), prior: { selection: currentSelection, script: script.current.join("\n") }, clarified: true });
    } else {
      void api.startLesson({
        mode: c.retry.mode || "quick",
        selection: c.retry.selection || currentSelection,
        focus: meant,
        ...(c.retry.where_text ? { where_text: c.retry.where_text } : {}),
        clarified: true,
      });
    }
  }

  /** Ask by voice from the board: Maven pauses while you talk; silence carries on. */
  function askByVoice(hold: boolean) {
    stopBarge();
    dict.stop();
    const wasSpeaking = player.speaking && !player.paused && !player.finishedPlaying;
    if (wasSpeaking) player.hold();
    void api.focusBoard().then(() => setTimeout(() => input.current?.focus(), 40));
    dict.start({
      hold,
      set: (t) => setQuestion(t),
      done: (t) => latest.current.askText(t),
      quiet: () => {
        setQuestion("");
        if (wasSpeaking) player.resume();
      },
    });
  }

  /** The speed key: each click goes one step faster (Shift-click: slower), round the list. */
  function cycleSpeed(dir: 1 | -1) {
    const i = Math.max(0, SPEEDS.indexOf(player.speed));
    player.speed = SPEEDS[(i + dir + SPEEDS.length) % SPEEDS.length];
    rerender();
    if (settings) void api.saveSettings({ ...settings, speed: player.speed });
  }

  function again(mode: "deeper" | "expert" | "visualize", focus?: string) {
    player.stop();
    dict.stop();
    void api.startLesson({ mode, selection: currentSelection, ...(focus ? { focus } : {}) });
  }

  function snapshot(): Crumb {
    return {
      term: current?.term ?? selection,
      selection: currentSelection,
      items: canvas.current?.items() ?? [],
      transcript: transcriptRef.current,
      script: [...script.current],
    };
  }

  function drill(held = false) {
    const sel = window.getSelection()?.toString().trim() ?? "";
    if (!sel) {
      // Nothing selected on the board: the hotkey asks a follow-up out loud
      // (hold it and talk, let go to send; or tap it and talk).
      if (voiceOn.current && (phase === "lesson" || phase === "context")) {
        interrupt(held);
        return;
      }
      flash("Select a word on the board or in the transcript, then press the hotkey.");
      return;
    }
    window.getSelection()?.removeAllRanges();
    player.stop();
    const where = transcriptRef.current
      .filter((t) => t.kind === "say")
      .map((t) => t.text)
      .join(" ")
      .split(/\s+/)
      .slice(-140)
      .join(" ");
    setCrumbs((c) => [...c.slice(0, -1), snapshot(), { term: sel, selection: sel, items: [], transcript: [], script: [] }]);
    void api.startLesson({ mode: "quick", selection: sel, where_text: `(from Maven's own lesson about "${current?.term}") ${where}` });
  }

  function goTo(k: number) {
    if (k >= crumbs.length - 1) return;
    player.stop();
    void api.cancelLesson();
    lessonId.current = null;
    const c = crumbs[k];
    canvas.current?.set(c.items);
    setTranscriptAll(c.transcript);
    script.current = [...c.script];
    setCrumbs(crumbs.slice(0, k + 1));
    setEnded(true);
    setLoading(false);
    setError(null);
  }

  /** A message they must not miss: in the notch, and on the board when it is up. */
  function tell(msg: string) {
    setNotice(msg);
    if (!stealthRef.current) flash(msg);
    setTimeout(() => setNotice((n) => (n === msg ? null : n)), Math.max(3200, msg.length * 60));
  }

  function flash(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 3200);
  }

  async function keep(asExample: boolean) {
    setKeepMenu(false);
    flash("Saving…");
    try {
      const png = await canvas.current?.snapshot().catch(() => undefined);
      const path = await api.keep({
        term: current?.term || selection,
        transcript: transcriptRef.current.filter((t) => t.kind !== "q").map((t) => t.text),
        script: script.current.join("\n"),
        png,
        as_example: asExample,
      });
      flash(`Kept: ${path.split("/").slice(-1)[0]}${asExample ? ", added to examples" : ""}`);
    } catch (e) {
      flash(`Keep failed: ${e}`);
    }
  }

  async function answerLearning(e: React.FormEvent) {
    e.preventDefault();
    if (learning) await submitLearning(learning.q, learning.a);
  }

  async function submitLearning(q: string, a: string) {
    if (!a.trim()) return;
    dict.stop();
    setLearning({ q, a, busy: true });
    try {
      const p = await api.proposeLine(q, a);
      setLearning({ q, a, proposal: p, busy: false });
    } catch {
      setLearning(null);
    }
  }

  // Tell the notch island what the lesson is doing (only when it changes).
  const lastState = useRef("");
  const heldRef = useRef(false);
  const liveRef = useRef(false);
  useEffect(() => {
    const live = phase === "lesson" || phase === "capturing" || phase === "context";
    const heard = listen
      ? { text: listen.text.trim() ? "…" : "", level: Math.round(listen.level * 20) / 20, hold: !!listen.hold }
      : dict.listening
        ? { text: dict.got ? "…" : "", level: Math.round(dict.level * 20) / 20, hold: dict.holding() }
        : bargeText !== null
          ? { text: bargeText.trim() ? "…" : "", level: 0.5 }
          : null;
    const now = active();
    const st = {
      phase: live ? "lesson" : "idle",
      speaking: now.speaking,
      paused: now.paused,
      ended,
      title: status.title || current?.term || selection,
      step: Math.max(0, now.current),
      steps: now.steps.length,
      // For the notch's live activity while the board is hidden:
      board: !stealth,
      greeting,
      listening: notice ? null : heard,
      // Maven is working on a reply: waiting for the model's first words, or
      // for more of an answer it has already started. The notch shows the
      // working globe for it (any question, first or follow-up).
      thinking: live && !heard && !notice && !clarify && (loading || now.waiting),
      caption: stealth ? caption : "",
      notice,
    };
    syncBarge();
    const json = JSON.stringify(st);
    if (json !== lastState.current) {
      lastState.current = json;
      void emit("board:state", st).catch(() => {});
    }
    // The hotkey cuts in (instead of starting over) while a lesson is on.
    const lessonOn = phase === "lesson" && (!stealth || player.steps.length > 0 || aside.steps.length > 0 || sheetOf.current.size > 0 || !!asideId.current);
    if (lessonOn !== liveRef.current) {
      liveRef.current = lessonOn;
      void api.lessonLive(lessonOn).catch(() => {});
    }
    // Paused (Space, a check-in, talking over Maven): every board's drawing waits too.
    const hold = now.paused && !now.finishedPlaying;
    if (hold !== heldRef.current) {
      heldRef.current = hold;
      canvas.current?.hold(hold);
      for (const label of new Set(sheetOf.current.values())) void emitTo(label, "sheet:hold", { to: label, on: hold }).catch(() => {});
    }
  });

  // Event listeners are registered once; route them to the latest closures.
  const listenAsk = (closeIfQuiet = false) => {
    if (!voiceOn.current) {
      if (closeIfQuiet) void latest.current.close(true);
      return;
    }
    dict.start({
      set: (t) => setQuestion(t),
      done: (t) => latest.current.askText(t),
      quiet: closeIfQuiet ? () => void latest.current.close(true) : undefined,
    });
  };
  /** After the question is spoken: the box takes focus and Maven listens for the answer. */
  const listenClarify = () => {
    void api.focusBoard().then(() => setTimeout(() => input.current?.focus(), 60));
    if (!voiceOn.current) return;
    dict.start({ wait: 10, set: (t) => setQuestion(t), done: (t) => latest.current.answerClarify(t) });
  };
  const listenLearn = () => {
    if (!voiceOn.current) return;
    dict.start({
      set: (t) => setLearning((l) => (l && !l.proposal ? { ...l, a: t } : l)),
      done: (t) => setLearning((l) => {
        if (l && !l.proposal) void latest.current.submitLearning(l.q, t);
        return l;
      }),
    });
  };
  const clarifying = () => !!clarifyRef.current;
  const keyUp = (held: number) => dict.release(held);
  const handlers = { askToClose, applyBoards, holdForAsk, lassoAsk, active, askAside, asideFinished, resumeLesson, dropAside, interrupt, endOfLesson, listenEnd, handleEnd, forgetSheet, saveSheet, resetNumbers, flash, tell, close, drill, keyUp, askText, submitLearning, openPart, askPart, closePart, partDone, askFromSheet, listenAsk, listenLearn, listenClarify, answerClarify, clarifying, stopDictation: dict.stop, reveal, route, resetSheets, askAbout, hasSheets: () => sheetOf.current.size > 0, onBarge, syncBarge, stopBarge, onCheckin };
  const latest = useRef(handlers);
  latest.current = handlers;

  // ------------------------------------------------ render

  if (phase === "interview") {
    return (
      <div className="card" ref={scope}>
        <TopBar onClose={() => void close()} />
        <Interview settings={settings} onDone={() => void close()} />
      </div>
    );
  }

  const hk = hotkeyLabel(settings?.hotkey ?? "Alt+Space");
  const spendTxt = status.spend != null && status.cap ? `$${status.spend.toFixed(2)} / $${status.cap.toFixed(0)}` : null;
  const waiting = !listen && (phase === "capturing" || phase === "context" || (phase === "lesson" && loading && !transcript.length));

  return (
    <div className="card" ref={scope}>
      {/* Nothing but the board: a × appears when you hover over its top edge. */}
      <TopBar onClose={closeClick} />

      <AnimatePresence>
        {status.note && (
          <motion.div className="banner" {...pop}>
            {status.note}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence initial={false}>{heading && !stealth && <BoardHeading key="heading" text={heading.text} domain={heading.domain} n={heading.n} />}</AnimatePresence>

      <div className="board" ref={boardEl}>
        <Canvas ref={canvas} onGrow={(w, h) => void api.growBoard(w, h).catch(() => {})} onAsk={(it, at) => latest.current.openPart(it, at)} />
        {mainNo != null && <div className="board-no">{mainNo}</div>}
        {/* The lesson is saved as a revision page: one click opens it in the notes library. */}
        <AnimatePresence>
          {savedAt && !stealth && (
            <motion.button
              key="saved"
              className="saved-pill"
              title="Saved as a revision page. Open it in your notes"
              onClick={() => void api.notesOpen(savedAt).catch(() => {})}
              initial={{ opacity: 0, y: 10, scale: 0.8 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, scale: 0.9 }}
              transition={SPRING}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.95 }}
            >
              <BookOpen size={13} />
              <span>Saved to Notes</span>
            </motion.button>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {sources.length > 0 && !stealth && (
            <motion.div key="sources" className={`sources${sourcesOpen ? " open" : ""}${savedAt ? " beside-saved" : ""}`} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} transition={SPRING}>
              <button className="sources-pill" onClick={() => setSourcesOpen((o) => !o)} title="Web pages this answer used">
                <Globe size={13} /> {sources.length === 1 ? "1 source" : `${sources.length} sources`}
              </button>
              {sourcesOpen && (
                <div className="sources-list">
                  {sources.map((s, k) => (
                    <button key={s.url} className="source" onClick={() => void api.openUrl(s.url)} title={s.url}>
                      <span className="source-no">{k + 1}</span>
                      <span className="source-title">{s.title || host(s.url)}</span>
                      <span className="source-host">{host(s.url)}</span>
                    </button>
                  ))}
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {offerKeep && !stealth && (
            <motion.button
              key="keep"
              className={`keep-pill${mainKept ? " kept" : ""}`}
              initial={{ opacity: 0, scale: 0.6 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.8 }}
              transition={SPRING}
              disabled={mainKept}
              onClick={() =>
                void saveBoard("board").then((ok) => {
                  if (!ok) return;
                  const name = `board ${mainNoRef.current ?? 1}`;
                  flash(`Saved ${name} to Downloads`);
                  speakThen(`Saved ${name} to your Downloads folder.`, () => {});
                })
              }
            >
              {mainKept ? <Check size={13} /> : null}
              {mainKept ? "Kept" : "Keep"}
            </motion.button>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {part && (
            <PartChat
              key={`${part.x}:${part.y}:${part.label}`}
              at={part}
              value={partQ}
              onChange={setPartQ}
              onAsk={(q) => latest.current.askPart(q)}
              onClose={() => latest.current.closePart()}
              listening={dict.listening}
              onMic={() => {
                if (dict.listening) dict.stop();
                else dict.start({ set: (t) => setPartQ(t), done: (t) => latest.current.askPart(t) });
              }}
            />
          )}
        </AnimatePresence>
        {/* Listening shows as the globe under the notch, never on the board. */}
        <AnimatePresence>
          {clarify && !listen && (
            <motion.div key="clarify" className="clarify-wrap" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
              <motion.div className="clarify" initial={{ y: 14, scale: 0.97 }} animate={{ y: 0, scale: 1 }} exit={{ y: 8, scale: 0.98 }} transition={SPRING}>
                <div className="clarify-kicker">
                  <MessageCircleQuestionMark size={14} /> Quick check before I explain
                </div>
                <div className="clarify-q">{clarify.ask}</div>
                {clarify.options.length > 0 && (
                  <div className="clarify-opts">
                    {clarify.options.map((o, k) => (
                      <motion.button
                        key={o}
                        className="clarify-opt"
                        onClick={() => answerClarify(o)}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ ...SPRING, delay: 0.08 + k * 0.05 }}
                        whileHover={{ y: -1.5 }}
                        whileTap={{ scale: 0.97 }}
                      >
                        <kbd>{k + 1}</kbd>
                        <span>{o}</span>
                      </motion.button>
                    ))}
                  </div>
                )}
                <div className="clarify-foot">
                  <span className={`clarify-hint ${dict.listening ? "live" : ""}`}>
                    {dict.listening ? (dict.got ? "Got it. Pause when you're done" : "Listening… just say it") : "Or say it, or type it below"}
                  </span>
                  <button className="clarify-skip" onClick={() => answerClarify("Use your best guess from what's on my screen.")}>
                    Your best guess
                  </button>
                </div>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence mode="wait">
          {waiting && (
            <motion.div key="wait" className="center-msg" {...pop}>
              {selection ? <div className="quote">“{short(selection, 140)}”</div> : null}
              <div className="thinking">
                {[0, 1, 2].map((k) => (
                  <motion.span key={k} animate={{ y: [0, -7, 0], opacity: [0.4, 1, 0.4] }} transition={{ repeat: Infinity, duration: 0.9, delay: k * 0.14 }} />
                ))}
              </div>
              <div className="hint">{phase === "capturing" ? `Reading your selection${appName ? ` in ${appName}` : ""}` : phase === "context" ? "Reading the page around it" : "Thinking"}</div>
            </motion.div>
          )}
          {phase === "empty" && (
            <motion.div key="empty" className="center-msg" {...pop}>
              <div className="big">Select some text first</div>
              <div className="hint">
                Highlight a word or passage{appName ? ` in ${appName}` : ""}, then press <kbd>{hk}</kbd>.
              </div>
              {needsAx && (
                <div className="warn">
                  Maven needs the <b>Accessibility</b> permission to read selections.
                  <button className="link" onClick={() => void api.openSettings("setup")}>
                    Open setup
                  </button>
                </div>
              )}
            </motion.div>
          )}
          {phase === "idle" && (
            <motion.div key="idle" className="center-msg" {...pop}>
              <div className="big">Ready when you are</div>
              <div className="hint">
                Press <kbd>Control</kbd> + <kbd>Option</kbd> and circle anything, or select text and press <kbd>{hk}</kbd>.
              </div>
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {error && (
            <motion.div className="error" {...pop}>
              {error}
              {/key/i.test(error) && (
                <button className="link" onClick={() => void api.openSettings("keys")}>
                  Add a key
                </button>
              )}
            </motion.div>
          )}
          {(settings?.quiet || player.quiet) && caption && (
            <motion.div key={caption} className="caption" {...pop}>
              {caption}
            </motion.div>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {showTranscript && (
            <motion.div className="transcript" initial={{ x: "100%", opacity: 0.6 }} animate={{ x: 0, opacity: 1 }} exit={{ x: "100%", opacity: 0.6 }} transition={SPRING}>
              {transcript.filter((t) => t.kind !== "q").map((t, i) => (
                <motion.p key={i} className={t.kind} initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={{ ...SPRING, delay: Math.min(i, 12) * 0.025 }}>
                  {t.text}
                </motion.p>
              ))}
              {!transcript.some((t) => t.kind !== "q") && <p className="hint">Nothing said yet.</p>}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      <AnimatePresence>
        {learning && (
          <motion.div className="learning" {...pop}>
            {!learning.proposal ? (
              <form onSubmit={answerLearning}>
                <div className="lq">{learning.q}</div>
                <input
                  autoFocus
                  placeholder={dict.listening ? "Listening… just say your answer" : "Say or type your answer"}
                  value={learning.a}
                  onChange={(e) => {
                    dict.stop();
                    setLearning({ ...learning, a: e.target.value });
                  }}
                />
                <div className="row">
                  <button type="submit" disabled={learning.busy}>
                    {learning.busy ? "Thinking" : "Answer"}
                  </button>
                  <button type="button" className="ghost" onClick={() => setLearning(null)}>
                    Not now
                  </button>
                </div>
              </form>
            ) : (
              <div>
                <div className="lq">Add this to your profile?</div>
                <input value={learning.proposal.text} onChange={(e) => setLearning({ ...learning, proposal: { ...learning.proposal!, text: e.target.value } })} />
                <div className="row">
                  <button
                    onClick={() => {
                      void api.appendProfileLine(learning.proposal!.section, learning.proposal!.text).then(() => flash("Profile updated"));
                      setLearning(null);
                    }}
                  >
                    Approve
                  </button>
                  <button className="ghost" onClick={() => setLearning(null)}>
                    Reject
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {toast && (
          <motion.div className="toast" initial={{ opacity: 0, y: -14, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -10, scale: 0.95 }} transition={SPRING}>
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The board's top edge: drag to move it; hover to show its only button, ×. */
function TopBar({ onClose }: { onClose: (e: React.MouseEvent) => void }) {
  return (
    <div className="topbar" data-tauri-drag-region>
      <motion.button className="x-close" title="Close this board (Esc closes all, ⌘-click too)" onClick={onClose} whileTap={{ scale: 0.88 }} transition={SPRING}>
        <X size={14} />
      </motion.button>
    </div>
  );
}

export function Header({ crumbs, onCrumb, onClose, chips = [], busy = false }: { crumbs: Crumb[]; onCrumb?: (k: number) => void; onClose: (e: React.MouseEvent) => void; chips?: string[]; busy?: boolean }) {
  return (
    <div className="header" data-tauri-drag-region>
      <span className="logo" data-tauri-drag-region>
        <Mark size={20} busy={busy} />
      </span>
      <div className="crumbs" data-tauri-drag-region>
        <AnimatePresence initial={false}>
          {crumbs.map((c, k) => (
            <motion.span key={`${k}-${c.term}`} className="crumb-wrap" initial={{ opacity: 0, x: -8 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -8 }} transition={SPRING}>
              {k > 0 && <ChevronRight size={13} className="sep" />}
              <button className={`crumb ${k === crumbs.length - 1 ? "cur" : ""}`} onClick={() => onCrumb?.(k)} title={c.term}>
                {short(c.term.replace(/\s+/g, " "), crumbs.length > 2 ? 16 : 28)}
              </button>
            </motion.span>
          ))}
        </AnimatePresence>
      </div>
      <AnimatePresence>
        {chips.map((c) => (
          <motion.span key={c} className="chip" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.8 }} transition={SPRING}>
            {c}
          </motion.span>
        ))}
      </AnimatePresence>
      <motion.button className="close" title="Close (Esc, or ⌘-click to close all boards)" onClick={onClose} whileTap={{ scale: 0.9 }} transition={SPRING}>
        <X size={15} />
      </motion.button>
    </div>
  );
}

