// Voice input for Maven's text boxes, on by default (Settings → "Talk instead of typing").
//
// Uses the helper's on-device speech recogniser (the same one that listens
// after you select something). Words appear in the box as you speak; when
// you pause, what you said is sent. Typing in the box stops listening, so
// the keyboard always still works. Maven never listens while it is speaking
// (callers start it after speech ends), so it can't hear itself.

import { useEffect, useRef, useState } from "react";
import { api, on } from "./api";

type Target = { set: (text: string) => void; done: (text: string) => void; quiet?: () => void; wait?: number };

let nextSid = 0;

export function useDictation(onError?: (msg: string) => void) {
  const [on_, setOn] = useState(false);
  const [level, setLevel] = useState(0);
  const target = useRef<Target | null>(null);
  // Each session has its own id; events from other sessions (Maven listening
  // after Control + Option, an older box) are never mistaken for ours.
  const sid = useRef("");

  useEffect(() => {
    const sub = on<{ event: string; text?: string; level?: number; reason?: string; sid?: string }>("native", (ev) => {
      const t = target.current;
      if (!t || !ev.event.startsWith("listen_") || ev.sid !== sid.current) return;
      if (ev.event === "listen_partial") t.set(ev.text ?? "");
      else if (ev.event === "listen_level") setLevel(ev.level ?? 0);
      else if (ev.event === "listen_end") {
        target.current = null;
        setOn(false);
        setLevel(0);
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
    target.current = t;
    sid.current = `dict-${++nextSid}`;
    setOn(true);
    // Up to 8 s to start talking, a 1.6 s pause ends it, 45 s at most.
    api.native("listen", { quiet: t.wait ?? 8, pause: 1.6, max: 45, sid: sid.current }).catch((e) => {
      target.current = null;
      setOn(false);
      onError?.(String(e));
    });
  }

  function stop() {
    if (!target.current) return;
    target.current = null;
    setOn(false);
    setLevel(0);
    void api.native("stopListen", { reason: "cancel", sid: sid.current }).catch(() => {});
  }

  return { listening: on_, level, start, stop };
}
