// The notch island: Maven's quick settings, living in the MacBook camera notch.
// Closed it is exactly the notch (invisible), or the notch plus two small
// "ears" while a lesson is live. Touch the notch and it springs open like
// Dynamic Island; the settings arrive as separate segments, one after another.

import { emit } from "@tauri-apps/api/event";
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Gauge,
  Highlighter,
  Lasso,
  Mic,
  MicOff,
  TextSelect,
  MessagesSquare,
  Minus,
  Pause,
  Play,
  Plus,
  Power,
  RotateCcw,
  Settings2,
  Sparkles,
  Volume2,
  VolumeX,
  Wallet,
  X,
} from "lucide-react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, on, type ModelsConfig, type Settings, type Voice } from "../lib/api";
import { Mark as LoopMark } from "../lib/Mark";

type Notch = { has_notch: boolean; width: number; height: number };
export type BoardState = {
  phase: string;
  speaking: boolean;
  paused: boolean;
  title: string;
  step: number;
  steps: number;
  ended: boolean;
  /** The board window is showing (otherwise the notch carries the conversation). */
  board?: boolean;
  /** Control + Option was pressed with nothing selected: greet and listen. */
  greeting?: boolean;
  listening?: { text: string; level: number; hold?: boolean } | null;
  caption?: string;
  /** A short message: didn't hear anything, voice is off… */
  notice?: string | null;
};

const SPRING: Transition = { type: "spring", stiffness: 420, damping: 34, mass: 0.9 };
const SOFT: Transition = { type: "spring", stiffness: 300, damping: 30 };
const OPEN_W = 640;
const EAR = 46;
const ACTIVITY_W = 460;
const ACTIVITY_H = 66;

const segment = {
  hidden: { opacity: 0, y: -14, scale: 0.9, filter: "blur(8px)" },
  show: (i: number) => ({ opacity: 1, y: 0, scale: 1, filter: "blur(0px)", transition: { ...SOFT, delay: 0.07 + i * 0.045 } }),
  exit: { opacity: 0, y: -8, scale: 0.94, filter: "blur(6px)", transition: { duration: 0.14 } },
};

export function Island() {
  const [notch, setNotch] = useState<Notch>({ has_notch: true, width: 208, height: 37.5 });
  const [open, setOpen] = useState(false);
  const [s, setS] = useState<Settings | null>(null);
  const [voices, setVoices] = useState<Voice[]>([]);
  const [models, setModels] = useState<ModelsConfig | null>(null);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const [spend, setSpend] = useState<{ spend: number; cap: number }>({ spend: 0, cap: 5 });
  const [live, setLive] = useState<BoardState | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [panelH, setPanelH] = useState(240);

  useEffect(() => {
    void api.islandInfo().then((n) => n && setNotch(n));
    void api.getSettings().then(setS);
    const subs = [
      on<boolean>("island:hover", (v) => setOpen(v)),
      on<Settings>("settings:changed", setS),
      on<BoardState>("board:state", (b) => setLive(b.phase === "idle" ? null : b)),
    ];
    return () => subs.forEach((p) => void p.then((u) => u()));
  }, []);

  // Fresh data every time it opens.
  useEffect(() => {
    if (!open) return;
    void api.native<Voice[]>("voices").then((v) => setVoices(v ?? []));
    void api.getModels().then(setModels);
    void api.keyStatus().then(setKeys);
    void api.spend().then((x) => setSpend({ spend: x.spend, cap: x.cap }));
  }, [open]);

  // Measure the open panel so the shell can spring to its exact height.
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setPanelH(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  // While the board is hidden, the notch grows into a live activity that shows
  // Maven listening, thinking or speaking.
  const activity = !open && live && !live.board && (live.notice || live.listening || live.caption || !live.ended) ? live : null;
  const closedW = activity ? ACTIVITY_W : notch.width + (live ? EAR * 2 : 0);
  const width = open ? OPEN_W : closedW;
  // Long sentences get more lines rather than being cut off (about 52 characters a line).
  const longText = activity ? activity.notice || (!activity.listening && activity.speaking ? activity.caption : "") || "" : "";
  const lines = longText ? Math.min(4, Math.max(1, Math.ceil(longText.length / 52))) : 0;
  const height = open ? Math.max(notch.height + 8, panelH) : activity ? notch.height + (lines ? 30 + lines * 18 : ACTIVITY_H) : notch.height;
  useEffect(() => void api.islandPanel(OPEN_W, Math.max(panelH, 120)).catch(() => {}), [panelH]);
  useEffect(() => void api.islandClosed(closedW).catch(() => {}), [closedW]);

  const save = (next: Settings) => {
    setS(next);
    void api.saveSettings(next);
  };

  return (
    <div className="stage">
      <motion.div
        className={`island ${open ? "open" : ""}`}
        initial={false}
        animate={{ width, height, borderBottomLeftRadius: open || activity ? 30 : 12, borderBottomRightRadius: open || activity ? 30 : 12 }}
        transition={SPRING}
        // Opening is decided by the core's notch check only: opening here as
        // well could leave the panel stuck open once the window stops taking
        // the mouse.
        onMouseLeave={() => {
          setOpen(false);
          void api.islandCollapse().catch(() => {});
        }}
      >
        <span className="shoulder left" />
        <span className="shoulder right" />

        {/* Live activity: Maven listening / thinking / speaking, board hidden */}
        <AnimatePresence>
          {activity && (
            <motion.div
              key="activity"
              className="activity"
              style={{ top: notch.height }}
              initial={{ opacity: 0, y: -8, filter: "blur(6px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)", transition: { ...SOFT, delay: 0.1 } }}
              exit={{ opacity: 0, y: -6, filter: "blur(4px)", transition: { duration: 0.12 } }}
            >
              <Activity live={activity} />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Closed: live activity ears beside the notch */}
        <AnimatePresence>
          {!open && live && !activity && (
            <motion.div className="ears" style={{ height: notch.height }} initial={{ opacity: 0 }} animate={{ opacity: 1, transition: { delay: 0.12 } }} exit={{ opacity: 0, transition: { duration: 0.1 } }}>
              <div className="ear">
                <Mark size={18} pulse={!live.speaking && !live.ended} />
              </div>
              <div className="ear">
                {live.speaking && !live.paused ? <Bars /> : live.ended ? <Sparkles size={15} className="dim" /> : <Spinner />}
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Open: segments */}
        <AnimatePresence>
          {open && s && (
            <motion.div ref={panel} className="panel" style={{ paddingTop: notch.height + 6 }} initial="hidden" animate="show" exit="exit">
              <motion.header custom={0} variants={segment} className="seg head">
                <Mark size={22} />
                <div className="title">
                  <b>Maven</b>
                  <StatusLine live={live} />
                </div>
                <div className="grow" />
                <Ring value={spend.spend} max={spend.cap} />
                <IconBtn title="Onboarding interview" onClick={() => void api.startInterview()}>
                  <MessagesSquare size={16} />
                </IconBtn>
                <IconBtn title="All settings" onClick={() => void api.openSettings()}>
                  <Settings2 size={16} />
                </IconBtn>
              </motion.header>

              <AnimatePresence initial={false}>
                {live && (
                  <motion.div key="now" custom={1} variants={segment} initial="hidden" animate="show" exit="exit" layout className="seg now">
                    <div className="now-art">{live.speaking && !live.paused ? <Bars big /> : <Spinner />}</div>
                    <div className="now-txt">
                      <small>{live.ended ? "Lesson finished" : live.speaking ? "Explaining" : "Thinking"}</small>
                      <span>{live.title || "Your selection"}</span>
                      <div className="track">
                        <motion.div className="fill" animate={{ width: `${live.steps ? Math.min(100, ((live.step + 1) / Math.max(live.steps, 1)) * 100) : 6}%` }} transition={SOFT} />
                      </div>
                    </div>
                    <IconBtn title="Replay last step" onClick={() => void emit("island:cmd", "replay")}>
                      <RotateCcw size={16} />
                    </IconBtn>
                    <IconBtn big title={live.paused ? "Resume" : "Pause"} onClick={() => void emit("island:cmd", "toggle")}>
                      {live.paused || live.ended ? <Play size={18} fill="currentColor" /> : <Pause size={18} fill="currentColor" />}
                    </IconBtn>
                    <IconBtn title="Stop and close" onClick={() => void emit("island:cmd", "stop")}>
                      <X size={16} />
                    </IconBtn>
                  </motion.div>
                )}
              </AnimatePresence>

              <div className="tiles">
                <VoiceTile i={2} s={s} voices={voices} save={save} />
                <SpeedTile i={3} s={s} save={save} />
                <ModelTile i={4} s={s} models={models} keys={keys} save={save} />
                <BudgetTile i={5} spend={spend.spend} cap={spend.cap} />
              </div>

              <motion.div custom={6} variants={segment} className="seg toggles">
                <span className="cap-label">Control + Option</span>
                <div className="segmented" role="radiogroup" aria-label="What Control + Option does">
                  {(
                    [
                      ["lasso", "Circle", <Lasso key="l" size={14} />],
                      ["text", "Text", <TextSelect key="t" size={14} />],
                    ] as const
                  ).map(([mode, label, icon]) => (
                    <button key={mode} role="radio" aria-checked={s.capture_mode === mode} className={s.capture_mode === mode ? "on" : ""} onClick={() => save({ ...s, capture_mode: mode })}>
                      {s.capture_mode === mode && <motion.span layoutId="cap-pill" className="seg-pill" transition={SPRING} />}
                      {icon}
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <Toggle on={s.listen} icon={<Mic size={15} />} label="Listen after selecting" onClick={() => save({ ...s, listen: !s.listen })} />
              </motion.div>

              <motion.div custom={7} variants={segment} className="seg toggles">
                <Toggle on={s.quiet} icon={s.quiet ? <VolumeX size={15} /> : <Volume2 size={15} />} label="Quiet mode" onClick={() => save({ ...s, quiet: !s.quiet })} />
                <Toggle on={s.annotations} icon={<Highlighter size={15} />} label="Screen marks" onClick={() => save({ ...s, annotations: !s.annotations })} />
                <Toggle on={s.launch_at_login} icon={<Power size={15} />} label="Open at login" onClick={() => save({ ...s, launch_at_login: !s.launch_at_login })} />
                <div className="grow" />
                <button className="chip-btn" onClick={() => void api.openPath("notes")}>
                  <FolderOpen size={14} /> Notes
                </button>
              </motion.div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    </div>
  );
}

// ---------------------------------------------------------------- tiles

function Tile({ i, icon, label, children }: { i: number; icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <motion.div custom={i} variants={segment} className="seg tile" whileHover={{ scale: 1.025, backgroundColor: "rgba(255,255,255,0.09)" }} transition={SOFT}>
      <div className="tile-top">
        {icon}
        <span>{label}</span>
      </div>
      {children}
    </motion.div>
  );
}

function Value({ v }: { v: string }) {
  return (
    <div className="value">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={v} initial={{ y: 14, opacity: 0, filter: "blur(4px)" }} animate={{ y: 0, opacity: 1, filter: "blur(0px)" }} exit={{ y: -14, opacity: 0, filter: "blur(4px)" }} transition={SOFT}>
          {v}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}

function VoiceTile({ i, s, voices, save }: { i: number; s: Settings; voices: Voice[]; save: (s: Settings) => void }) {
  const list = useMemo(() => {
    const rank = (q: string) => (q === "natural" ? 0 : q === "premium" ? 1 : q === "enhanced" ? 2 : 3);
    return voices.filter((v) => v.lang.startsWith("en")).sort((a, b) => rank(a.quality) - rank(b.quality));
  }, [voices]);
  const idx = Math.max(0, list.findIndex((v) => v.id === s.voice));
  const cur = s.voice ? list.find((v) => v.id === s.voice) : list[0];
  const name = (cur?.name ?? "Automatic").split(" — ")[0];
  const step = (d: number) => {
    if (!list.length) return;
    const next = list[(idx + d + list.length) % list.length];
    save({ ...s, voice: next.id });
    void api.native("stopSpeech").then(() =>
      api.native("speak", { uid: "preview", text: `Hi, I'm ${next.name.split(" — ")[0]}.`, rate: s.speed, voice: next.id }),
    );
  };
  return (
    <Tile i={i} icon={<AudioLines size={15} />} label="Voice">
      <Value v={name} />
      <div className="sub">{cur ? (cur.quality === "natural" ? "Natural" : cur.quality === "default" ? "Built-in" : cur.quality[0].toUpperCase() + cur.quality.slice(1)) : ""}</div>
      <div className="ctl">
        <IconBtn small title="Previous voice" onClick={() => step(-1)}>
          <ChevronLeft size={15} />
        </IconBtn>
        <IconBtn small title="Next voice" onClick={() => step(1)}>
          <ChevronRight size={15} />
        </IconBtn>
      </div>
    </Tile>
  );
}

function SpeedTile({ i, s, save }: { i: number; s: Settings; save: (s: Settings) => void }) {
  const set = (d: number) => save({ ...s, speed: Math.round(Math.min(1.5, Math.max(0.8, s.speed + d)) * 100) / 100 });
  const pct = ((s.speed - 0.8) / 0.7) * 100;
  return (
    <Tile i={i} icon={<Gauge size={15} />} label="Speed">
      <Value v={`${s.speed.toFixed(2).replace(/0$/, "")}x`} />
      <div className="track thin">
        <motion.div className="fill" animate={{ width: `${pct}%` }} transition={SOFT} />
      </div>
      <div className="ctl">
        <IconBtn small title="Slower" onClick={() => set(-0.1)}>
          <Minus size={15} />
        </IconBtn>
        <IconBtn small title="Faster" onClick={() => set(0.1)}>
          <Plus size={15} />
        </IconBtn>
      </div>
    </Tile>
  );
}

function ModelTile({ i, s, models, keys, save }: { i: number; s: Settings; models: ModelsConfig | null; keys: Record<string, boolean>; save: (s: Settings) => void }) {
  const list = useMemo(() => Object.entries(models?.models ?? {}).filter(([, m]) => keys[m.provider]), [models, keys]);
  const label = (models?.models[s.routing.quick]?.label ?? s.routing.quick).replace(/^Claude /, "").replace(/ \(OpenRouter\)$/, "");
  const step = (d: number) => {
    if (!list.length) return;
    const at = list.findIndex(([k]) => k === s.routing.quick);
    const [k] = list[(at + d + list.length) % list.length];
    save({ ...s, routing: { ...s.routing, quick: k, question: k } });
  };
  return (
    <Tile i={i} icon={<Sparkles size={15} />} label="Quick model">
      <Value v={label} />
      <div className="sub">{list.length ? `${list.length} available` : "Add a key"}</div>
      <div className="ctl">
        <IconBtn small title="Previous model" onClick={() => step(-1)}>
          <ChevronLeft size={15} />
        </IconBtn>
        <IconBtn small title="Next model" onClick={() => step(1)}>
          <ChevronRight size={15} />
        </IconBtn>
      </div>
    </Tile>
  );
}

function BudgetTile({ i, spend, cap }: { i: number; spend: number; cap: number }) {
  const pct = cap > 0 ? Math.min(1, spend / cap) : 0;
  return (
    <Tile i={i} icon={<Wallet size={15} />} label="This month">
      <Value v={`$${spend.toFixed(2)}`} />
      <div className="sub">of ${cap.toFixed(cap % 1 ? 2 : 0)} cap</div>
      <div className="track thin">
        <motion.div className={`fill ${pct >= 0.9 ? "hot" : ""}`} initial={{ width: 0 }} animate={{ width: `${Math.max(2, pct * 100)}%` }} transition={{ ...SOFT, delay: 0.25 }} />
      </div>
    </Tile>
  );
}

// ---------------------------------------------------------------- bits

function IconBtn({ children, title, onClick, small, big }: { children: React.ReactNode; title: string; onClick: () => void; small?: boolean; big?: boolean }) {
  return (
    <motion.button className={`ib ${small ? "small" : ""} ${big ? "big" : ""}`} title={title} onClick={onClick} whileHover={{ scale: 1.1 }} whileTap={{ scale: 0.86 }} transition={SOFT}>
      {children}
    </motion.button>
  );
}

function Toggle({ on, icon, label, onClick }: { on: boolean; icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <motion.button className={`tog ${on ? "on" : ""}`} onClick={onClick} whileTap={{ scale: 0.94 }}>
      {icon}
      <span>{label}</span>
      <span className="sw">
        <motion.span className="knob" layout transition={SPRING} />
      </span>
    </motion.button>
  );
}

/** What the notch shows while Maven talks with you and the board is hidden. */
function Activity({ live }: { live: BoardState }) {
  if (live.notice) {
    return (
      <div className="act-row">
        <div className="act-icon dim">
          <MicOff size={17} />
        </div>
        <div className="act-txt">
          <b className="two">{live.notice}</b>
        </div>
      </div>
    );
  }
  const l = live.listening;
  if (l) return <RetroListen level={l.level} heard={!!l.text} hold={!!l.hold} greeting={!!live.greeting} />;
  const mode = live.speaking && !live.paused ? "speak" : live.paused ? "paused" : "think";
  const main =
    mode === "speak" || mode === "paused"
      ? live.caption || live.title
      : "Thinking…";
  const sub =
    mode === "think"
      ? live.title
      : mode === "paused"
        ? "Paused"
        : "";
  return (
    <div className="act-row">
      <div className="act-icon">
        {mode === "speak" ? (
          <Bars big />
        ) : mode === "paused" ? (
          <Pause size={16} />
        ) : (
          <Spinner />
        )}
      </div>
      <div className="act-txt">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.b className={mode === "speak" ? "two" : ""} key={mode === "speak" ? main : mode} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.18 }}>
            {main}
          </motion.b>
        </AnimatePresence>
        {sub && <small>{sub}</small>}
      </div>
    </div>
  );
}

/**
 * Listening, retro style: a phosphor oscilloscope whose trace swings with your
 * voice, an LED level meter with peak hold, and a blinking REC lamp. Your words
 * are never shown, only that Maven is hearing you.
 */
function RetroListen({ level, heard, hold, greeting }: { level: number; heard: boolean; hold: boolean; greeting: boolean }) {
  const scope = useRef<HTMLCanvasElement>(null);
  const target = useRef(level);
  target.current = level;
  const [meter, setMeter] = useState({ lit: 0, peak: 0 });
  useEffect(() => {
    const c = scope.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    let W = 0;
    let H = 0;
    const size = () => {
      W = c.clientWidth;
      H = c.clientHeight;
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    size();
    const ro = new ResizeObserver(size);
    ro.observe(c);
    let raf = 0;
    let amp = 0;
    let phase = 0;
    let peak = 0;
    let peakAt = 0;
    let last = performance.now();
    let lastLit = -1;
    let lastPeak = -1;
    const SEG = 12;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (W < 8 || H < 8) {
        raf = requestAnimationFrame(frame);
        return;
      }
      // quick attack, slow release, like a real needle
      const want = Math.min(1, Math.max(0, target.current));
      amp += (want - amp) * (want > amp ? 0.45 : 0.08);
      phase += dt * (5 + amp * 14);
      // fade the old trace instead of clearing: phosphor afterglow
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "rgba(10, 8, 4, 0.32)";
      ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = "rgba(255, 179, 64, 0.10)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let k = 0; k <= 8; k++) (ctx.moveTo((W * k) / 8, 0), ctx.lineTo((W * k) / 8, H));
      ctx.moveTo(0, H / 2);
      ctx.lineTo(W, H / 2);
      ctx.stroke();
      const a = 1.2 + amp * (H / 2 - 3);
      ctx.beginPath();
      for (let x = 0; x <= W; x += 2) {
        const u = x / W;
        const env = Math.sin(Math.PI * u); // pinned at both ends
        const y = H / 2 + env * a * (0.62 * Math.sin(u * 19 + phase) + 0.28 * Math.sin(u * 41 - phase * 1.7) + 0.1 * Math.sin(u * 83 + phase * 2.9));
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = "#ffb340";
      ctx.lineWidth = 1.6;
      ctx.shadowColor = "#ff9d1a";
      ctx.shadowBlur = 6 + amp * 10;
      ctx.stroke();
      ctx.shadowBlur = 0;
      const lit = Math.round(amp * SEG);
      if (lit >= peak) (peak = lit, peakAt = now);
      else if (now - peakAt > 700) peak = Math.max(lit, peak - 1), (peakAt = now - 600);
      if (lit !== lastLit || peak !== lastPeak) {
        lastLit = lit;
        lastPeak = peak;
        setMeter({ lit, peak });
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, []);
  const status = heard ? "HEARING YOU" : greeting ? "READY" : "LISTENING";
  const sub = hold ? "let go to send" : heard ? "pause to send" : greeting ? "ask, or circle a thing" : "anything else? ask";
  return (
    <div className="retro">
      <div className="retro-left">
        <div className="retro-top">
          <span className="rec">
            <i />
            REC
          </span>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.b key={status} initial={{ opacity: 0, y: 5 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -5 }} transition={{ duration: 0.16 }}>
              {status}
            </motion.b>
          </AnimatePresence>
        </div>
        <small>{sub}</small>
      </div>
      <div className="crt">
        <canvas ref={scope} />
      </div>
      <div className="vu" aria-hidden>
        {Array.from({ length: 12 }, (_, k) => (
          <i key={k} className={`${k < meter.lit ? "on" : ""} ${k === meter.peak - 1 ? "peak" : ""} ${k >= 10 ? "hot" : k >= 7 ? "warm" : ""}`} />
        ))}
      </div>
    </div>
  );
}

function StatusLine({ live }: { live: BoardState | null }) {
  const text = !live ? "Ready" : live.ended ? "Finished" : live.paused ? "Paused" : live.speaking ? "Explaining" : "Thinking";
  return (
    <span className="status">
      <motion.i className={`dot ${live && !live.ended ? "busy" : ""}`} animate={live && !live.ended ? { scale: [1, 1.5, 1] } : { scale: 1 }} transition={{ repeat: live && !live.ended ? Infinity : 0, duration: 1.2 }} />
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={text} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}>
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

function Ring({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div className="ring" title={`$${value.toFixed(2)} of $${max.toFixed(2)} this month`}>
      <svg width="30" height="30" viewBox="0 0 30 30">
        <circle cx="15" cy="15" r="12" className="bg" />
        <motion.circle cx="15" cy="15" r="12" className={`fg ${pct >= 0.9 ? "hot" : ""}`} initial={{ pathLength: 0 }} animate={{ pathLength: Math.max(0.02, pct) }} transition={{ ...SOFT, delay: 0.2 }} />
      </svg>
      <span>${value.toFixed(2)}</span>
    </div>
  );
}

export function Mark({ size = 20, pulse = false }: { size?: number; pulse?: boolean }) {
  return <LoopMark size={size} ink="#f5f5f7" busy={pulse} draw={false} />;
}

function Bars({ big }: { big?: boolean }) {
  const h = big ? 22 : 14;
  return (
    <div className={`bars ${big ? "big" : ""}`}>
      {[0, 1, 2, 3, 4].map((k) => (
        <motion.i key={k} animate={{ height: [h * 0.25, h, h * 0.4, h * 0.8, h * 0.25] }} transition={{ repeat: Infinity, duration: 0.9 + k * 0.13, ease: "easeInOut", delay: k * 0.08 }} />
      ))}
    </div>
  );
}

function Spinner() {
  return <motion.div className="spin" animate={{ rotate: 360 }} transition={{ repeat: Infinity, duration: 0.9, ease: "linear" }} />;
}
