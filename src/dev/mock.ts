// Dev-only: fakes the Tauri bridge so the board can be previewed in a normal
// browser (pnpm dev → http://localhost:1420/preview.html). Plays the spec's
// "race condition" sample lesson with timed fake speech events.
type Handler = (e: { event: string; payload: unknown }) => void;
const callbacks = new Map<number, Handler>();
const listeners = new Map<string, number[]>();
let nextId = 1;

const emit = (event: string, payload: unknown) =>
  (listeners.get(event) ?? []).forEach((id) => callbacks.get(id)?.({ event, payload }));

const settings = {
  hotkey: "Alt+Space", voice: "", speed: 1, quiet: false, pronunciations: {}, monthly_cap: 5, notes_dir: "",
  denylist: [], routing: { quick: "or-haiku", question: "or-haiku", deeper: "haiku", expert: "haiku-think", utility: "haiku", visualize: "haiku-think", chat: "or-nano" },
  annotations: true, theme: new URLSearchParams(location.search).get("theme") ?? "auto", gemini_free_tier: false,
  onboarded: true, last_learning_question: "", launch_at_login: false, lasso: true, capture_mode: "lasso", listen: true, voice_input: true, barge_in: true, cursor_color: "#F24822",
};

let speechQueue: string[] = [];
let speaking = false;
// Fake speech that pauses and resumes like the real voice (?speech=4000 sets how long a step talks).
const SPEECH_MS = Number(new URLSearchParams(location.search).get("speech") ?? 1400);
// How long a question about a clicked part takes to start answering (?answer=3000).
const ANSWER_MS = Number(new URLSearchParams(location.search).get("answer") ?? 50);
let speechTimer: ReturnType<typeof setTimeout> | 0 = 0;
let speechUid = "";
let speechEndsAt = 0;
let speechLeft = 0;
let speechPaused = false;
function endIn(ms: number) {
  speechEndsAt = performance.now() + ms;
  speechTimer = setTimeout(() => {
    speechTimer = 0;
    emit("native", { event: "speech_end", uid: speechUid });
    speaking = false;
    pump();
  }, ms);
}
function pump() {
  if (speaking || speechPaused || !speechQueue.length) return;
  speaking = true;
  speechUid = speechQueue.shift()!;
  emit("native", { event: "speech_start", uid: speechUid });
  endIn(SPEECH_MS);
}
function pauseSpeech() {
  if (speechPaused) return;
  speechPaused = true;
  if (speechTimer) {
    clearTimeout(speechTimer);
    speechTimer = 0;
    speechLeft = Math.max(0, speechEndsAt - performance.now());
  } else speechLeft = -1;
}
function resumeSpeech() {
  if (!speechPaused) return;
  speechPaused = false;
  if (speaking && speechLeft >= 0) endIn(speechLeft);
  else pump();
}

(window as any).__mavenEmitEvent = emit;
(window as any).__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "overlay-0" }, currentWebview: { windowLabel: "overlay-0", label: "overlay-0" } },
  transformCallback(cb: Handler) {
    const id = nextId++;
    callbacks.set(id, cb);
    return id;
  },
  unregisterCallback(id: number) { callbacks.delete(id); },
  async invoke(cmd: string, args: any) {
    if (cmd === "plugin:event|listen") {
      listeners.set(args.event, [...(listeners.get(args.event) ?? []), args.handler]);
      return args.handler;
    }
    if (cmd === "plugin:event|unlisten") return;
    if (cmd === "plugin:event|emit") { emit(args.event, args.payload); return; }
    if (cmd === "plugin:event|emit_to") { emit(args.event, args.payload); return; }
    if (cmd === "find_picture") {
      // A stand-in photo: a soft gradient with the query written on it.
      const q = String(args.query ?? "");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="560"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#1d3557"/><stop offset="1" stop-color="#457b9d"/></linearGradient></defs><rect width="800" height="560" fill="url(#g)"/><circle cx="560" cy="200" r="90" fill="#f1c453"/><text x="40" y="510" fill="#fff" font-size="40" font-family="sans-serif">${q}</text></svg>`;
      await new Promise((r) => setTimeout(r, 500));
      return { url: `data:image/svg+xml;base64,${btoa(svg)}`, width: 800, height: 560, page: `https://en.wikipedia.org/wiki/${encodeURIComponent(q.replace(/ /g, "_"))}`, title: `${q} – Wikipedia`, credit: "NASA/JPL · Public domain" };
    }
    if (cmd === "plugin:window|outer_position") return { x: 0, y: 0 };
    if (cmd === "plugin:window|scale_factor") return 1;
    if (cmd === "lasso_done") { (window as any).__lastLasso = args; (window as any).onLassoDone?.(args); return null; }
    if (cmd === "lasso_cancel") { (window as any).__lassoCancelled = true; return null; }
    if (cmd === "usage_rows") return [];
    if (cmd === "read_file") return "";
    if (cmd === "ext_status") return true;
    if (cmd === "island_info") return { has_notch: true, width: 208, height: 37.5 };
    if (cmd === "spend_status") return { spend: 0.42, cap: 5, downgrade: false, stopped: false };
    if (cmd === "key_status") return { openrouter: true };
    if (cmd === "get_models") return { providers: {}, max_tokens: {}, models: {
      "or-haiku": { provider: "openrouter", id: "x", label: "Claude Haiku 5.5 (OpenRouter)", input: 0.1, output: 0.5 },
      "or-sonnet": { provider: "openrouter", id: "y", label: "Claude Sonnet 5.5 (OpenRouter)", input: 2, output: 10 },
      "or-flash-lite": { provider: "openrouter", id: "z", label: "Gemini 2.5 Flash-Lite (OpenRouter)", input: 0.1, output: 0.4 } } };
    if (cmd === "save_settings") { Object.assign(settings, args.settings); emit("settings:changed", { ...settings }); return null; }
    if (cmd === "grow_board") {
      // The visual check (scripts/visual-check.mjs) grows the real browser window, like the app does.
      if ((window as any).__onGrowBoard) return (window as any).__onGrowBoard(args.width, args.height);
      const f = document.querySelector<HTMLElement>(".board-frame");
      if (f) { f.style.width = `${Math.min(innerWidth - 120, Math.max(f.offsetWidth, args.width))}px`; f.style.height = `${Math.min(innerHeight - 100, Math.max(f.offsetHeight, args.height))}px`; }
      return null;
    }
    if (cmd === "get_settings") return settings;
    if (cmd === "native_call") {
      if (args.cmd === "speak") { speechQueue.push(args.args.uid); pump(); }
      if (args.cmd === "stopSpeech") { speechQueue = []; }
      if (args.cmd === "pauseSpeech") pauseSpeech();
      if (args.cmd === "resumeSpeech") resumeSpeech();
      if (args.cmd === "listen" && !(window as any).__noAutoTalk) {
        // Pretend the learner asks a follow-up out loud.
        const w = window as any;
        // __said: what the learner says next (a list of growing partials), used once.
        // __sayNext: a queue of whole things to say, one per time Maven listens.
        const next: string | undefined = w.__sayNext?.shift();
        const said: string[] = next ? [next] : w.__said ?? ["why", "why is the", "why is the token", "why is the token secret?"];
        w.__said = undefined;
        const sid = args.args?.sid;
        w.__listenTimers = said.map((t, i) => setTimeout(() => emit("native", { event: "listen_partial", text: t, sid }), 700 + i * 380));
        w.__listenTimers.push(setTimeout(() => emit("native", { event: "listen_end", text: said[said.length - 1], reason: "pause", sid }), 700 + said.length * 380 + 900));
      }
      if (args.cmd === "stopListen") {
        ((window as any).__listenTimers ?? []).forEach(clearTimeout);
        emit("native", { event: "listen_end", text: "", reason: args.args?.reason ?? "cancel", sid: args.args?.sid });
      }
      if (args.cmd === "voices") return [
        { id: "kokoro:af_heart", name: "Heart — warm, clear (recommended)", lang: "en-US", quality: "natural" },
        { id: "kokoro:af_bella", name: "Bella — bright", lang: "en-US", quality: "natural" },
        { id: "kokoro:bm_george", name: "George", lang: "en-GB", quality: "natural" },
        { id: "com.apple.voice.compact.en-US.Samantha", name: "Samantha", lang: "en-US", quality: "default" }];
      return true;
    }
    if (cmd === "learning_check") return null;
    if (cmd === "notes_save_lesson") { (window as any).__savedLesson = args; return "Security/How CSRF rides on your session.maven"; }
    if (cmd === "notes_open") return null;
    // scripts/talk-check.mjs plays whole conversations: it stands in for the Rust side.
    if ((window as any).__core && (cmd === "start_lesson" || cmd === "ask_anew")) return (window as any).__core(cmd, args, emit);
    if (cmd === "start_lesson") {
      // A question asked mid-lesson: answered beside the lesson, on its own board.
      if (args.args?.aside) {
        const id = `A${Date.now()}`;
        const q = String(args.args?.question ?? "");
        (window as any).__lastAside = q;
        setTimeout(() => {
          emit("lesson:start", { id, aside: true, mode: "question", selection: "", model: "Claude Haiku 5.5" });
          const steps = [
            { say: "Good question. The token is a random secret the shop puts in its own form.", board: [{ type: "node", id: `${id}a`, label: "Shop form", color: "green" }, { type: "write", id: `${id}b`, text: "token = random, per session" }] },
            { say: "The attacker's page can't read it, so its forged request arrives without it.", board: [{ type: "box", id: `${id}c`, text: "Forged request", color: "red" }, { type: "arrow", from: `${id}c`, to: `${id}a`, text: "no token: rejected" }] },
            { say: "Back to where we were." },
          ];
          steps.forEach((step, index) => setTimeout(() => emit("lesson:step", { id, aside: true, index, step }), 150 + index * 150));
          setTimeout(() => emit("lesson:done", { id, aside: true, cost: 0.001, about: (window as any).__about ?? "lesson" }), 700);
        }, ANSWER_MS);
        return id;
      }
      // A click on a drawing: answer about that part (as the real model would), not the canned demo.
      const clicked = /I clicked "([^"]+)"/.exec(args.args?.question ?? "")?.[1];
      if (args.args?.mode === "question" && clicked) {
        const id = `Q${Date.now()}`;
        lessonId = id;
        setTimeout(() => {
          emit("lesson:start", { id, mode: "question", selection: clicked, model: "Claude Haiku 5.5" });
          const steps = [
            { say: `Here's ${clicked} up close.`, tone: "curious", board: [{ type: "icon", id: `${id}a`, icon: clicked, text: clicked, color: "violet" }, { type: "write", id: `${id}b`, text: `what ${clicked} does here` }] },
            { say: `And this is how ${clicked} connects to the rest.`, board: [{ type: "box", id: `${id}c`, text: "the rest of the scene", color: "gray" }, { type: "arrow", from: `${id}a`, to: `${id}c`, text: "talks to" }] },
          ];
          steps.forEach((step, index) => setTimeout(() => emit("lesson:step", { id, index, step }), 150 + index * 150));
          setTimeout(() => emit("lesson:done", { id, cost: 0.001, spend: 0.21, cap: 3 }), 600);
        }, ANSWER_MS);
        return id;
      }
      setTimeout(play, 50);
      return "L2";
    }
    return null;
  },
};

const STEPS = [
  { say: "CSRF means a forged request that rides on your logged-in session.", board: [{ type: "write", id: "t1", text: "CSRF = forged request, using your session", color: "blue" }] },
  { say: "An attacker's page hides a form or an image that points at a site you're logged in to.", board: [{ type: "box", id: "att", text: "Attacker posts", color: "red" }, { type: "box", id: "vic", text: "Victim browser", color: "blue" }, { type: "arrow", from: "att", to: "vic", text: "hidden form or img" }], screen: [{ type: "highlight", text: "automatically sends", color: "yellow" }] },
  { say: "Your browser sends the request and automatically attaches your session cookie, so the shop thinks it's you.", board: [{ type: "box", id: "shop", text: "Shop site (logged in)", shape: "cylinder", color: "green" }, { type: "arrow", from: "vic", to: "shop", text: "auto-sends session cookie" }] },
  { say: "The fix is a token the attacker's page can't read.", board: [{ type: "write", id: "fix", text: "fix: token attacker can't read", color: "green" }, { type: "underline", target: "fix" }, { type: "check", target: "shop" }] },
  // ?picture: a real photo on the board, its page joins the sources.
  ...(new URLSearchParams(location.search).has("picture")
    ? [{ say: "Here's what the real thing looks like.", board: [{ type: "image", id: "p1", query: "Voyager 1 spacecraft", text: "Voyager 1, launched 1977" }] }]
    : []),
];

let lessonId = "";
let stepIndex = 0;
// Dev-only: press the hotkey again mid-lesson (what you then say is __said, or the default question).
(window as unknown as { __interrupt: (selected?: string) => void }).__interrupt = (selected) => emit("board:interrupt", { held: false, selected });
// Dev-only hook for trying board layouts: __mavenStep({ say, board: [...] }) in the console.
(window as unknown as { __mavenStep: (step: unknown) => void }).__mavenStep = (step) =>
  emit("lesson:step", { id: lessonId, index: stepIndex++, step });

function listenThenPlay() {
  emit("board:listen", { state: "start" });
  const words = ["why", "why does", "why does the browser", "why does the browser send the cookie"];
  let t = 400;
  for (let i = 0; i < 26; i++) setTimeout(() => emit("native", { event: "listen_level", level: Math.abs(Math.sin(i / 2)) * 0.8 }), 300 + i * 80);
  words.forEach((w, i) => setTimeout(() => emit("native", { event: "listen_partial", text: w }), (t += 450)));
  setTimeout(() => {
    emit("board:listen", { state: "done", text: words[words.length - 1] });
    play();
  }, t + 1300);
}

function play() {
  const id = `L${Date.now()}`;
  lessonId = id;
  stepIndex = STEPS.length;
  emit("lesson:start", { id, mode: "quick", selection: "Cross-site request forgery", model: "Claude Haiku 5.5", source: "browser", title: "Cross-site request forgery" });
  setTimeout(() => emit("lesson:title", { id, title: "How CSRF rides on your session", domain: "security", level: "beginner" }), 200);
  STEPS.forEach((step, index) => setTimeout(() => emit("lesson:step", { id, index, step }), 400 + index * 250));
  // ?sources: the answer searched the web, so its pages show under the lesson.
  const sources = new URLSearchParams(location.search).has("sources")
    ? [
        { url: "https://owasp.org/www-community/attacks/csrf", title: "Cross Site Request Forgery (CSRF) | OWASP Foundation" },
        { url: "https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/CSRF", title: "Cross-site request forgery (CSRF) - MDN Web Docs" },
        { url: "https://www.rfc-editor.org/rfc/rfc6265bis", title: "Cookies: HTTP State Management Mechanism" },
      ]
    : undefined;
  setTimeout(() => emit("lesson:done", { id, cost: 0.0008, ttft_ms: 742, spend: 0.42, cap: 5, sources }), 400 + STEPS.length * 250);
}

setTimeout(() => {
  if ((window as any).__noAutoLesson) return;
  emit("board:open", { phase: "capturing", app: "Google Chrome" });
  setTimeout(() => emit("board:open", { phase: "context", selection: "Cross-site request forgery", app: "Google Chrome" }), 150);
  setTimeout(listenThenPlay, 500);
}, 300);
