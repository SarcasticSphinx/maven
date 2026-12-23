// Voice input for Maven's text boxes, on by default (Settings → "Talk instead of typing").
//
// Uses the helper's on-device speech recogniser (the same one that listens
// after you select something). What you say is never shown on screen: the
// box only says it heard you (`got`); when you pause, what you said is sent. Typing in the box stops listening, so
// the keyboard always still works. Maven never listens while it is speaking
// (callers start it after speech ends), so it can't hear itself.
//
// Hold to talk: started with `hold`, no pause ends it; `release()` (the hotkey
// was let go) sends what was said, or, after a quick tap with nothing said,
// carries on hands-free.

import { useEffect, useRef, useState } from "react";
import { api, on } from "./api";

type Target = { set?: (text: string) => void; done: (text: string) => void; quiet?: () => void; wait?: number; hold?: boolean };

/** A pause this long ends what you're saying (hands-free). The helper waits
 *  longer by itself when the words so far sound unfinished. Keep in step with
 *  PAUSE_S in src-tauri/src/lib.rs. */
export const PAUSE_S = 1.2;
/** Let go sooner than this with nothing said: a tap, keep listening hands-free. */
export const TAP_MS = 450;

let nextSid = 0;

export function useDictation(onError?: (msg: string) => void) {
  const [on_, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  // Something has been heard in this session (the words themselves are never shown).
  const [got, setGot] = useState(false);
  const target = useRef<Target | null>(null);
  // Each session has its own id; events from other sessions (Maven listening
  // after Control + Option, an older box) are never mistaken for ours.
  const sid = useRef("");
  const heard = useRef("");
  // The microphone is running for this session (a release before that waits for it).
  const live = useRef(false);
  const pendingRelease = useRef<number | null>(null);

  useEffect(() => {
    const sub = on<{ event: string; text?: string; level?: number; reason?: string; sid?: string }>("native", (ev) => {
      const t = target.current;
      if (!t || !ev.event.startsWith("listen_") || ev.sid !== sid.current) return;
      if (ev.event === "listen_partial") {
        heard.current = ev.text ?? "";
        setGot(!!heard.current.trim());
      }
      else if (ev.event === "listen_level") setLevel(ev.level ?? 0);
      else if (ev.event === "listen_end") {
        target.current = null;
        live.current = false;
        setOn(false);
        setLevel(0);
        setGot(false);
        const text = (ev.text ?? "").trim();
        const ended = ev.reason === "cancel" || ev.reason === "replaced"; // stopped, not finished
        if (text && !ended) t.done(text);
        else if (!text && !ended) t.quiet?.(); // nobody said anything
      }
    });
    return () => void sub.then((u) => u());
  }, []);

  function start(t: Target) {
    if (target.current) return;
    target.current = { ...t };
    const mine = `dict-${++nextSid}`;
    sid.current = mine;
    heard.current = "";
    live.current = false;
    pendingRelease.current = null;
    setGot(false);
    setOn(true);
    // Hands-free: up to 8 s to start talking, a short pause ends it. Held: until let go.
    api
      .native("listen", { quiet: t.wait ?? 8, pause: PAUSE_S, max: t.hold ? 120 : 60, hold: !!t.hold, sid: mine })
      .then(() => {
        if (sid.current !== mine || !target.current) return;
        live.current = true;
        // The key was let go while the microphone was starting.
        if (pendingRelease.current != null) release(pendingRelease.current);
      })
      .catch((e) => {
        if (sid.current !== mine) return;
        target.current = null;
        setOn(false);
        onError?.(String(e));
      });
  }

  /** The hotkey was let go after `held` ms (only matters for a held session). */
  function release(held: number) {
    const t = target.current;
    if (!t?.hold) return;
    if (!live.current) {
      pendingRelease.current = held;
      return;
    }
    t.hold = false;
    pendingRelease.current = null;
    const mine = sid.current;
    if (held < TAP_MS && !heard.current.trim()) {
      void api.native("listenUpdate", { sid: mine, hold: false, quiet: t.wait ?? 8, pause: PAUSE_S }).catch(() => {});
    } else {
      // A moment more for the last word, then send what was said.
      window.setTimeout(() => {
        if (sid.current === mine && target.current) void api.native("stopListen", { reason: "release", sid: mine }).catch(() => {});
      }, 250);
    }
  }

  function stop() {
    if (!target.current) return;
    target.current = null;
    live.current = false;
    setOn(false);
    setLevel(0);
    setGot(false);
    void api.native("stopListen", { reason: "cancel", sid: sid.current }).catch(() => {});
  }

  /** Held right now (push to talk), as opposed to hands-free. */
  const holding = () => !!target.current?.hold;

  return { listening: on_, level, got, start, stop, release, holding };
}
