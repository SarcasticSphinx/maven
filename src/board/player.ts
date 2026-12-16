// The lesson player: a queue of steps where each step's AUDIO START triggers
// its board drawing and screen marks. Timing is never guessed while speaking:
// macOS tells us (via the helper) the moment each utterance begins.

import { api, pronounce, type Step } from "../lib/api";

type NativeEvent = { event: string; uid?: string };

export type PlayerHooks = {
  apply: (index: number, step: Step) => void; // draw board items + screen marks
  caption: (text: string) => void;
  finished: () => void;
  change: () => void;
  /** A check-in step finished speaking: playback is held for the learner's reply. */
  checkin?: (index: number) => void;
};

export class Player {
  private gen: number;
  steps: Step[] = [];
  private applied = new Set<number>();
  current = -1; // index whose audio most recently started
  private ended = -1;
  private streamDone = false;
  paused = false;
  speaking = false;
  quiet = false;
  speed = 1;
  voice = "";
  dict: Record<string, string> = {};
  private quietTimer: number | undefined;
  private quietWaiting = false;
  private finishedFired = false;
  /** Set aside for a question asked in the middle (see suspend()): steps still arrive, nothing plays. */
  suspended = false;
  private resumeFrom = 0;

  /** genBase: where this player's utterance ids start, so two players never share one. */
  constructor(private hooks: PlayerHooks, genBase = 0) {
    this.gen = genBase;
  }

  /** New lesson (or a new answer appended to the board). */
  reset() {
    this.gen++;
    this.steps = [];
    this.applied.clear();
    this.current = -1;
    this.ended = -1;
    this.streamDone = false;
    this.paused = false;
    this.speaking = false;
    this.finishedFired = false;
    this.quietWaiting = false;
    this.suspended = false;
    window.clearTimeout(this.quietTimer);
    void api.native("stopSpeech");
    this.hooks.change();
  }

  /**
   * The learner cut in with a question: stop talking where we are (the step
   * being spoken will be said again from its start), keep everything drawn,
   * and keep collecting the steps that are still arriving.
   */
  suspend() {
    if (this.suspended || this.finishedFired) return;
    this.suspended = true;
    const mid = this.current >= 0 && this.ended < this.current;
    this.resumeFrom = Math.max(0, mid ? this.current : this.current + 1);
    this.gen++;
    window.clearTimeout(this.quietTimer);
    this.quietWaiting = false;
    this.paused = false;
    this.speaking = false;
    void api.native("stopSpeech");
    this.hooks.change();
  }

  /** Carry on after suspend(), from the step that was interrupted. */
  unsuspend() {
    if (!this.suspended) return;
    this.suspended = false;
    this.paused = false;
    const from = this.resumeFrom;
    this.gen++;
    this.current = from - 1;
    this.ended = from - 1;
    if (from >= this.steps.length) {
      // Nothing left to say (or it hasn't arrived yet): the next step plays as it comes.
      this.quietWaiting = this.quiet;
      this.checkFinished();
    } else if (this.quiet) this.runQuiet(from);
    else {
      for (let i = from; i < this.steps.length; i++) {
        if (this.steps[i].say?.trim()) this.speak(i);
        else if (i === from) this.start(i);
      }
    }
    this.hooks.change();
  }

  /** The learner moved on: this lesson won't carry on (nothing more is spoken). */
  finishNow() {
    this.suspended = false;
    this.finishedFired = true;
    this.speaking = false;
    this.paused = false;
    this.gen++;
    window.clearTimeout(this.quietTimer);
    this.hooks.change();
  }

  /** What has been taught so far: the steps up to and including the one being spoken. */
  spokenSoFar() {
    return this.steps.slice(0, Math.max(0, this.current + 1));
  }

  stop() {
    this.gen++;
    window.clearTimeout(this.quietTimer);
    this.speaking = false;
    void api.native("stopSpeech");
    this.hooks.change();
  }

  push(step: Step) {
    this.steps.push(step);
    const i = this.steps.length - 1;
    if (this.suspended) return;
    if (this.quiet) {
      if (this.quietWaiting && !this.paused) this.runQuiet(i);
      else if (i === 0 && !this.paused) this.runQuiet(0);
      return;
    }
    if (!step.say?.trim()) {
      // A silent step (board only) plays as soon as the step before it started.
      if (i === 0 || this.current >= i - 1) this.start(i);
      return;
    }
    this.speak(i);
  }

  done() {
    this.streamDone = true;
    this.checkFinished();
  }

  private uid(i: number) {
    return `${this.gen}:${i}`;
  }

  private speak(i: number) {
    const step = this.steps[i];
    const text = pronounce(step.say ?? "", this.dict);
    // The lesson directs delivery: livelier for excitement, slower and weightier
    // for warnings and key points, on top of your speed setting. The natural
    // Voxi voice also takes the tone itself and speaks in that mood.
    const rate = this.speed * toneRate(step.tone);
    void api.native("speak", { uid: this.uid(i), text, rate, tone: step.tone, voice: this.voice || undefined });
  }

  private start(i: number) {
    this.current = Math.max(this.current, i);
    if (!this.applied.has(i)) {
      this.applied.add(i);
      this.hooks.apply(i, this.steps[i]);
    }
    // A silent step (the drawing of a step whose words are already playing) keeps the caption.
    if (this.steps[i].say?.trim() || i === 0) this.hooks.caption(this.steps[i].say ?? "");
    // Following silent steps ride along with this one.
    let j = i + 1;
    while (j < this.steps.length && !this.steps[j].say?.trim()) {
      if (!this.applied.has(j)) {
        this.applied.add(j);
        this.hooks.apply(j, this.steps[j]);
      }
      this.current = j;
      this.ended = j;
      j++;
    }
    this.hooks.change();
  }

  onNative(ev: NativeEvent) {
    if (!ev.uid) return;
    const [g, idx] = ev.uid.split(":").map(Number);
    if (g !== this.gen) return;
    if (ev.event === "speech_start") {
      this.speaking = true;
      this.start(idx);
    } else if (ev.event === "speech_end") {
      this.ended = Math.max(this.ended, idx);
      if (this.steps[idx]?.checkin && idx < this.steps.length - 1 && !this.paused) {
        // "Make sense so far?": hold the rest until they answer (or stay quiet).
        this.hold();
        this.hooks.checkin?.(idx);
      }
      if (idx >= this.steps.length - 1) this.speaking = false;
      this.checkFinished();
      this.hooks.change();
    }
  }

  private checkFinished() {
    if (this.finishedFired || !this.streamDone || this.suspended) return;
    const last = this.steps.length - 1;
    if (last < 0 || (this.ended >= last && this.current >= last)) {
      this.finishedFired = true;
      this.speaking = false;
      this.hooks.change();
      this.hooks.finished();
    }
  }

  // ------------------------------------------------ quiet mode (captions, no audio)

  private runQuiet(i: number) {
    this.quietWaiting = false;
    if (i >= this.steps.length) {
      this.quietWaiting = true;
      this.checkFinished();
      return;
    }
    this.start(i);
    const words = (this.steps[i].say ?? "").split(/\s+/).filter(Boolean).length;
    const ms = Math.max(1400, (words / 2.6) * 1000) / this.speed;
    window.clearTimeout(this.quietTimer);
    this.quietTimer = window.setTimeout(() => {
      this.ended = i;
      if (i + 1 < this.steps.length) this.runQuiet(i + 1);
      else {
        this.quietWaiting = true;
        this.checkFinished();
      }
    }, ms);
  }

  // ------------------------------------------------ controls

  /** Pause for the learner (they started talking, or a check-in). */
  hold() {
    if (this.paused || this.finishedFired || this.quiet) return;
    this.paused = true;
    void api.native("pauseSpeech");
    this.hooks.change();
  }

  /** Carry on after hold(). */
  resume() {
    if (!this.paused) return;
    this.paused = false;
    void api.native("resumeSpeech");
    this.hooks.change();
  }

  togglePause() {
    if (this.finishedFired) return;
    this.paused = !this.paused;
    if (this.quiet) {
      if (this.paused) window.clearTimeout(this.quietTimer);
      else this.runQuiet(Math.max(0, this.current + (this.ended >= this.current ? 1 : 0)));
    } else {
      void api.native(this.paused ? "pauseSpeech" : "resumeSpeech");
    }
    this.hooks.change();
  }

  /** ← : replay the step that is (or was last) playing, then carry on. */
  replay() {
    const from = Math.max(0, this.current);
    this.gen++;
    window.clearTimeout(this.quietTimer);
    void api.native("stopSpeech");
    this.paused = false;
    this.finishedFired = false;
    this.ended = from - 1;
    this.current = from - 1;
    if (this.quiet) {
      this.runQuiet(from);
    } else {
      for (let i = from; i < this.steps.length; i++) if (this.steps[i].say?.trim()) this.speak(i);
    }
    this.hooks.change();
  }

  setQuiet(q: boolean) {
    if (q === this.quiet) return;
    this.quiet = q;
    if (this.steps.length && !this.finishedFired) {
      // Carry on from the next unplayed step in the new mode.
      const from = Math.max(0, this.ended + 1);
      this.gen++;
      void api.native("stopSpeech");
      window.clearTimeout(this.quietTimer);
      if (q) this.runQuiet(from);
      else for (let i = from; i < this.steps.length; i++) if (this.steps[i].say?.trim()) this.speak(i);
    }
    this.hooks.change();
  }

  get finishedPlaying() {
    return this.finishedFired;
  }

  /**
   * Waiting on the model: some of the answer has come in, everything received
   * so far has been said (or the first line's voice isn't ready yet), and more
   * is still on its way. Not while paused or set aside for a question.
   */
  get waiting() {
    if (!this.steps.length || this.finishedFired || this.suspended || this.paused || this.speaking) return false;
    if (this.quiet) return this.quietWaiting && !this.streamDone;
    return this.ended >= this.current && (!this.streamDone || this.current < 0);
  }
}

/** Speaking pace for each tone the lesson can ask for (1 = your normal speed). */
const TONE_RATE: Record<string, number> = {
  excited: 1.08,
  energetic: 1.08,
  playful: 1.05,
  quick: 1.1,
  curious: 1.0,
  friendly: 1.0,
  reveal: 0.95,
  serious: 0.93,
  warning: 0.9,
  calm: 0.94,
  gentle: 0.94,
  emphatic: 0.92,
  recap: 0.97,
};
export function toneRate(tone?: string) {
  if (!tone) return 1;
  const t = tone.toLowerCase();
  const key = Object.keys(TONE_RATE).find((k) => t.includes(k));
  return key ? TONE_RATE[key] : 1;
}
