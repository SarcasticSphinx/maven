import { emit, emitTo } from "@tauri-apps/api/event";
import {
  BookmarkPlus,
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
} from "lucide-react";
import { AnimatePresence, motion, useAnimate, type Transition } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, applyTheme, hotkeyLabel, on, type BoardItem, type Clarify, type Settings, type Step } from "../lib/api";
import { Mark } from "../lib/Mark";
import { Canvas, askName, askWhere, type AskAt, type CanvasHandle } from "./Canvas";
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

type Entry = { kind: "say" | "q"; text: string };
type Crumb = { term: string; selection: string; items: BoardItem[]; transcript: Entry[]; script: string[] };
type Phase = "idle" | "capturing" | "context" | "lesson" | "empty" | "error" | "interview";
type Status = { model?: string; cost?: number; ttft?: number | null; spend?: number; cap?: number; note?: string | null; source?: string; title?: string };

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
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
  const clarifyRef = useRef<Clarify | null>(null);
  const setClarify = (c: Clarify | null) => {
    clarifyRef.current = c;
    setClarifyState(c);
  };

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
        apply: (_i, step: Step) => {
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
          // When the lesson ends, the question box takes focus and starts listening
          // for a follow-up (or the learning check asks its question first).
          if (stealthRef.current) {
            // Spoken answer, no main board: listen for a follow-up from the notch.
            // With nothing drawn, silence puts Maven away (screen marks stay a
            // while); extra boards stay open until you close them.
            latest.current.listenAsk(!latest.current.hasSheets());
            return;
          }
          void api.focusBoard().then(() => setTimeout(() => input.current?.focus(), 60));
          void api
            .learningCheck()
            .then((q) => {
              if (q) {
                setLearning({ q, a: "" });
                void api.native("speak", { uid: "learn:0", text: q, rate: player.speed, voice: player.voice || undefined });
              } else latest.current.listenAsk();
            })
            .catch(() => latest.current.listenAsk());
        },
        change: rerender,
        checkin: () => latest.current.onCheckin(),
      }),
    [],
  );

  const applySettings = (s: Settings) => {
    setSettings(s);
    player.speed = s.speed;
    player.voice = s.voice;
    player.dict = s.pronunciations;
    player.quiet = s.quiet;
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
      on<{ id: string; mode: string; selection: string; model: string; note?: string; source?: string; title?: string }>("lesson:start", (p) => {
        lessonId.current = p.id;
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
          latest.current.partDone(true);
          latest.current.resetSheets();
          canvas.current?.clear();
          setTranscriptAll([]);
          script.current = [];
        }
        player.reset();
        setClarify(null);
        setEnded(false);
        setError(null);
        setLoading(true);
        setPhase("lesson");
        setStatus((s) => ({ ...s, model: p.model, note: p.note, source: p.source, title: p.title }));
      }),
      on<{ id: string; index: number; step: Step }>("lesson:step", (p) => {
        if (p.id !== lessonId.current) return;
        // The answer to a clicked part has started: the bubble and the pulse go.
        if (partWait.current && partWait.current.since !== p.id) latest.current.partDone();
        setLoading(false);
        script.current.push(JSON.stringify(p.step));
        player.push(p.step);
      }),
      on<{ id: string; error?: string; cost?: number; ttft_ms?: number; spend?: number; cap?: number; clarify?: Clarify | null }>("lesson:done", (p) => {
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
          player.onNative(ev);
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
      on<{ held?: boolean } | null>("board:drill", (p) => latest.current.drill(!!p?.held)),
      // The hotkey was let go: a held voice question is sent (a quick tap keeps listening).
      on<{ held_ms: number }>("board:key_up", (p) => latest.current.keyUp(p?.held_ms ?? 0)),
      on("board:reveal", () => latest.current.reveal()),
      // A question from the chat bubble on an extra board.
      on<{ label: string; where: string; question?: string; sheet?: string }>("board:ask", (p) => latest.current.askFromSheet(p)),
      // A short message (didn't hear anything, voice is off…): the notch shows it.
      on<{ text: string }>("board:notice", (p) => {
        setNotice(p.text);
        if (!stealthRef.current) flash(p.text);
        setTimeout(() => setNotice((n) => (n === p.text ? null : n)), 3200);
      }),
      on("board:interview", () => {
        latest.current.reveal();
        player.reset();
        setPhase("interview");
      }),
      on<Settings>("settings:changed", applySettings),
      // Controls from the notch island.
      on<string>("island:cmd", (c) => {
        if (c === "toggle") player.togglePause();
        else if (c === "replay") player.replay();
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
        player.togglePause();
      } else if (!typing && e.key === "ArrowLeft") {
        e.preventDefault();
        player.replay();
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
    player.reset();
    setClarify(null);
    lessonId.current = null;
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
    await api.closeBoard(keepMarks);
  }

  /** Split a step's drawing between boards. Returns what stays on this board. */
  function route(items: BoardItem[]): BoardItem[] {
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
    // An answer about a clicked part draws on its own board: open that board
    // with the first drawing, and send everything new there.
    const detail = detailNow.current;
    if (detail && !detail.made && items.some((it) => it && it.type !== "clear")) {
      detail.made = true;
      items = [{ type: "frame", id: detail.id, text: detail.title, color: "violet" }, ...items];
    }
    const boardFor = (key?: string) => (key ? sheetOf.current.get(key) ?? itemSheet.current.get(key) ?? (key && here.some((h) => h.id === key) ? "board" : undefined) : undefined);
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      if (it.type === "clear") {
        resetSheets();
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
        let index = new Set(sheetOf.current.values()).size;
        if (index >= 4) {
          // Out of windows. A new detail board takes over the oldest detail
          // board's window; anything else falls back to a panel on this board.
          const oldest = it.id.startsWith("detail-") ? detailIds.current.find((d) => d !== it.id && sheetOf.current.has(d)) : undefined;
          const reuse = oldest ? sheetOf.current.get(oldest) : undefined;
          if (!oldest || !reuse) {
            here.push(it);
            continue;
          }
          sheetOf.current.delete(oldest);
          for (const [k, v] of [...itemSheet.current]) if (v === reuse) itemSheet.current.delete(k);
          sheetItems.current.delete(reuse);
          index = Number(reuse.split("-")[1]);
        }
        const label = `sheet-${index}`;
        sheetOf.current.set(it.id, label);
        sheetTitles.current.set(label, it.text ?? "");
        opening.current.set(
          label,
          api
            .openSheet(index)
            .then(() => emitTo(label, "sheet:open", { to: label, title: it.text ?? "", color: it.color }))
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
    detailNext.current = { id, title };
    const q = question?.trim();
    askText(
      q
        ? `I clicked "${label}" in ${where} and asked: "${q}" Answer that, about this part in this situation. Draw a fresh picture of just what the answer needs (its inside, its steps, or a concrete example). Don't redraw the whole scene.`
        : `I clicked "${label}" in ${where}. Zoom in on just that: what exactly it is, what it does in this situation, and how it connects to the rest. Draw a fresh, detailed picture of only this part (its inside, its steps, or a concrete example). Don't redraw the whole scene.`,
      q ? `${title}: ${q}` : `Explain ${title}`,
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
    // "Visualize …" / "draw …" / "show me …": a picture-first lesson instead of an answer.
    if (/^\W*(visuali[sz]e|draw|show me|sketch)\b/i.test(q)) {
      pushTranscript({ kind: "q", text: q });
      setQuestion("");
      again("visualize", q);
      return;
    }
    dict.stop();
    player.stop();
    setQuestion("");
    pushTranscript({ kind: "q", text: shown ?? q });
    void api.startLesson({
      mode: "question",
      question: q,
      board: boardSummary(),
      prior: { selection: currentSelection, script: script.current.join("\n") },
    });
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
        askByVoice(held);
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
  useEffect(() => {
    const live = phase === "lesson" || phase === "capturing" || phase === "context";
    const heard = listen
      ? { text: listen.text.trim() ? "…" : "", level: Math.round(listen.level * 10) / 10, hold: !!listen.hold }
      : dict.listening
        ? { text: dict.got ? "…" : "", level: Math.round(dict.level * 10) / 10, hold: dict.holding() }
        : bargeText !== null
          ? { text: bargeText.trim() ? "…" : "", level: 0.5 }
          : null;
    const st = {
      phase: live ? "lesson" : "idle",
      speaking: player.speaking,
      paused: player.paused,
      ended,
      title: status.title || current?.term || selection,
      step: Math.max(0, player.current),
      steps: player.steps.length,
      // For the notch's live activity while the board is hidden:
      board: !stealth,
      greeting,
      listening: notice ? null : heard,
      caption: stealth ? caption : "",
      notice,
    };
    syncBarge();
    const json = JSON.stringify(st);
    if (json !== lastState.current) {
      lastState.current = json;
      void emit("board:state", st).catch(() => {});
    }
    // Paused (Space, a check-in, talking over Maven): every board's drawing waits too.
    const hold = player.paused && !player.finishedPlaying;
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
  const handlers = { close, drill, keyUp, askText, submitLearning, openPart, askPart, closePart, partDone, askFromSheet, listenAsk, listenLearn, listenClarify, answerClarify, clarifying, stopDictation: dict.stop, reveal, route, resetSheets, askAbout, hasSheets: () => sheetOf.current.size > 0, onBarge, syncBarge, stopBarge, onCheckin };
  const latest = useRef(handlers);
  latest.current = handlers;

  // ------------------------------------------------ render

  if (phase === "interview") {
    return (
      <div className="card" ref={scope}>
        <Header crumbs={[]} onClose={() => void close()} />
        <Interview settings={settings} onDone={() => void close()} />
      </div>
    );
  }

  const hk = hotkeyLabel(settings?.hotkey ?? "Alt+Space");
  const spendTxt = status.spend != null && status.cap ? `$${status.spend.toFixed(2)} / $${status.cap.toFixed(0)}` : null;
  const waiting = !listen && (phase === "capturing" || phase === "context" || (phase === "lesson" && loading && !transcript.length));

  return (
    <div className="card" ref={scope}>
      <Header
        crumbs={crumbs}
        onCrumb={goTo}
        onClose={closeClick}
        busy={waiting || (phase === "lesson" && loading)}
        chips={[status.model?.replace(/^Claude /, "").replace(/ \(OpenRouter\)$/, ""), status.ttft != null ? `${status.ttft} ms · $${(status.cost ?? 0).toFixed(4)}` : null, spendTxt].filter(Boolean) as string[]}
      />

      <AnimatePresence>
        {status.note && (
          <motion.div className="banner" {...pop}>
            {status.note}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="board" ref={boardEl}>
        <Canvas ref={canvas} onGrow={(w, h) => void api.growBoard(w, h).catch(() => {})} onAsk={(it, at) => latest.current.openPart(it, at)} />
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
        <AnimatePresence>
          {listen && (
            <motion.div key="listen" className="listen" initial={{ opacity: 0, y: 10, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 6, scale: 0.98 }} transition={SPRING}>
              <div className="orb-wrap">
                <motion.span className="orb-halo" animate={{ scale: 1 + listen.level * 0.9, opacity: 0.25 + listen.level * 0.5 }} transition={{ type: "spring", stiffness: 300, damping: 18 }} />
                <span className="orb">
                  <Mic size={18} />
                </span>
              </div>
              <div className="listen-title">
                {listen.hold ? (listen.text ? "Keep going, let go when you're done" : "Listening while you hold the key") : listen.text ? "Got it. Keep going, or pause to start" : "Which part? Say it, or wait a moment"}
              </div>
              <div className="listen-text">{selection ? `“${short(selection, 90)}”` : ""}</div>
              <div className="row">
                <button className="ghost" onClick={() => void api.native("stopListen", { reason: "skip" })}>
                  Explain all
                </button>
                {listen.text && <button onClick={() => void api.native("stopListen", { reason: "done" })}>Done</button>}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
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

      <div className="dock">
        <div className="tray" role="group" aria-label="Playback">
          <Key big round tone="sky" title={player.paused ? "Resume (Space)" : "Pause (Space)"} onClick={() => player.togglePause()} disabled={!transcript.length || ended}>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={player.paused ? "play" : "pause"} className="ic" initial={{ scale: 0.4, opacity: 0, rotate: -40 }} animate={{ scale: 1, opacity: 1, rotate: 0 }} exit={{ scale: 0.4, opacity: 0, rotate: 40 }} transition={SPRING}>
                {player.paused ? <Play size={16} fill="currentColor" /> : <Pause size={16} fill="currentColor" />}
              </motion.span>
            </AnimatePresence>
          </Key>
          <Key round title="Replay this step (Left arrow)" onClick={() => player.replay()} disabled={!transcript.length}>
            <RotateCcw size={15} />
          </Key>
          <Key className="speed" title="Speed: click for faster, Shift-click for slower" onClick={(e) => cycleSpeed(e.shiftKey ? -1 : 1)}>
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span key={player.speed} initial={{ y: 9, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -9, opacity: 0 }} transition={SPRING}>
                {player.speed}×
              </motion.span>
            </AnimatePresence>
          </Key>
          <Key
            round
            on={player.quiet}
            title={player.quiet ? "Captions on: click to hear Maven again" : "Quiet mode: captions instead of the voice"}
            onClick={() => {
              player.setQuiet(!player.quiet);
              if (settings) void api.saveSettings({ ...settings, quiet: player.quiet });
            }}
          >
            {player.quiet ? <VolumeX size={15} /> : <Volume2 size={15} />}
          </Key>
          <Key round on={showTranscript} title="Transcript" onClick={() => setShowTranscript((v) => !v)}>
            <ScrollText size={15} />
          </Key>
        </div>
        <span className="grow" />
        <div className="keep-wrap">
          <Key tone="butter" on={keepMenu} onClick={() => setKeepMenu((v) => !v)} disabled={!transcript.length} title="Save the transcript and the board as a note">
            <BookmarkPlus size={15} /> Keep
          </Key>
          <AnimatePresence>
            {keepMenu && (
              <motion.div className="keep-menu" initial={{ opacity: 0, y: 8, scale: 0.92 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 6, scale: 0.95 }} transition={SPRING} style={{ transformOrigin: "bottom right" }}>
                <button onClick={() => void keep(false)}>
                  <BookmarkPlus size={14} /> Keep note
                </button>
                <button onClick={() => void keep(true)}>
                  <Star size={14} /> Keep as example
                </button>
                <button onClick={() => void api.openPath("notes")}>
                  <FolderOpen size={14} /> Open notes folder
                </button>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <form className={`ask ${dict.listening || bargeText !== null ? "listening" : ""}`} onSubmit={ask}>
        <input
          ref={input}
          value={question}
          onChange={(e) => {
            dict.stop(); // typing takes over from the voice
            setQuestion(e.target.value);
          }}
          placeholder={
            dict.listening && dict.holding()
              ? "Listening… let go of the key to send"
              : clarify
                ? dict.listening
                  ? dict.got
                    ? "Got it. Pause when you're done"
                    : "Listening… say what you meant"
                  : "Type what you meant"
                : dict.listening || bargeText !== null
                  ? dict.got || bargeText?.trim()
                    ? "Got it. Pause when you're done"
                    : "Listening… just ask your follow-up"
                  : ended
                    ? `Ask a follow-up: hold ${hotkeyLabel(settings?.hotkey ?? "Alt+Space")} and talk, or type`
                    : "Ask anything about this"
          }
          disabled={phase !== "lesson" && phase !== "context"}
        />
        <Key
          round
          small
          on={dict.listening}
          className={`mic${dict.listening ? " live" : ""}`}
          title={dict.listening ? "Stop listening" : "Talk"}
          disabled={phase !== "lesson" && phase !== "context"}
          onClick={() => {
            if (dict.listening) dict.stop();
            else {
              player.stop();
              dict.start({ set: (t) => setQuestion(t), done: (t) => latest.current.askText(t) });
            }
          }}
        >
          <motion.span className="ic" animate={dict.listening ? { scale: 1 + dict.level * 0.35 } : { scale: 1 }} transition={{ type: "spring", stiffness: 400, damping: 20 }}>
            <Mic size={15} />
          </motion.span>
        </Key>
        <Key round small tone="peach" submit title="Ask" disabled={!question.trim()}>
          <SendHorizontal size={15} />
        </Key>
      </form>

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

function Header({ crumbs, onCrumb, onClose, chips = [], busy = false }: { crumbs: Crumb[]; onCrumb?: (k: number) => void; onClose: (e: React.MouseEvent) => void; chips?: string[]; busy?: boolean }) {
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

