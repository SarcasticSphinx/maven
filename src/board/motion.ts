// Motion on the board. A lesson never sends frames: it writes how a thing moves
// once ("x": "3*sin(a)") and says what to play ("play": {"to": 4}), and this
// clock runs it on the learner's own computer, at the screen's full frame rate,
// for nothing. Drawings with the same "play" share one clock, so a swinging
// pendulum and the dot on its graph always show the same moment.
//
// The timeline is always continuous: a movement that doesn't end where it
// began is held for a moment and glides back, it never jumps.

export type Play = {
  /** The name the formulas use for what is being played (t, or a slider's param). */
  name: string;
  from: number;
  to: number;
  /** How long one run takes on screen. */
  secs: number;
  then: "loop" | "bounce" | "stop";
  key: string;
};

export type Moment = {
  /** The played value now, between `from` and `to`. */
  v: number;
  /** The same as a share of the way, 0 to 1. */
  u: number;
  /** Gliding back to the start (nothing new is happening). */
  back: boolean;
  /** Runs finished so far. */
  lap: number;
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** What an item plays, or null when it stands still. `fallback`: its formulas move, but it doesn't say what to play. */
export function playOf(item: unknown, fallback = false): Play | null {
  const raw = (item as { play?: unknown } | null)?.play;
  if (raw === false || raw === null || (raw === undefined && !fallback)) return null;
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const name = typeof o.name === "string" && /^[A-Za-z_Α-Ωα-ω]\w*$/.test(o.name.trim()) ? o.name.trim() : "t";
  const from = num(o.from) ?? 0;
  const secsGiven = num(o.secs);
  let to = num(o.to) ?? num(raw) ?? from + (secsGiven && secsGiven > 0 ? secsGiven : 6);
  if (to === from) to = from + 1;
  // time runs in real seconds when that is watchable; anything else takes 4
  const natural = name === "t" && to > from && to - from >= 1 && to - from <= 20 ? to - from : name === "t" ? 6 : 4;
  const secs = Math.max(0.6, Math.min(60, secsGiven && secsGiven > 0 ? secsGiven : natural));
  const word = String(o.then ?? "loop").toLowerCase();
  const then = word === "bounce" || word === "stop" ? word : word === "once" ? "stop" : "loop";
  return { name, from, to, secs, then, key: `${name}|${from}|${to}|${secs}|${then}` };
}

const smooth = (k: number) => k * k * (3 - 2 * k);
/** A run that doesn't close on itself: how long its end is held, and how long it glides back. */
export const HOLD_MS = 700;
export const BACK_MS = 550;

/** Where a movement is after `ms` of playing. `closed`: it ends where it began, so runs follow on without a seam. */
export function momentAt(p: Play, ms: number, closed: boolean): Moment {
  const run = p.secs * 1000;
  const at = (u: number, back: boolean, lap: number): Moment => ({ v: p.from + (p.to - p.from) * u, u, back, lap });
  if (p.then === "stop") return at(Math.min(1, ms / run), false, ms >= run ? 1 : 0);
  if (p.then === "bounce") {
    const lap = Math.floor(ms / (2 * run));
    const x = (ms % (2 * run)) / run;
    // eases into each end, the way a hand would drag it
    return at(smooth(x <= 1 ? x : 2 - x), x > 1, lap);
  }
  if (closed) return at((ms % run) / run, false, Math.floor(ms / run));
  const whole = run + HOLD_MS + BACK_MS;
  const lap = Math.floor(ms / whole);
  const x = ms % whole;
  if (x <= run) return at(x / run, false, lap);
  if (x <= run + HOLD_MS) return at(1, false, lap);
  return at(1 - smooth((x - run - HOLD_MS) / BACK_MS), true, lap);
}

// ---------------------------------------------------------------- the frame loop (one for the whole window)

type Tick = (dt: number) => void;
const ticks = new Set<Tick>();
let raf = 0;
let last = 0;
let held = false;

function loop(now: number) {
  // a frame that comes late (the window was hidden, the machine was busy) moves things on by one frame, not by the gap
  const dt = last && now - last < 200 ? now - last : 16;
  last = now;
  for (const t of [...ticks]) t(dt);
  raf = ticks.size ? requestAnimationFrame(loop) : 0;
  if (!raf) last = 0;
}

/** Run `fn` every frame until the returned function is called. Costs nothing while nobody is listening. */
export function onFrame(fn: Tick): () => void {
  ticks.add(fn);
  if (!raf) raf = requestAnimationFrame(loop);
  return () => void ticks.delete(fn);
}

/** Maven paused (or carries on): every movement stands still with it. */
export function holdMotion(on: boolean) {
  held = on;
}

/** People who ask their computer for less motion start with a still picture and the play button. */
export const lessMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------------------------------------------------------------- clocks

/** A picture nobody touches rests after this long, so a board left open doesn't drain the battery. */
const REST_MS = 90_000;

type Sub = { fn: (m: Moment) => void; state?: () => void; closed: boolean; seen: boolean };

export class Clock {
  playing = false;
  slow = false;
  private ms = 0;
  private ran = 0;
  private begun = false;
  private touched = false;
  private subs = new Set<Sub>();
  private stop: (() => void) | null = null;
  constructor(readonly play: Play) {}

  private get closed() {
    for (const s of this.subs) if (!s.closed) return false;
    return true;
  }
  get now(): Moment {
    if (frozen !== null) return { v: this.play.from + (this.play.to - this.play.from) * frozen, u: frozen, back: false, lap: 0 };
    return momentAt(this.play, this.ms, this.closed);
  }
  add(s: Sub): () => void {
    this.subs.add(s);
    s.fn(this.now);
    this.wake();
    return () => {
      this.subs.delete(s);
      this.wake();
      if (!this.subs.size) clocks.delete(this.play.key);
    };
  }
  /** Something it moves came into view or left it. */
  see(s: Sub, on: boolean) {
    s.seen = on;
    this.wake();
  }
  /** The drawing is on the board: start, once, unless the learner already took over. */
  begin() {
    if (this.begun || this.touched) return;
    this.begun = true;
    if (!lessMotion()) this.set(true);
  }
  toggle() {
    this.touched = true;
    this.ran = 0;
    if (!this.playing && this.play.then === "stop" && this.ms >= this.play.secs * 1000) this.ms = 0;
    this.set(!this.playing);
  }
  /** Drag the movement to a share of the way through. */
  seek(u: number) {
    this.touched = true;
    this.ms = Math.max(0, Math.min(1, u)) * this.play.secs * 1000 * (this.play.then === "loop" ? 0.9999 : 1);
    if (this.play.then === "bounce") {
      // undo the easing, so the picture is where the handle is
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 30; i++) {
        const mid = (lo + hi) / 2;
        if (smooth(mid) < u) lo = mid;
        else hi = mid;
      }
      this.ms = lo * this.play.secs * 1000;
    }
    this.set(false);
    this.show();
  }
  pace(slow: boolean) {
    this.slow = slow;
    this.ran = 0;
    this.tell();
  }
  private set(on: boolean) {
    this.playing = on;
    this.wake();
    this.tell();
  }
  private tell() {
    for (const s of this.subs) s.state?.();
  }
  show() {
    const m = this.now;
    for (const s of this.subs) if (s.seen) s.fn(m);
  }
  private wake() {
    const want = this.playing && [...this.subs].some((s) => s.seen);
    if (want && !this.stop) this.stop = onFrame((dt) => this.tick(dt));
    else if (!want && this.stop) {
      this.stop();
      this.stop = null;
    }
  }
  private tick(dt: number) {
    if (held || frozen !== null) return;
    this.ms += this.slow ? dt / 4 : dt;
    this.ran += dt;
    this.show();
    const m = this.now;
    if (this.play.then === "stop" && m.u >= 1) this.set(false);
    else if (this.ran > REST_MS && m.u < 0.02 && !m.back) this.set(false);
  }
}

const clocks = new Map<string, Clock>();
export function clockFor(p: Play): Clock {
  let c = clocks.get(p.key);
  if (!c) clocks.set(p.key, (c = new Clock(p)));
  return c;
}

let frozen: number | null = null;
/** Tests only: stand every movement at one share of its way (null: carry on). */
export function freezeMotion(u: number | null) {
  frozen = u;
  for (const c of clocks.values()) c.show();
}
