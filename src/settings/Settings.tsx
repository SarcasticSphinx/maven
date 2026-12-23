import {
  ArrowRight,
  AudioLines,
  ChartNoAxesColumn,
  Check,
  Cpu,
  ExternalLink,
  FlaskConical,
  KeyRound,
  Play,
  Plus,
  Rocket,
  SlidersHorizontal,
  Square,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { AnimatePresence, motion, type Transition } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Mark } from "../lib/Mark";
import { api, applyTheme, hotkeyLabel, on, type ModelsConfig, type Settings, type UsageRow, type Voice } from "../lib/api";

const TABS = [
  ["setup", "Setup", Rocket],
  ["keys", "API keys", KeyRound],
  ["models", "Models", Cpu],
  ["voice", "Voice", AudioLines],
  ["general", "General", SlidersHorizontal],
  ["usage", "Usage", ChartNoAxesColumn],
  ["profile", "Profile", UserRound],
] as const;
const SPRING: Transition = { type: "spring", stiffness: 300, damping: 34 };
const page = {
  hidden: { opacity: 0, y: 8, filter: "blur(3px)" },
  show: { opacity: 1, y: 0, filter: "blur(0px)", transition: { ...SPRING, staggerChildren: 0.045, delayChildren: 0.04 } },
  exit: { opacity: 0, y: -8, filter: "blur(4px)", transition: { duration: 0.14 } },
};
const rise = { hidden: { opacity: 0, y: 6 }, show: { opacity: 1, y: 0, transition: SPRING } };
type Tab = (typeof TABS)[number][0];

const PROVIDERS: [string, string, string][] = [
  ["openrouter", "OpenRouter (one key for Claude, Gemini and more)", "https://openrouter.ai/settings/keys"],
  ["anthropic", "Anthropic", "https://console.anthropic.com/settings/keys"],
  ["groq", "Groq", "https://console.groq.com/keys"],
  ["gemini", "Google Gemini", "https://aistudio.google.com/apikey"],
  ["openai", "OpenAI", "https://platform.openai.com/api-keys"],
];

export function SettingsApp() {
  const initial = (location.hash.slice(1) as Tab) || "setup";
  const [tab, setTab] = useState<Tab>(TABS.some((t) => t[0] === initial) ? initial : "setup");
  const [s, setS] = useState<Settings | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [err, setErr] = useState("");

  useEffect(() => {
    void api.getSettings().then((x) => {
      setS(x);
      applyTheme(x.theme);
    });
    const u = on<string>("settings:tab", (t) => t && setTab(t as Tab));
    return () => void u.then((f) => f());
  }, []);

  async function save(next: Settings) {
    setS(next);
    try {
      await api.saveSettings(next);
      applyTheme(next.theme);
      setErr("");
      setSaved("Saved");
      setTimeout(() => setSaved(""), 1500);
    } catch (e) {
      setErr(String(e));
    }
  }

  if (!s) return null;
  return (
    <div className="shell">
      <nav>
        <motion.div className="brand" initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={SPRING}>
          <Mark size={22} />
          <span className="word">Maven</span>
        </motion.div>
        {TABS.map(([id, label, Icon], i) => (
          <motion.button
            key={id}
            className={tab === id ? "on" : ""}
            onClick={() => setTab(id)}
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ ...SPRING, delay: 0.05 + i * 0.035 }}
            whileTap={{ scale: 0.96 }}
          >
            {tab === id && <motion.span layoutId="nav-pill" className="pill-bg" transition={SPRING} />}
            <Icon size={16} strokeWidth={2} />
            <span>{label}</span>
          </motion.button>
        ))}
        <div className="foot">
          <AnimatePresence>
            {saved && (
              <motion.span className="ok saved" initial={{ opacity: 0, y: 6, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -4 }} transition={SPRING}>
                <Check size={14} /> {saved}
              </motion.span>
            )}
          </AnimatePresence>
          {err && <span className="bad">{err}</span>}
        </div>
      </nav>
      <main>
        <AnimatePresence mode="wait">
          <motion.div key={tab} variants={page} initial="hidden" animate="show" exit="exit">
            {tab === "setup" && <Setup s={s} go={setTab} />}
            {tab === "keys" && <Keys />}
            {tab === "models" && <Models s={s} save={save} />}
            {tab === "voice" && <VoiceTab s={s} save={save} />}
            {tab === "general" && <General s={s} save={save} />}
            {tab === "usage" && <Usage s={s} save={save} />}
            {tab === "profile" && <Profile />}
          </motion.div>
        </AnimatePresence>
      </main>
    </div>
  );
}

// ---------------------------------------------------------------- Setup

function Setup({ s, go }: { s: Settings; go: (t: Tab) => void }) {
  const [perm, setPerm] = useState<{ accessibility: boolean; screenRecording: boolean } | null>(null);
  const [ext, setExt] = useState(false);
  const [keys, setKeys] = useState<Record<string, boolean>>({});
  const check = (prompt = false) => void api.native<{ accessibility: boolean; screenRecording: boolean }>("permissions", { prompt }).then(setPerm);
  useEffect(() => {
    check();
    void api.keyStatus().then(setKeys);
    void api.extStatus().then(setExt);
    const t = setInterval(() => {
      check();
      void api.extStatus().then(setExt);
    }, 3000);
    return () => clearInterval(t);
  }, []);
  const anyKey = Object.values(keys).some(Boolean);
  return (
    <motion.section variants={rise}>
      <h1>Get Maven ready</h1>
      <p className="lead">
        Press <kbd>Control</kbd> + <kbd>Option</kbd> and circle anything on your screen, or select text and press <kbd>{hotkeyLabel(s.hotkey)}</kbd>.
        Maven explains it out loud while it sketches on a whiteboard and points at your screen.
      </p>

      <Step done={!!perm?.accessibility} title="1. Allow Accessibility" body="Lets Maven read the text you select and the page around it.">
        <button onClick={() => check(true)}>Request</button>
        <button className="ghost" onClick={() => void api.openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")}>
          Open System Settings
        </button>
      </Step>
      <Step done={!!perm?.screenRecording} title="2. Allow Screen Recording" body="Used locally only, for OCR of apps with no selectable text and to find where to draw on screen. Nothing is uploaded as an image. macOS may ask you to restart Maven.">
        <button onClick={() => check(true)}>Request</button>
        <button className="ghost" onClick={() => void api.openUrl("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")}>
          Open System Settings
        </button>
      </Step>
      <Step done={anyKey} title="3. Add an API key" body="An OpenRouter or Anthropic key. Claude Haiku 5.5 teaches by default (well under a cent a lesson); with only OpenRouter, Maven reaches the same model through it. Keys go into the macOS Keychain.">
        <button onClick={() => go("keys")}>Add key</button>
      </Step>
      <Step done={s.onboarded} title="4. Onboarding interview" body="8 spoken questions so lessons fit you. You approve every line of your profile (me.md).">
        <button onClick={() => void api.startInterview()}>Start interview</button>
        {!s.onboarded && (
          <button className="ghost" onClick={() => void api.useSampleProfile().then(() => location.reload())}>
            Use sample profile
          </button>
        )}
      </Step>
      <Step done={ext} title="5. Browser extension (recommended)" body="Gives Maven the whole article in Chrome, Arc, Brave, Edge or Firefox, and lets it highlight right inside the page. Install it in the browsers you use.">
        <button className="ghost" onClick={() => void api.openPath("extension")}>
          Chrome folder
        </button>
        <button className="ghost" onClick={() => void api.openPath("extension-firefox")}>
          Firefox folder
        </button>
      </Step>
      <ol className="small-steps">
        <li>
          <b>Chrome, Arc, Brave, Edge:</b> open <code>chrome://extensions</code>, turn on <b>Developer mode</b>, click <b>Load unpacked</b> and choose{" "}
          <code>~/Maven/extension</code>.
        </li>
        <li>
          <b>Firefox:</b> open <code>about:debugging#/runtime/this-firefox</code>, click <b>Load Temporary Add-on</b> and pick{" "}
          <code>~/Maven/extension-firefox/manifest.json</code>. Firefox forgets it when it restarts; to keep it, install the signed{" "}
          <code>maven-reader.xpi</code> instead.
        </li>
        <li>The step above turns green once an extension connects.</li>
      </ol>

      <h2>Optional</h2>
      <motion.div variants={rise} className="tip">
        <b>Natural voice.</b> Kokoro runs on your Mac's GPU: human-sounding, free and offline. Pick one of its voices under Voice.
      </motion.div>
      <motion.div variants={rise} className="tip">
        <b>Quick settings in the notch.</b> Move the pointer onto the camera notch at the top of the screen and Maven's island opens: voice, speed,
        model, budget and the lesson that is playing.
      </motion.div>
      <motion.div variants={rise} className="tip">
        <b>Ask by voice.</b> With the Granola app open, hold <kbd>Fn</kbd> in Maven's question box and speak — Granola pastes the text. Typing always works too.
      </motion.div>
    </motion.section>
  );
}

function Step({ done, title, body, children }: { done: boolean; title: string; body: string; children?: React.ReactNode }) {
  return (
    <motion.div variants={rise} className={`step ${done ? "done" : ""}`}>
      <motion.div className="dot" animate={done ? { scale: [0.6, 1.15, 1] } : { scale: 1 }} transition={SPRING}>
        {done ? <Check size={12} strokeWidth={3} /> : null}
      </motion.div>
      <div className="txt">
        <b>{title}</b>
        <p>{body}</p>
      </div>
      <div className="act">{!done && children}</div>
    </motion.div>
  );
}

// ---------------------------------------------------------------- Keys

function Keys() {
  const [status, setStatus] = useState<Record<string, boolean>>({});
  const [vals, setVals] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string }>>({});
  const refresh = () => void api.keyStatus().then(setStatus);
  const test = async (id: string) => {
    setTests((t) => ({ ...t, [id]: { ok: true, text: "Testing…" } }));
    try {
      const text = await api.testKey(id);
      setTests((t) => ({ ...t, [id]: { ok: true, text } }));
    } catch (e) {
      setTests((t) => ({ ...t, [id]: { ok: false, text: String(e) } }));
    }
  };
  useEffect(refresh, []);
  return (
    <motion.section variants={rise}>
      <h1>API keys</h1>
      <p className="lead">Stored in the macOS Keychain (service “com.toha.maven”). They stay in Maven's Rust core and never reach the board's web view.</p>
      {PROVIDERS.map(([id, label, url]) => (
        <motion.div variants={rise} className="field key card-field" key={id}>
          <label>
            {label} <span className={`badge ${status[id] ? "ok" : ""}`}>{status[id] ? "saved" : "not set"}</span>
          </label>
          <div className="row">
            <input
              type="password"
              placeholder={status[id] ? "•••••••••••• (enter a new key to replace)" : "Paste key"}
              value={vals[id] ?? ""}
              onChange={(e) => setVals({ ...vals, [id]: e.target.value })}
            />
            <button
              disabled={!vals[id]?.trim()}
              onClick={async () => {
                const saved = await api.setKey(id, vals[id]);
                setVals({ ...vals, [id]: "" });
                const where = PROVIDERS.find(([p]) => p === saved)?.[1] ?? saved;
                setMsg(saved === id ? `${label} key saved` : `That's a ${where} key, so it was saved under ${where}.`);
                refresh();
                void test(saved);
              }}
            >
              Save
            </button>
            {status[id] && (
              <button className="ghost" onClick={() => void test(id)}>
                <FlaskConical size={14} /> Test
              </button>
            )}
            {status[id] && (
              <button
                className="ghost"
                onClick={async () => {
                  await api.setKey(id, "");
                  refresh();
                }}
              >
                <Trash2 size={14} /> Remove
              </button>
            )}
            <button className="link" onClick={() => void api.openUrl(url)}>
              Get a key <ExternalLink size={12} />
            </button>
          </div>
          <AnimatePresence>
            {tests[id] && (
              <motion.p key={tests[id].text} className={tests[id].ok ? "ok" : "warn"} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
                {tests[id].text}
              </motion.p>
            )}
          </AnimatePresence>
        </motion.div>
      ))}
      {msg && <p className="ok">{msg}</p>}
      <p className="hint">Also set a hard spend limit in each provider's console as a backstop to Maven's own budget guard.</p>
    </motion.section>
  );
}

// ---------------------------------------------------------------- Models

function Models({ s, save }: { s: Settings; save: (s: Settings) => void }) {
  const [cfg, setCfg] = useState<ModelsConfig | null>(null);
  useEffect(() => void api.getModels().then(setCfg), []);
  if (!cfg) return null;
  const modes: [keyof Settings["routing"], string, string][] = [
    ["quick", "Quick", "Default lesson, ~500 output tokens"],
    ["question", "Questions", "Follow-ups, with the lesson so far + board"],
    ["deeper", "Deeper", "Mechanism, edge cases, worked example"],
    ["expert", "Expert", "For when Deeper isn't enough. By default the everyday model, thinking before it answers; a bigger model costs about 20 times more"],
    ["visualize", "Visualize", "3D scenes and rich pictures. By default the everyday model, thinking before it draws. A bigger model here costs several cents each and falls back to Quick's model after 60% of the monthly cap"],
    ["utility", "Utility", "Summaries, Keep tags, interview drafting"],
    ["chat", "Small talk", "Greetings and chit-chat, with a short prompt and no screen reading. Pick a small fast model; anything that needs teaching is handed to the lesson model"],
  ];
  return (
    <motion.section variants={rise}>
      <h1>Models & routing</h1>
      <p className="lead">Every provider sits behind one adapter, so switching is a settings change. Names and prices live in one file: ~/Maven/models.json.</p>
      {modes.map(([k, label, hint]) => (
        <div className="field" key={k}>
          <label>
            {label} <span className="hint">{hint}</span>
          </label>
          <select value={s.routing[k]} onChange={(e) => save({ ...s, routing: { ...s.routing, [k]: e.target.value } })}>
            {Object.entries(cfg.models).map(([id, m]) => (
              <option key={id} value={id}>
                {m.label} — ${m.input} in / ${m.output} out per 1M
              </option>
            ))}
          </select>
        </div>
      ))}
      <Switch on={s.web_search !== false} onChange={(v) => save({ ...s, web_search: v })}>
        Search the web when a question needs fresh facts (OpenRouter models; about 1–2¢ for an answer that searches, nothing for one that doesn't). Sources show as links under the lesson
      </Switch>
      <Switch on={s.gemini_free_tier} onChange={(v) => save({ ...s, gemini_free_tier: v })}>
        Use the Gemini free tier as the over-budget fallback (Google uses free-tier content to improve its products)
      </Switch>
      <div className="row gap">
        <button className="ghost" onClick={() => void api.openPath("models")}>
          Open models.json
        </button>
        <button className="ghost" onClick={() => void api.openPath("prompts")}>
          Open prompt templates
        </button>
      </div>
      <p className="hint">Tip: run the benchmark under Usage to pick the fastest Quick model from your own connection.</p>
    </motion.section>
  );
}

// ---------------------------------------------------------------- Voice

function VoiceTab({ s, save }: { s: Settings; save: (s: Settings) => void }) {
  const [voices, setVoices] = useState<Voice[]>([]);
  const [pairs, setPairs] = useState<[string, string][]>(Object.entries(s.pronunciations));
  useEffect(() => void api.native<Voice[]>("voices").then(setVoices), []);
  const english = useMemo(() => {
    const rank = (q: string) => (q === "natural" ? -1 : q === "premium" ? 0 : q === "enhanced" ? 1 : 2);
    return voices.filter((v) => v.lang.startsWith("en")).sort((a, b) => rank(a.quality) - rank(b.quality) || a.name.localeCompare(b.name));
  }, [voices]);
  const hasNatural = english.some((v) => v.quality === "natural");
  const hasVoxi = english.some((v) => v.id === "kokoro:voxi");
  const hasGood = english.some((v) => v.quality !== "default");
  const preview = () =>
    void api.native("speak", {
      uid: "preview",
      text: "Here, a race condition means two requests arrive at almost the same moment, and both get through.",
      rate: s.speed,
      tone: "friendly",
      voice: s.voice || undefined,
    });
  return (
    <motion.section variants={rise}>
      <h1>Voice</h1>
      <p className="lead">
        {hasNatural
          ? hasVoxi
            ? "Natural voices run on your Mac's GPU (Kokoro): human-sounding, free, private, no network. Voxi changes its mood with each line: curious, excited, calm."
            : "Natural voices run on your Mac's GPU (Kokoro): human-sounding, free, private, no network."
          : "Lessons are spoken on your Mac with the built-in speech engine: free, private, and no network delay."}
      </p>
      <motion.div variants={rise} className="field">
        <label>Voice</label>
        <div className="row">
          <select value={s.voice} onChange={(e) => save({ ...s, voice: e.target.value })}>
            <option value="">{hasNatural ? `Automatic (Natural · ${hasVoxi ? "Voxi" : "Heart"})` : "Automatic (best installed English voice)"}</option>
            {english.map((v) => (
              <option key={v.id} value={v.id}>
                {v.quality === "natural" ? `Natural · ${v.name} · ${v.lang}` : `${v.name} · ${v.lang}${v.quality !== "default" ? ` · ${v.quality}` : ""}`}
              </option>
            ))}
          </select>
          <button onClick={preview}>
            <Play size={14} fill="currentColor" /> Preview
          </button>
          <button className="ghost" onClick={() => void api.native("stopSpeech")}>
            <Square size={13} fill="currentColor" /> Stop
          </button>
        </div>
        {!hasNatural && !hasGood && (
          <p className="warn">
            No Premium/Enhanced English voice installed yet — the default one sounds flat.{" "}
            <button className="link" onClick={() => void api.openUrl("x-apple.systempreferences:com.apple.preference.universalaccess?SpokenContent")}>
              Download one in Spoken Content → Manage Voices
            </button>
          </p>
        )}
      </motion.div>
      <motion.div variants={rise} className="field">
        <label>Speed · {s.speed.toFixed(2)}×</label>
        <input type="range" min={0.8} max={1.5} step={0.05} value={s.speed} onChange={(e) => save({ ...s, speed: Number(e.target.value) })} />
      </motion.div>
      <Switch on={s.quiet} onChange={(v) => save({ ...s, quiet: v })}>
        Quiet mode — captions on the board instead of audio (library, class, shared rooms)
      </Switch>
      <h2>Pronunciation dictionary</h2>
      <p className="hint">Fixes how jargon is spoken. The board still shows the real spelling.</p>
      {pairs.map(([k, v], i) => (
        <div className="row pron" key={i}>
          <input value={k} placeholder="Written" onChange={(e) => setPairs(pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))} />
          <ArrowRight size={14} className="muted" />
          <input value={v} placeholder="Spoken" onChange={(e) => setPairs(pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)))} />
          <button className="ghost icon-only" title="Remove" onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>
            <X size={14} />
          </button>
        </div>
      ))}
      <div className="row gap">
        <button className="ghost" onClick={() => setPairs([...pairs, ["", ""]])}>
          <Plus size={14} /> Add word
        </button>
        <button onClick={() => save({ ...s, pronunciations: Object.fromEntries(pairs.filter(([k, v]) => k.trim() && v.trim())) })}>Save dictionary</button>
      </div>
    </motion.section>
  );
}

// ---------------------------------------------------------------- General

function General({ s, save }: { s: Settings; save: (s: Settings) => void }) {
  const [hk, setHk] = useState(s.hotkey);
  const [deny, setDeny] = useState(s.denylist.join("\n"));
  const [cap, setCap] = useState(String(s.monthly_cap));
  const [notes, setNotes] = useState(s.notes_dir);
  return (
    <motion.section variants={rise}>
      <h1>General</h1>
      <motion.div variants={rise} className="field">
        <label>
          Hotkey <span className="hint">e.g. Alt+Space, Control+Alt+E, Super+Shift+L</span>
        </label>
        <div className="row">
          <input value={hk} onChange={(e) => setHk(e.target.value)} />
          <button onClick={() => save({ ...s, hotkey: hk.trim() })}>Apply</button>
          <span className="hint">current: {hotkeyLabel(s.hotkey)}</span>
        </div>
        <p className="hint">⌥Space can clash with launchers (Raycast, Alfred, ChatGPT). If it does, pick another here.</p>
      </motion.div>
      <motion.div variants={rise} className="field">
        <label>Monthly spend cap (USD)</label>
        <div className="row">
          <input type="number" min={0} step={0.5} value={cap} onChange={(e) => setCap(e.target.value)} />
          <button onClick={() => save({ ...s, monthly_cap: Math.max(0, Number(cap) || 0) })}>Apply</button>
        </div>
        <p className="hint">At 90% everything switches to the cheapest model; at 100% Maven stops and says so. 0 = no cap.</p>
      </motion.div>
      <motion.div variants={rise} className="field">
        <label>
          Notes folder <span className="hint">empty = ~/Maven/notes · can be an Obsidian vault folder</span>
        </label>
        <div className="row">
          <input value={notes} placeholder="~/Maven/notes" onChange={(e) => setNotes(e.target.value)} />
          <button onClick={() => save({ ...s, notes_dir: notes.trim() })}>Apply</button>
          <button className="ghost" onClick={() => void api.openPath("notes")}>
            Open
          </button>
        </div>
      </motion.div>
      <motion.div variants={rise} className="field">
        <label>
          App denylist <span className="hint">one app per line; the hotkey does nothing in these</span>
        </label>
        <textarea rows={4} value={deny} onChange={(e) => setDeny(e.target.value)} />
        <button onClick={() => save({ ...s, denylist: deny.split("\n").map((x) => x.trim()).filter(Boolean) })}>Save denylist</button>
      </motion.div>
      <Switch on={s.annotations} onChange={(v) => save({ ...s, annotations: v })}>
        Screen marks — Maven highlights, circles, writes notes and sticks notes on your screen, and they stay on the words as you scroll
      </Switch>
      <Switch on={s.screen_vision ?? true} onChange={(v) => save({ ...s, screen_vision: v })}>
        Look at pictures on screen — when a page has diagrams or charts, a small picture of it goes with your question so Maven can mark inside them
      </Switch>
      <motion.div variants={rise} className="field">
        <label>
          Control + Option <span className="hint">{hotkeyLabel(s.hotkey)} always explains selected text</span>
        </label>
        <select value={s.capture_mode} onChange={(e) => save({ ...s, capture_mode: e.target.value as Settings["capture_mode"] })}>
          <option value="lasso">Circle anything on screen (lasso)</option>
          <option value="text">Explain the selected text</option>
        </select>
      </motion.div>
      <Switch on={s.lasso} onChange={(v) => save({ ...s, lasso: v })}>
        Control + Option is on
      </Switch>
      <Switch on={s.listen} onChange={(v) => save({ ...s, listen: v })}>
        Listen after selecting or circling, so you can say which part you want (on your Mac; silence explains the whole thing)
      </Switch>
      <Switch on={s.voice_input !== false} onChange={(v) => save({ ...s, voice_input: v })}>
        Talk instead of typing — question and answer boxes start listening by themselves (typing still works)
      </Switch>
      <motion.div variants={rise} className="field">
        <label>Words Maven should hear correctly</label>
        <span className="hint">
          Terms like IDOR or SameSite, and fixes such as "i door =&gt; IDOR". Maven also learns terms from your profile, recent topics and the page you're
          reading.
        </span>
        <button className="ghost" onClick={() => void api.openPath("voice-words")}>
          Edit voice words
        </button>
      </motion.div>
      <Switch on={s.barge_in !== false} onChange={(v) => save({ ...s, barge_in: v })}>
        Interrupt by talking (with headphones) — say something while Maven speaks and it stops to listen. On speakers it would hear itself, so use Control + Option to interrupt instead
      </Switch>
      <motion.div variants={rise} className="field">
        <label>Your cursor while circling</label>
        <div className="swatches">
          {CURSOR_COLORS.map(([name, c]) => {
            const on = (s.cursor_color || CURSOR_COLORS[0][1]).toLowerCase() === c.toLowerCase();
            return (
              <button key={c} type="button" className={`swatch ${on ? "on" : ""}`} title={name} onClick={() => save({ ...s, cursor_color: c })}>
                {on && <motion.span layoutId="swatch-ring" className="swatch-ring" transition={SPRING} />}
                <CursorArrow color={c} />
              </button>
            );
          })}
        </div>
        <span className="hint">Control + Option turns your pointer into this arrow so you can see exactly where you are circling.</span>
      </motion.div>
      <Switch on={s.launch_at_login} onChange={(v) => save({ ...s, launch_at_login: v })}>
        Launch Maven at login
      </Switch>
      <motion.div variants={rise} className="field">
        <label>
          Appearance <span className="hint">for this window; the board is always a white whiteboard</span>
        </label>
        <select value={s.theme} onChange={(e) => save({ ...s, theme: e.target.value as Settings["theme"] })}>
          <option value="auto">Match macOS</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </motion.div>
    </motion.section>
  );
}

// ---------------------------------------------------------------- Usage + benchmark

function Usage({ s, save }: { s: Settings; save: (s: Settings) => void }) {
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [cfg, setCfg] = useState<ModelsConfig | null>(null);
  const [bench, setBench] = useState<Awaited<ReturnType<typeof api.benchmark>> | null>(null);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    void api.usageRows().then(setRows);
    void api.getModels().then(setCfg);
  }, []);
  const now = new Date();
  const month = rows.filter((r) => {
    const d = new Date(r.ts);
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
  });
  const spend = month.reduce((a, r) => a + r.cost, 0);
  const pct = s.monthly_cap > 0 ? Math.min(100, (spend / s.monthly_cap) * 100) : 0;
  const byModel = new Map<string, { n: number; cost: number; ttft: number[]; cached: number; input: number }>();
  for (const r of month) {
    const m = byModel.get(r.model) ?? { n: 0, cost: 0, ttft: [], cached: 0, input: 0 };
    m.n++;
    m.cost += r.cost;
    if (r.ttft_ms) m.ttft.push(r.ttft_ms);
    m.cached += r.cache_read;
    m.input += r.input + r.cache_read;
    byModel.set(r.model, m);
  }
  const lessons = month.filter((r) => ["quick", "deeper", "expert", "question"].includes(r.mode));
  const med = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)] : 0);
  return (
    <motion.section variants={rise}>
      <h1>Usage</h1>
      <div className="spend">
        <div className="big">${spend.toFixed(3)}</div>
        <div className="hint">
          this month of ${s.monthly_cap.toFixed(2)} · {lessons.length} lessons · median first step {med(lessons.map((r) => r.ttft_ms).filter(Boolean))} ms
        </div>
        <div className="bar">
          <div style={{ width: `${pct}%`, background: pct >= 90 ? "var(--red)" : "var(--accent)" }} />
        </div>
      </div>
      <table className="tbl">
        <thead>
          <tr>
            <th>Model</th>
            <th>Calls</th>
            <th>Cost</th>
            <th>Median first step</th>
            <th>Cache hits</th>
          </tr>
        </thead>
        <tbody>
          {[...byModel.entries()].map(([k, m]) => (
            <tr key={k}>
              <td>{cfg?.models[k]?.label ?? k}</td>
              <td>{m.n}</td>
              <td>${m.cost.toFixed(4)}</td>
              <td>{med(m.ttft) || "–"} ms</td>
              <td>{m.input ? Math.round((m.cached / m.input) * 100) : 0}%</td>
            </tr>
          ))}
          {!byModel.size && (
            <tr>
              <td colSpan={5} className="hint">
                No calls yet this month.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      <p className="hint">The usage log (~/Maven/usage.jsonl) holds time, model, token counts, cost and latency — never any text. Kept for 90 days.</p>

      <h2>Benchmark from your connection</h2>
      <p className="hint">Times the first token (3 runs, median) for every model you have a key for. Costs a fraction of a cent.</p>
      <button
        disabled={running}
        onClick={async () => {
          setRunning(true);
          try {
            setBench(await api.benchmark());
          } finally {
            setRunning(false);
            void api.usageRows().then(setRows);
          }
        }}
      >
        {running ? "Running…" : "Run benchmark"}
      </button>
      {bench && (
        <table className="tbl">
          <thead>
            <tr>
              <th>Model</th>
              <th>First token</th>
              <th>Full reply</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {[...bench]
              .sort((a, b) => (a.ttft_ms ?? 1e9) - (b.ttft_ms ?? 1e9))
              .map((b) => (
                <tr key={b.key}>
                  <td>{b.label}</td>
                  <td>{b.error ? <span className="bad">{b.error.slice(0, 80)}</span> : `${b.ttft_ms} ms`}</td>
                  <td>{b.total_ms ? `${b.total_ms} ms` : "–"}</td>
                  <td>
                    {!b.error &&
                      (s.routing.quick === b.key ? (
                        <span className="badge ok">Quick</span>
                      ) : (
                        <button className="ghost" onClick={() => save({ ...s, routing: { ...s.routing, quick: b.key, question: b.key } })}>
                          Use for Quick
                        </button>
                      ))}
                  </td>
                </tr>
              ))}
            {!bench.length && (
              <tr>
                <td colSpan={4} className="hint">
                  Add an API key first.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </motion.section>
  );
}

// ---------------------------------------------------------------- Profile

function Profile() {
  const [me, setMe] = useState("");
  const [ex, setEx] = useState("");
  const [kn, setKn] = useState<{ term: string; date: string; summary: string; tags: string[] }[]>([]);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    void api.readFile("me.md").then(setMe);
    void api.readFile("examples.md").then(setEx);
    void api.readFile("knowledge.jsonl").then((t) =>
      setKn(
        t
          .split("\n")
          .filter(Boolean)
          .map((l) => {
            try {
              return JSON.parse(l);
            } catch {
              return null;
            }
          })
          .filter(Boolean)
          .reverse(),
      ),
    );
  }, []);
  const write = async (name: string, body: string) => {
    await api.writeFile(name, body);
    setMsg(`${name} saved`);
    setTimeout(() => setMsg(""), 1500);
  };
  return (
    <motion.section variants={rise}>
      <h1>Profile & memory</h1>
      <p className="lead">Three plain files in ~/Maven, sent as context on every call (cached). Edit them here or in any editor.</p>
      <motion.div variants={rise} className="field">
        <label>
          me.md <span className="hint">who you are and how you like explanations</span>
        </label>
        <textarea rows={11} className="mono" value={me} placeholder="Empty — run the onboarding interview (Setup) or write it here." onChange={(e) => setMe(e.target.value)} />
        <div className="row gap">
          <button onClick={() => void write("me.md", me)}>Save me.md</button>
          <button className="ghost" onClick={() => void api.startInterview()}>
            Re-run interview
          </button>
        </div>
      </motion.div>
      <motion.div variants={rise} className="field">
        <label>
          examples.md <span className="hint">2–3 lessons you loved — “Keep as example” adds to it</span>
        </label>
        <textarea rows={8} className="mono" value={ex} onChange={(e) => setEx(e.target.value)} />
        <button onClick={() => void write("examples.md", ex)}>Save examples.md</button>
      </motion.div>
      {msg && <p className="ok">{msg}</p>}
      <h2>Kept terms ({kn.length})</h2>
      <div className="kn">
        {kn.map((k, i) => (
          <div key={i}>
            <b>{k.term}</b> <span className="hint">{k.date}</span>
            <div>{k.summary}</div>
            {k.tags?.length ? <div className="hint">{k.tags.map((t) => `#${t}`).join(" ")}</div> : null}
          </div>
        ))}
        {!kn.length && <p className="hint">Nothing kept yet. Press Keep on a lesson you want to remember.</p>}
      </div>
      <button className="ghost" onClick={() => void api.openPath("root")}>
        Open ~/Maven
      </button>
    </motion.section>
  );
}

const CURSOR_COLORS: [string, string][] = [
  ["Red", "#F24822"],
  ["Orange", "#FFA629"],
  ["Yellow", "#FFCD29"],
  ["Green", "#14AE5C"],
  ["Blue", "#0D99FF"],
  ["Purple", "#9747FF"],
  ["Pink", "#FF24BD"],
  ["Black", "#1E1E1E"],
];

/** The pointer Maven draws while circling: a rounded Figma-style arrow with a white edge. */
function CursorArrow({ color }: { color: string }) {
  return (
    <svg width="22" height="24" viewBox="0 0 22 24" aria-hidden style={{ overflow: "visible" }}>
      <path d="M3 2.5 L16.5 14 L8.2 14.2 L3 19.5 Z" fill="#fff" stroke="#fff" strokeWidth="5" strokeLinejoin="round" />
      <path d="M3 2.5 L16.5 14 L8.2 14.2 L3 19.5 Z" fill={color} stroke={color} strokeWidth="2.4" strokeLinejoin="round" />
    </svg>
  );
}

function Switch({ on, onChange, children }: { on: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <motion.label variants={rise} className="switch-row" whileTap={{ scale: 0.99 }}>
      <button type="button" role="switch" aria-checked={on} className={`switch ${on ? "on" : ""}`} onClick={() => onChange(!on)}>
        <motion.span className="knob" layout transition={SPRING} />
      </button>
      <span onClick={() => onChange(!on)}>{children}</span>
    </motion.label>
  );
}

