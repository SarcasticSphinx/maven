// Onboarding interview: ~8 short questions asked out loud, answered by voice
// (Granola pastes into the focused box) or typing. The model drafts me.md only
// from these answers; you approve, edit or reject every line.

import { useEffect, useRef, useState } from "react";
import { api, hotkeyLabel, on, type Settings } from "../lib/api";
import { useDictation } from "../lib/dictation";

const QUESTIONS = [
  "What are you studying right now, and where?",
  "Which courses or topics are current for you this term?",
  "What do you already know well — things I should never explain from scratch?",
  "What do you want to get better at in the next few months?",
  "Are you building anything right now? What's your stack?",
  "Think of something that finally clicked for you. How was it explained?",
  "How long should a quick explanation be before you'd rather press Deeper?",
  "What annoys you most in AI answers?",
];

type Line = { section: string; text: string; keep: boolean };

export function Interview({ settings, onDone }: { settings: Settings | null; onDone: () => void }) {
  const [i, setI] = useState(0);
  const [answers, setAnswers] = useState<string[]>(QUESTIONS.map(() => ""));
  const [stage, setStage] = useState<"asking" | "drafting" | "review" | "saved" | "error">("asking");
  const [lines, setLines] = useState<Line[]>([]);
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const dict = useDictation();
  const asked = useRef("");

  const say = (text: string) => {
    dict.stop();
    asked.current = `iv:${Date.now()}`;
    void api.native("speak", { uid: asked.current, text, rate: settings?.speed ?? 1, voice: settings?.voice || undefined });
  };

  // After each question is read out, listen for the answer (talk instead of typing).
  const latest = useRef({ i, stage, next: async () => {} });
  useEffect(() => {
    const sub = on<{ event: string; uid?: string }>("native", (ev) => {
      const { i: k, stage: st } = latest.current;
      if (ev.event !== "speech_end" || ev.uid !== asked.current || st !== "asking" || settings?.voice_input === false) return;
      dict.start({
        set: (t) => setAnswers((all) => all.map((a, j) => (j === k ? t : a))),
        done: (t) => {
          setAnswers((all) => all.map((a, j) => (j === k ? t : a)));
          setTimeout(() => void latest.current.next(), 350);
        },
      });
    });
    return () => void sub.then((u) => u());
  }, []);

  useEffect(() => {
    if (stage !== "asking") return;
    void api.native("stopSpeech");
    say(i === 0 ? `Hi, I'm Maven. A few quick questions so I can explain things your way. ${QUESTIONS[0]}` : QUESTIONS[i]);
    setTimeout(() => box.current?.focus(), 50);
  }, [i, stage]);

  async function next() {
    dict.stop();
    if (i < QUESTIONS.length - 1) {
      setI(i + 1);
      return;
    }
    const qa = QUESTIONS.map((q, k) => ({ q, a: answers[k].trim() })).filter((x) => x.a);
    if (!qa.length) {
      setErr("Answer at least one question, or use the sample profile.");
      return;
    }
    setStage("drafting");
    void api.native("stopSpeech");
    say("Thanks. I'm drafting your profile now. Approve, edit or remove each line.");
    try {
      const draft = await api.interviewDraft(qa);
      setLines(draft.map((l) => ({ ...l, keep: true })));
      setStage("review");
    } catch (e) {
      setErr(String(e));
      setStage("error");
    }
  }

  async function save() {
    await api.saveProfile(lines.filter((l) => l.keep && l.text.trim()));
    setStage("saved");
    say(`Profile saved. Select any text and press ${hotkeyLabel(settings?.hotkey ?? "Alt+Space").replace("⌥", "option ")}.`);
  }

  latest.current = { i, stage, next };

  if (stage === "asking") {
    return (
      <div className="interview">
        <div className="progress">
          {QUESTIONS.map((_, k) => (
            <span key={k} className={k < i ? "done" : k === i ? "cur" : ""} />
          ))}
        </div>
        <div className="iq">{QUESTIONS[i]}</div>
        <textarea
          ref={box}
          value={answers[i]}
          className={dict.listening ? "listening" : ""}
          placeholder={dict.listening ? "Listening… just answer out loud" : "Say your answer, or type it  (Enter = next)"}
          onChange={(e) => {
            dict.stop();
            setAnswers(answers.map((a, k) => (k === i ? e.target.value : a)));
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void next();
            }
          }}
        />
        {err && <div className="error">{err}</div>}
        <div className="row">
          {i > 0 && (
            <button className="ghost" onClick={() => setI(i - 1)}>
              Back
            </button>
          )}
          <button className="ghost" onClick={() => say(QUESTIONS[i])}>
            Repeat
          </button>
          <span className="grow" />
          <button className="ghost" onClick={() => void next()}>
            Skip
          </button>
          <button onClick={() => void next()}>{i === QUESTIONS.length - 1 ? "Draft my profile" : "Next"}</button>
        </div>
        <button
          className="link small"
          onClick={() => {
            void api.native("stopSpeech");
            void api.useSampleProfile().then(onDone);
          }}
        >
          Skip the interview and use the sample profile from the spec
        </button>
      </div>
    );
  }

  if (stage === "drafting") {
    return (
      <div className="interview center-msg">
        <div className="thinking">
          <span />
          <span />
          <span />
        </div>
        <div className="hint">Drafting me.md from your answers…</div>
      </div>
    );
  }

  if (stage === "error") {
    return (
      <div className="interview">
        <div className="error">{err}</div>
        <div className="row">
          <button onClick={() => setStage("asking")}>Back to answers</button>
          <button className="ghost" onClick={() => void api.openSettings("keys")}>
            Check API keys
          </button>
        </div>
      </div>
    );
  }

  if (stage === "saved") {
    return (
      <div className="interview center-msg">
        <div className="big">Profile saved</div>
        <div className="hint">
          Select text anywhere and press <kbd>{hotkeyLabel(settings?.hotkey ?? "Alt+Space")}</kbd>. Edit me.md anytime in Settings → Profile.
        </div>
        <button onClick={onDone}>Done</button>
      </div>
    );
  }

  return (
    <div className="interview review">
      <div className="iq">Your profile — keep, edit or drop each line</div>
      <div className="lines">
        {lines.map((l, k) => (
          <div key={k} className={`line ${l.keep ? "" : "off"}`}>
            <input type="checkbox" checked={l.keep} onChange={(e) => setLines(lines.map((x, j) => (j === k ? { ...x, keep: e.target.checked } : x)))} />
            <span className="sec">{/explain/i.test(l.section) ? "how" : "me"}</span>
            <input className="txt" value={l.text} onChange={(e) => setLines(lines.map((x, j) => (j === k ? { ...x, text: e.target.value } : x)))} />
          </div>
        ))}
      </div>
      <div className="row">
        <button className="ghost" onClick={() => setStage("asking")}>
          Back
        </button>
        <span className="grow" />
        <button onClick={() => void save()}>Save me.md</button>
      </div>
    </div>
  );
}
