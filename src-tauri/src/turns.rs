//! The wait the learner feels: from their last word to Maven's first sound.
//!
//! usage.jsonl times the model call only. This follows a whole turn (they stop
//! talking, listening ends, the request goes out, the first text, the first
//! step, the first sound) and writes one line per answer to ~/Maven/turns.jsonl.
//! Every time is in ms after the last word they said (after the question was
//! sent, for a typed or tapped one). No words are written, only times.

use serde::Serialize;
use std::time::{Duration, Instant};

/// What they said belongs to a lesson that starts within this time.
const FRESH: Duration = Duration::from_secs(20);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    /// The request went to the model.
    Sent,
    /// The first visible text came back.
    Text,
    /// The first step was ready to be spoken.
    Step,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct Row {
    pub ts: String,
    pub mode: String,
    pub model: String,
    /// They said it out loud (else typed or tapped: no `heard_ms`).
    pub spoken: bool,
    /// Listening ended: how long Maven waited to be sure they were done.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub heard_ms: Option<u64>,
    /// The lesson started: the page around the question has been read.
    pub start_ms: u64,
    /// How the screen read went ("read", "failed", "slow", "none") and how long the answer waited for it.
    pub screen: String,
    pub screen_wait_ms: u64,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub screen_error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sent_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub step_ms: Option<u64>,
    /// The first sound of the answer: the wait they feel.
    pub sound_ms: u64,
}

struct Open {
    id: String,
    from: Instant,
    row: Row,
}

#[derive(Default)]
pub struct Clock {
    /// The last time the words changed, in the listening session named here.
    talking: Option<(String, Instant)>,
    /// They finished: (last word, listening ended).
    said: Option<(Instant, Instant)>,
    open: Option<Open>,
}

fn ms(from: Instant, to: Instant) -> u64 {
    to.saturating_duration_since(from).as_millis() as u64
}

impl Clock {
    pub fn heard(&mut self, sid: &str, at: Instant) {
        self.talking = Some((sid.to_string(), at));
    }

    pub fn listened(&mut self, sid: &str, text: &str, reason: &str, at: Instant) {
        let last = self.talking.take().filter(|(s, _)| s == sid).map(|(_, t)| t);
        let ended = matches!(reason, "cancel" | "replaced" | "skip");
        self.said = last.filter(|_| !ended && !text.trim().is_empty()).map(|t| (t, at));
    }

    pub fn start(&mut self, id: &str, at: Instant) {
        let said = self.said.take().filter(|(_, end)| at.saturating_duration_since(*end) < FRESH);
        let from = said.map(|(last, _)| last).unwrap_or(at);
        let row = Row { spoken: said.is_some(), heard_ms: said.map(|(last, end)| ms(last, end)), start_ms: ms(from, at), ..Default::default() };
        self.open = Some(Open { id: id.to_string(), from, row });
    }

    pub fn about(&mut self, id: &str, f: impl FnOnce(&mut Row)) {
        if let Some(o) = self.open.as_mut().filter(|o| o.id == id) {
            f(&mut o.row);
        }
    }

    pub fn mark(&mut self, id: &str, stage: Stage, at: Instant) {
        let Some(o) = self.open.as_mut().filter(|o| o.id == id) else { return };
        let t = ms(o.from, at);
        match stage {
            // A small-talk request handed on to the teacher is sent again: the last one counts.
            Stage::Sent => (o.row.sent_ms, o.row.text_ms) = (Some(t), None),
            Stage::Text => {
                o.row.text_ms.get_or_insert(t);
            }
            Stage::Step => {
                o.row.step_ms.get_or_insert(t);
            }
        }
    }

    /// A spoken line starts to play: the turn's row, if this is its first one.
    pub fn sound(&mut self, uid: &str, at: Instant) -> Option<Row> {
        // Lines Maven says on its own ("greet:3", "say:…", "learn:0") are not the answer.
        let step = uid.split_once(':').is_some_and(|(gen, i)| !matches!(gen, "greet" | "say" | "learn") && i.parse::<usize>().is_ok());
        if !step || self.open.as_ref().is_none_or(|o| o.row.step_ms.is_none()) {
            return None;
        }
        let o = self.open.take()?;
        Some(Row { sound_ms: ms(o.from, at), ..o.row })
    }
}

static CLOCK: once_cell::sync::Lazy<parking_lot::Mutex<Clock>> = once_cell::sync::Lazy::new(Default::default);

/// The helper's listening and speech events, as they arrive.
pub fn on_native(ev: &serde_json::Value) {
    let now = Instant::now();
    let s = |k: &str| ev[k].as_str().unwrap_or("");
    match s("event") {
        "listen_partial" => CLOCK.lock().heard(s("sid"), now),
        "listen_end" => CLOCK.lock().listened(s("sid"), s("text"), s("reason"), now),
        "speech_start" => {
            let row = CLOCK.lock().sound(s("uid"), now);
            if let Some(mut row) = row {
                row.ts = chrono::Utc::now().to_rfc3339();
                crate::store::log_turn(&row);
            }
        }
        _ => {}
    }
}

pub fn start(id: &str) {
    CLOCK.lock().start(id, Instant::now());
}
pub fn about(id: &str, f: impl FnOnce(&mut Row)) {
    CLOCK.lock().about(id, f);
}
pub fn mark(id: &str, stage: Stage) {
    CLOCK.lock().mark(id, stage, Instant::now());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_spoken_turn_is_timed_from_the_last_word() {
        let t = Instant::now();
        let at = |n: u64| t + Duration::from_millis(n);
        let mut c = Clock::default();
        c.heard("assist-1", at(0));
        c.heard("assist-1", at(1000)); // the last word
        c.listened("assist-1", "how do heaps work", "pause", at(2200));
        c.start("L1", at(2300));
        c.about("L1", |r| r.screen = "read".into());
        c.mark("L1", Stage::Sent, at(2400));
        c.mark("L1", Stage::Text, at(4400));
        c.mark("L1", Stage::Text, at(4500));
        assert!(c.sound("3:0", at(4550)).is_none(), "an older lesson's voice is not this answer");
        c.mark("L1", Stage::Step, at(4800));
        assert!(c.sound("greet:3", at(4900)).is_none());
        let r = c.sound("4:0", at(5300)).unwrap();
        assert!(r.spoken);
        assert_eq!((r.heard_ms, r.start_ms, r.sent_ms, r.text_ms, r.step_ms, r.sound_ms), (Some(1200), 1300, Some(1400), Some(3400), Some(3800), 4300));
        assert_eq!(r.screen, "read");
        assert!(c.sound("4:1", at(9000)).is_none(), "one row per answer");
    }

    #[test]
    fn typed_silent_and_called_off_turns() {
        let t = Instant::now();
        let at = |n: u64| t + Duration::from_millis(n);
        let mut c = Clock::default();
        // called off, or another session's words: not this question
        c.heard("a", at(0));
        c.listened("a", "never mind", "cancel", at(10));
        c.heard("b", at(20));
        c.listened("c", "x", "pause", at(30));
        c.start("L1", at(100));
        c.mark("L2", Stage::Step, at(150)); // not the open turn
        assert!(c.sound("1:0", at(160)).is_none());
        c.mark("L1", Stage::Step, at(200));
        let r = c.sound("1:0", at(300)).unwrap();
        assert_eq!((r.spoken, r.heard_ms, r.start_ms, r.sound_ms), (false, None, 0, 200));
        // said long ago: not what this lesson answers
        c.heard("a", at(0));
        c.listened("a", "hello", "pause", at(10));
        c.start("L3", at(60_000));
        c.mark("L3", Stage::Step, at(60_100));
        assert!(!c.sound("1:0", at(60_200)).unwrap().spoken);
    }
}
