//! The harness between the learner and the lesson. The model's first line (the
//! private plan) says how much drawing this answer needs, or asks the learner
//! what they mean when it isn't sure. The harness holds the lesson to that:
//! no drawing means none, a light answer stays small, and a clarifying
//! question stops the lesson until the learner answers. It also spots a likely
//! mishearing (they said "SSRF", the screen says "SSR") before the model runs,
//! so the model knows to ask instead of guessing.

use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Draw {
    /// A fact, a definition, a yes/no: talk (and mark the screen), no board.
    None,
    /// One relationship or comparison: a small picture.
    Light,
    /// How something works, a process, an attack, a system: a full picture.
    Rich,
}

impl Draw {
    fn parse(v: Option<&str>) -> Draw {
        match v.map(|s| s.trim().to_lowercase()).as_deref() {
            Some("none" | "no" | "off" | "nothing" | "zero" | "0") => Draw::None,
            Some("light" | "small" | "little" | "some" | "simple" | "minimal" | "1") => Draw::Light,
            _ => Draw::Rich,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Draw::None => "none",
            Draw::Light => "light",
            Draw::Rich => "rich",
        }
    }
}

/// How long the answer should be, from the plan line's "size". The prompt
/// gives the step ranges; the harness keeps a hard ceiling a little above
/// them so a lesson never runs on, while the closing recap still gets through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Size {
    /// A fact, a definition, a yes/no, a quick number: 1-3 steps.
    Short,
    /// A normal "how does X work" / "explain this" lesson: 7-10 steps.
    Standard,
    /// A multi-part question, a proof, an algorithm traced end to end: 10-14 steps.
    Deep,
}

impl Size {
    fn parse(v: Option<&str>) -> Option<Size> {
        match v.map(|s| s.trim().to_lowercase()).as_deref() {
            Some("short" | "brief" | "quick" | "s" | "small") => Some(Size::Short),
            Some("standard" | "normal" | "medium" | "moderate" | "m") => Some(Size::Standard),
            Some("deep" | "long" | "full" | "detailed" | "l") => Some(Size::Deep),
            _ => None,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Size::Short => "short",
            Size::Standard => "standard",
            Size::Deep => "deep",
        }
    }
    /// The most teaching steps let through (the recap and a check-in may follow).
    pub fn max_steps(self) -> usize {
        match self {
            Size::Short => 4,
            Size::Standard => 12,
            Size::Deep => 16,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Clarify {
    pub ask: String,
    pub options: Vec<String>,
}

/// What the model decided before teaching.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// This object is the plan line (not a step that asks).
    pub is_plan: bool,
    pub draw: Draw,
    /// None when the plan didn't say: no ceiling, as before.
    pub size: Option<Size>,
    pub clarify: Option<Clarify>,
}

fn clean(s: &str, max: usize) -> String {
    let t: String = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if t.chars().count() > max {
        let mut c: String = t.chars().take(max.saturating_sub(1)).collect();
        c.push('…');
        c
    } else {
        t
    }
}

fn options_of(v: Option<&Value>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    if let Some(arr) = v.and_then(Value::as_array) {
        for o in arr {
            let s = match o {
                Value::String(s) => s.clone(),
                Value::Object(m) => m.get("label").or_else(|| m.get("text")).and_then(Value::as_str).unwrap_or("").to_string(),
                _ => String::new(),
            };
            let s = clean(&s, 80);
            if !s.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(&s)) {
                out.push(s);
            }
            if out.len() == 4 {
                break;
            }
        }
    }
    out
}

/// The plan line (`{"plan": …, "draw": …}` or `{"plan": …, "ask": …, "options": […]}`),
/// or a step that is itself a clarifying question (`{"say": "Did you mean…?", "ask": true, "options": […]}`).
pub fn plan_of(obj: &Value) -> Option<Plan> {
    let m = obj.as_object()?;
    let asked = m.get("ask").or_else(|| m.get("clarify"));
    let ask_text = match asked {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
        Some(Value::Bool(true)) => m.get("say").and_then(Value::as_str).map(String::from),
        Some(Value::Object(o)) => o.get("question").or_else(|| o.get("text")).or_else(|| o.get("ask")).and_then(Value::as_str).map(String::from),
        _ => None,
    };
    let clarify = ask_text.map(|a| clean(&a, 220)).filter(|a| !a.is_empty()).map(|ask| {
        let opts = options_of(m.get("options").or_else(|| asked.and_then(|a| a.get("options"))));
        Clarify { ask, options: opts }
    });
    let is_plan = m.contains_key("plan");
    if !is_plan && clarify.is_none() {
        return None;
    }
    Some(Plan {
        is_plan,
        draw: Draw::parse(m.get("draw").and_then(Value::as_str)),
        size: Size::parse(m.get("size").and_then(Value::as_str)),
        clarify,
    })
}

/// Keeps the lesson's drawing to what the plan decided.
pub struct Budget {
    pub draw: Draw,
    used: usize,
    /// Item ids and scene nodes ("scene/node") already drawn: updates to them are free.
    seen: HashSet<String>,
    /// Items left out: marks and arrows pointing at them are left out too.
    dropped: HashSet<String>,
}

/// A light answer: about this many things on the board, no more.
pub const LIGHT_UNITS: usize = 8;

/// Marks, arrows, headings and camera moves point at what's there; they cost nothing.
const FREE: &[&str] = &["clear", "heading", "circle", "underline", "check", "mark", "cross_out", "focus3d", "arrow", "group"];

impl Budget {
    pub fn new(draw: Draw) -> Self {
        Budget { draw, used: 0, seen: HashSet::new(), dropped: HashSet::new() }
    }

    fn points_at_dropped(&self, it: &Value) -> bool {
        let id = |k: &str| it.get(k).and_then(Value::as_str).is_some_and(|s| self.dropped.contains(s));
        id("from") || id("to") || id("target")
    }

    /// One drawing item, or None when it doesn't fit.
    fn fit(&mut self, mut it: Value) -> Option<Value> {
        let kind = it.get("type").and_then(Value::as_str).unwrap_or("").to_string();
        if FREE.contains(&kind.as_str()) {
            return (!self.points_at_dropped(&it)).then_some(it);
        }
        let id = it.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let known = !id.is_empty() && self.seen.contains(&id);
        if kind == "scene" || kind == "model3d" {
            let key = if kind == "scene" { "nodes" } else { "objects" };
            let mut fresh = 0usize;
            let (used, seen) = (self.used, &mut self.seen);
            if let Some(Value::Array(nodes)) = it.get_mut(key) {
                nodes.retain(|n| {
                    let nid = n.get("id").and_then(Value::as_str).unwrap_or("");
                    let k = format!("{id}/{nid}");
                    if !nid.is_empty() && seen.contains(&k) {
                        return true; // an update to a part that's there
                    }
                    if used + fresh < LIGHT_UNITS {
                        fresh += 1;
                        if !nid.is_empty() {
                            seen.insert(k);
                        }
                        true
                    } else {
                        false
                    }
                });
            }
            if !known && fresh == 0 && self.used >= LIGHT_UNITS {
                if !id.is_empty() {
                    self.dropped.insert(id);
                }
                return None;
            }
            self.used += if known { fresh } else { fresh.max(1) };
            if !id.is_empty() {
                self.seen.insert(id);
            }
            return Some(it);
        }
        if known {
            return Some(it);
        }
        if self.used >= LIGHT_UNITS {
            if !id.is_empty() {
                self.dropped.insert(id);
            }
            return None;
        }
        self.used += 1;
        if !id.is_empty() {
            self.seen.insert(id);
        }
        Some(it)
    }

    /// The step as it may be shown, or None if nothing of it is left.
    pub fn shape(&mut self, mut step: Value) -> Option<Value> {
        let Some(m) = step.as_object_mut() else { return Some(step) };
        // a step that asked (and wasn't taken as a question) is just spoken
        m.remove("ask");
        m.remove("options");
        m.remove("clarify");
        match self.draw {
            Draw::Rich => {}
            Draw::None => {
                m.remove("board");
            }
            Draw::Light => {
                if let Some(Value::Array(items)) = m.get_mut("board") {
                    let all: Vec<Value> = items.drain(..).collect();
                    let mut kept = vec![];
                    for it in all {
                        if let Some(it) = self.fit(it) {
                            kept.push(it);
                        }
                    }
                    *items = kept;
                }
            }
        }
        if m.get("board").and_then(Value::as_array).is_some_and(|a| a.is_empty()) {
            m.remove("board");
        }
        let has_say = m.get("say").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
        let has_board = m.get("board").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        let has_screen = m.get("screen").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
        if has_say || has_board || has_screen {
            Some(step)
        } else {
            None
        }
    }
}

// ---------------------------------------------------------------- the gate

/// What to do with one object the model wrote.
#[derive(Debug, PartialEq)]
pub enum Act {
    /// Show and speak this step.
    Step(Value),
    /// Ask this first and stop: the lesson waits for the answer.
    Ask(Clarify),
}

/// Sits between the model's stream and the board: reads the plan line, holds
/// the lesson to its drawing level, and stops at a clarifying question.
pub struct Gate {
    visualize: bool,
    budget: Budget,
    pub planned: Option<Draw>,
    pub size: Option<Size>,
    pub asked: Option<Clarify>,
    /// Steps held back because the lesson ran past its size.
    pub trimmed: usize,
    recapped: bool,
    /// Steps let through so far.
    pub shown: usize,
}

impl Gate {
    pub fn new(mode: &str) -> Self {
        Gate {
            visualize: mode == "visualize",
            budget: Budget::new(Draw::Rich),
            planned: None,
            size: None,
            asked: None,
            trimmed: 0,
            recapped: false,
            shown: 0,
        }
    }

    /// Done: a question was asked, so nothing more goes through.
    pub fn closed(&self) -> bool {
        self.asked.is_some()
    }

    /// One object from the stream; `expand` turns it into lesson steps.
    pub fn feed(&mut self, obj: Value, expand: impl Fn(Value) -> Vec<Value>) -> Vec<Act> {
        if self.closed() {
            return vec![];
        }
        if let Some(p) = plan_of(&obj) {
            if p.is_plan && self.planned.is_none() {
                // A picture was asked for: never less than a full one.
                let draw = if self.visualize { Draw::Rich } else { p.draw };
                self.planned = Some(draw);
                self.budget = Budget::new(draw);
                // A picture tour is never cut short.
                self.size = if self.visualize { p.size.map(|_| Size::Deep) } else { p.size };
            }
            // Only before any teaching: a question in the middle is just said.
            if let Some(c) = p.clarify.filter(|_| self.shown == 0) {
                self.asked = Some(c.clone());
                self.shown += 1;
                return vec![Act::Ask(c)];
            }
            if p.is_plan && obj.get("say").is_none() && obj.get("board").is_none() && obj.get("screen").is_none() {
                return vec![];
            }
        }
        let mut out = vec![];
        for step in expand(obj) {
            if let Some(cap) = self.size.map(Size::max_steps) {
                if self.shown >= cap {
                    // Past its size: only the closing recap still gets through.
                    let recap = step.get("tone").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case("recap"));
                    if !recap || self.recapped {
                        self.trimmed += 1;
                        continue;
                    }
                }
            }
            if step.get("tone").and_then(Value::as_str).is_some_and(|t| t.eq_ignore_ascii_case("recap")) {
                self.recapped = true;
            }
            if let Some(step) = self.budget.shape(step) {
                self.shown += 1;
                out.push(Act::Step(step));
            }
        }
        out
    }
}

/// The step the board speaks when Maven asks first.
pub fn ask_step(c: &Clarify) -> Value {
    json!({"say": c.ask, "tone": "friendly", "clarify": true})
}

// ---------------------------------------------------------------- misheard words

/// Words of a question that never name a thing.
const COMMON: &[&str] = &[
    "the", "and", "are", "was", "its", "this", "that", "what", "whats", "how", "why", "when", "where", "who", "which", "does", "did", "can", "could", "should",
    "would", "will", "you", "your", "for", "with", "not", "yes", "mean", "means", "tell", "show", "about", "part", "line", "word", "one", "okay", "like", "just",
    "please", "here", "there", "these", "those", "all", "any", "some", "more", "less", "out", "get", "use", "used", "from", "into", "than", "then", "also", "only",
    "very", "thing", "work", "works", "hmm", "uhh", "umm", "mhm", "shh", "psst", "nth", "pfft", "brr", "tsk",
];

const VOWELS: &str = "aeiouyAEIOUY";

/// Does this word look like a technical term someone could mishear: an
/// acronym ("SSRF", "ssrf"), or letters with digits ("S3", "HS256")?
fn is_term(raw: &str) -> bool {
    let n = raw.chars().count();
    if !(3..=6).contains(&n) || !raw.chars().any(|c| c.is_ascii_alphabetic()) || !raw.chars().all(|c| c.is_ascii_alphanumeric()) {
        return false;
    }
    if COMMON.contains(&raw.to_lowercase().as_str()) {
        return false;
    }
    let caps = raw.chars().filter(|c| c.is_ascii_uppercase()).count();
    caps >= 2 || raw.chars().any(|c| c.is_ascii_digit()) || !raw.chars().any(|c| VOWELS.contains(c))
}

/// Terms in what was said or typed, upper-cased. Letters spoken one by one
/// ("s s r f") and dotted ("S.S.R.F.") are joined into one term.
fn heard_terms(text: &str) -> Vec<String> {
    let mut words: Vec<String> = vec![];
    let mut letters = String::new();
    let flush = |letters: &mut String, words: &mut Vec<String>| {
        if letters.chars().count() >= 2 {
            words.push(std::mem::take(letters));
        }
        letters.clear();
    };
    for tok in text.split_whitespace() {
        let core: String = tok.chars().filter(|c| c.is_alphanumeric()).collect();
        let dotted = tok.contains('.') && {
            let bits: Vec<&str> = tok.split('.').filter(|s| !s.trim_matches(|c: char| !c.is_alphanumeric()).is_empty()).collect();
            bits.len() >= 2 && bits.iter().all(|b| {
                let b: String = b.chars().filter(|c| c.is_alphanumeric()).collect();
                b.chars().count() == 1 && b.chars().all(|c| c.is_ascii_alphabetic())
            })
        };
        if core.chars().count() == 1 && core.chars().all(|c| c.is_ascii_alphabetic()) && !matches!(core.as_str(), "a" | "I") {
            letters.push_str(&core.to_uppercase());
            continue;
        }
        flush(&mut letters, &mut words);
        if dotted {
            words.push(core.to_uppercase());
        } else {
            words.extend(tok.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(String::from));
        }
    }
    flush(&mut letters, &mut words);
    let mut out: Vec<String> = vec![];
    for w in words {
        if is_term(&w) {
            let up = w.to_uppercase();
            if !out.contains(&up) {
                out.push(up);
            }
        }
    }
    out
}

/// Acronyms written in capitals on the screen (what a mishearing gets confused with).
fn screen_terms(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for raw in text.split(|c: char| !c.is_alphanumeric()) {
        let n = raw.chars().count();
        if !(3..=6).contains(&n) || COMMON.contains(&raw.to_lowercase().as_str()) {
            continue;
        }
        let caps = raw.chars().filter(|c| c.is_ascii_uppercase()).count();
        if caps >= 2 && raw.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit()) && !out.iter().any(|x| x == raw) {
            out.push(raw.to_string());
        }
    }
    out
}

fn lev(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for i in 1..=a.len() {
        let mut cur = vec![i; b.len() + 1];
        for j in 1..=b.len() {
            let cost = if a[i - 1] == b[j - 1] { 0 } else { 1 };
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Terms the learner said that are not on the screen but one letter away from
/// one that is ("SSRF" said, "SSR" shown): most likely misheard or mistyped.
pub fn misheard(heard: &str, screen: &str) -> Vec<(String, String)> {
    let on_screen: HashSet<String> = screen.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(|w| w.to_uppercase()).collect();
    let said = heard_terms(heard);
    let terms = screen_terms(screen);
    let mut out: Vec<(String, String)> = vec![];
    for h in &said {
        if on_screen.contains(h) {
            continue;
        }
        for t in &terms {
            // they named both: nothing was misheard
            if said.contains(t) {
                continue;
            }
            if lev(h, t) == 1 && !out.iter().any(|(a, b)| a == h && b == t) {
                out.push((h.clone(), t.clone()));
            }
        }
    }
    out.truncate(3);
    out
}

/// A note for the lesson prompt when what was heard and what is on screen disagree.
pub fn mishearing_note(heard: &str, screen: &str) -> Option<String> {
    let pairs = misheard(heard, screen);
    if pairs.is_empty() {
        return None;
    }
    let list = pairs.iter().map(|(h, s)| format!("\"{h}\" but the screen shows \"{s}\"")).collect::<Vec<_>>().join("; ");
    Some(format!(
        "(CHECK: they said {list}. It may have been misheard or mistyped. If both readings make sense here, ask which one they meant before teaching.)"
    ))
}

/// What the board shows (and speaks) when the model asks first.
pub fn clarify_json(c: &Clarify) -> Value {
    json!({"ask": c.ask, "options": c.options})
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn plan_reads_draw_levels() {
        assert_eq!(plan_of(&json!({"plan": "x", "draw": "none"})).unwrap().draw, Draw::None);
        assert_eq!(plan_of(&json!({"plan": "x", "draw": "LIGHT"})).unwrap().draw, Draw::Light);
        assert_eq!(plan_of(&json!({"plan": "x", "draw": "rich"})).unwrap().draw, Draw::Rich);
        // no decision: behave as before (draw freely)
        assert_eq!(plan_of(&json!({"plan": "x"})).unwrap().draw, Draw::Rich);
        assert_eq!(plan_of(&json!({"plan": "x", "draw": 7})).unwrap().draw, Draw::Rich);
        assert!(plan_of(&json!({"plan": "x"})).unwrap().is_plan);
        assert!(plan_of(&json!({"say": "hello"})).is_none());
        assert!(plan_of(&json!("plan")).is_none());
        assert!(plan_of(&json!([1, 2])).is_none());
    }

    #[test]
    fn plan_reads_clarifying_questions() {
        let p = plan_of(&json!({"plan": "unsure", "ask": "Did you mean SSR or SSRF?", "options": ["SSR (rendering)", "SSRF (attack)", "", "ssr (rendering)", 3]})).unwrap();
        let c = p.clarify.unwrap();
        assert_eq!(c.ask, "Did you mean SSR or SSRF?");
        assert_eq!(c.options, vec!["SSR (rendering)", "SSRF (attack)"]);
        // a step that is the question
        let p = plan_of(&json!({"say": "Which one did you mean?", "ask": true, "options": [{"label": "A"}, {"text": "B"}]})).unwrap();
        assert!(!p.is_plan);
        assert_eq!(p.clarify.unwrap().options, vec!["A", "B"]);
        // "clarify" works as a name too, and options may sit inside it
        let p = plan_of(&json!({"plan": "x", "clarify": {"question": "Which part?", "options": ["the header", "the body"]}})).unwrap();
        assert_eq!(p.clarify.unwrap(), Clarify { ask: "Which part?".into(), options: vec!["the header".into(), "the body".into()] });
        // an empty ask is no question; "ask": false neither
        assert!(plan_of(&json!({"plan": "x", "ask": "  "})).unwrap().clarify.is_none());
        assert!(plan_of(&json!({"say": "x", "ask": false})).is_none());
        // capped length and count
        let long = "word ".repeat(100);
        let p = plan_of(&json!({"plan": "x", "ask": long, "options": ["1", "2", "3", "4", "5", "6"]})).unwrap();
        let c = p.clarify.unwrap();
        assert!(c.ask.chars().count() <= 220);
        assert_eq!(c.options.len(), 4);
    }

    #[test]
    fn budget_none_strips_drawing_but_keeps_speech_and_marks() {
        let mut b = Budget::new(Draw::None);
        let s = b.shape(json!({"say": "A nonce is a number used once.", "board": [{"type": "write", "text": "nonce"}], "screen": [{"type": "box", "text": "nonce"}]})).unwrap();
        assert!(s.get("board").is_none());
        assert!(s.get("screen").is_some());
        // a step that was only drawing disappears
        assert!(b.shape(json!({"board": [{"type": "box", "text": "x"}]})).is_none());
        // a step with nothing at all disappears; a stray "ask" on a later step is just spoken
        assert!(b.shape(json!({"say": "  "})).is_none());
        let s = b.shape(json!({"say": "Want the details?", "ask": true, "options": ["yes"]})).unwrap();
        assert_eq!(s, json!({"say": "Want the details?"}));
    }

    #[test]
    fn budget_light_caps_the_picture() {
        let mut b = Budget::new(Draw::Light);
        let nodes = |ids: &[&str]| ids.iter().map(|i| json!({"id": i})).collect::<Vec<_>>();
        let s = b.shape(json!({"say": "s", "board": [{"type": "scene", "id": "s1", "nodes": nodes(&["a", "b", "c", "d", "e"])}]})).unwrap();
        assert_eq!(s["board"][0]["nodes"].as_array().unwrap().len(), 5);
        // updates to a, b are free; only 3 of the 5 new parts fit
        let s = b
            .shape(json!({"say": "s", "board": [
                {"type": "scene", "id": "s1", "nodes": nodes(&["a", "b", "f", "g", "h", "i", "j"]), "links": [{"from": "a", "to": "j"}]},
                {"type": "box", "id": "bx", "text": "x"},
                {"type": "arrow", "from": "bx", "to": "s1"},
                {"type": "focus3d", "target": "s1", "on": "f"}]}))
            .unwrap();
        let items = s["board"].as_array().unwrap();
        let kept: Vec<&str> = items[0]["nodes"].as_array().unwrap().iter().map(|n| n["id"].as_str().unwrap()).collect();
        assert_eq!(kept, vec!["a", "b", "f", "g", "h"]);
        assert_eq!(items.len(), 2, "the box (and the arrow from it) are left out, the camera move stays: {items:?}");
        assert_eq!(items[1]["type"], "focus3d");
        // the budget is spent: new things are left out, updates still come through
        let s = b.shape(json!({"say": "more", "board": [{"type": "write", "id": "w", "text": "y"}, {"type": "scene", "id": "s1", "nodes": [{"id": "a", "state": "bad"}, {"id": "z"}]}]})).unwrap();
        let items = s["board"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["nodes"], json!([{"id": "a", "state": "bad"}]));
        // a mark on something left out goes too; the step still speaks
        let s = b.shape(json!({"say": "see", "board": [{"type": "circle", "target": "w"}]})).unwrap();
        assert!(s.get("board").is_none());
        // a brand new scene once spent is dropped whole
        assert!(b.shape(json!({"board": [{"type": "scene", "id": "s2", "nodes": nodes(&["q"])}]})).is_none());
    }

    #[test]
    fn budget_rich_is_untouched() {
        let mut r = Budget::new(Draw::Rich);
        let big = json!({"say": "s", "board": (0..40).map(|i| json!({"type": "write", "id": format!("w{i}"), "text": i.to_string()})).collect::<Vec<_>>()});
        assert_eq!(r.shape(big.clone()).unwrap(), big);
        // non-object steps pass through
        assert_eq!(r.shape(json!("x")).unwrap(), json!("x"));
    }

    fn one(v: Value) -> Vec<Value> {
        vec![v]
    }

    #[test]
    fn gate_follows_the_plan() {
        // no drawing: the board stays shut, speech and screen marks go through
        let mut g = Gate::new("ask");
        assert!(g.feed(json!({"plan": "a fact", "draw": "none"}), one).is_empty());
        assert_eq!(g.planned, Some(Draw::None));
        let a = g.feed(json!({"say": "A nonce is used once.", "board": [{"type": "write", "text": "x"}], "screen": [{"type": "box", "text": "nonce"}]}), one);
        assert_eq!(a, vec![Act::Step(json!({"say": "A nonce is used once.", "screen": [{"type": "box", "text": "nonce"}]}))]);
        assert!(g.feed(json!({"board": [{"type": "box", "text": "only drawing"}]}), one).is_empty());
        assert_eq!(g.shown, 1);
        // visualize never draws less than a full picture
        let mut v = Gate::new("visualize");
        v.feed(json!({"plan": "x", "draw": "none"}), one);
        assert_eq!(v.planned, Some(Draw::Rich));
        let a = v.feed(json!({"say": "s", "board": [{"type": "scene", "id": "s1", "nodes": [{"id": "a"}]}]}), one);
        assert!(matches!(&a[0], Act::Step(s) if s.get("board").is_some()));
        // no plan line at all: draw freely, as before
        let mut f = Gate::new("quick");
        let a = f.feed(json!({"say": "s", "board": [{"type": "write", "text": "w"}]}), one);
        assert!(matches!(&a[0], Act::Step(s) if s.get("board").is_some()));
        assert_eq!(f.planned, None);
        // only the first plan line counts
        let mut d = Gate::new("quick");
        d.feed(json!({"plan": "x", "draw": "none"}), one);
        d.feed(json!({"plan": "y", "draw": "rich"}), one);
        assert_eq!(d.planned, Some(Draw::None));
    }

    #[test]
    fn gate_asks_first_and_stops() {
        let mut g = Gate::new("ask");
        let a = g.feed(json!({"plan": "unsure", "ask": "SSR or SSRF?", "options": ["SSR", "SSRF"]}), one);
        assert_eq!(a, vec![Act::Ask(Clarify { ask: "SSR or SSRF?".into(), options: vec!["SSR".into(), "SSRF".into()] })]);
        assert!(g.closed());
        // a model that keeps going anyway is not shown
        assert!(g.feed(json!({"say": "SSRF is an attack…"}), one).is_empty());
        assert_eq!(ask_step(g.asked.as_ref().unwrap()), json!({"say": "SSR or SSRF?", "tone": "friendly", "clarify": true}));
        // the question as the first step (no plan line) works too
        let mut s = Gate::new("quick");
        let a = s.feed(json!({"say": "Which part do you mean?", "ask": true, "options": ["the header", "the body"]}), one);
        assert!(matches!(&a[0], Act::Ask(c) if c.ask == "Which part do you mean?"));
        // after teaching has started, a question is only said
        let mut m = Gate::new("quick");
        m.feed(json!({"plan": "x", "draw": "rich"}), one);
        m.feed(json!({"say": "First…"}), one);
        let a = m.feed(json!({"say": "Want the details?", "ask": true, "options": ["yes"]}), one);
        assert_eq!(a, vec![Act::Step(json!({"say": "Want the details?"}))]);
        assert!(!m.closed());
    }

    #[test]
    fn gate_light_lesson_stays_small_across_steps() {
        let mut g = Gate::new("quick");
        g.feed(json!({"plan": "compare two things", "draw": "light"}), one);
        let mut drawn = 0;
        for i in 0..10 {
            for a in g.feed(json!({"say": format!("step {i}"), "board": [{"type": "box", "id": format!("b{i}"), "text": "x"}, {"type": "arrow", "from": format!("b{i}"), "to": "b0"}]}), one) {
                if let Act::Step(s) = a {
                    drawn += s["board"].as_array().map(|b| b.iter().filter(|it| it["type"] == "box").count()).unwrap_or(0);
                    assert!(s.get("say").is_some(), "the speech always goes through");
                }
            }
        }
        assert_eq!(drawn, LIGHT_UNITS);
        assert_eq!(g.shown, 10);
    }

    #[test]
    fn spots_a_misheard_acronym() {
        let screen = "it's SSR (server-side rendering) with streaming. The server renders HTML.";
        let pair = |a: &str, b: &str| vec![(a.to_string(), b.to_string())];
        assert_eq!(misheard("what is SSRF", screen), pair("SSRF", "SSR"));
        // typed in lower case, spelled letter by letter, dotted
        assert_eq!(misheard("what is ssrf", screen), pair("SSRF", "SSR"));
        assert_eq!(misheard("what is s s r f", screen), pair("SSRF", "SSR"));
        assert_eq!(misheard("what is S.S.R.F.?", screen), pair("SSRF", "SSR"));
        // the word is on screen, or they named both: nothing to check
        assert!(misheard("what is SSR", screen).is_empty());
        assert!(misheard("difference between SSR and SSRF", screen).is_empty());
        assert!(misheard("explain server side rendering", screen).is_empty());
        // CSS heard, XSS on screen
        assert_eq!(misheard("how does css work", "Stored XSS lets an attacker run script"), pair("CSS", "XSS"));
        // ordinary words never count, even next to capitals on screen
        assert!(misheard("what is it", "IT is an acronym").is_empty());
        assert!(misheard("why does my rhythm sync", "WHY RHYTHM SYNCS").is_empty());
        assert!(misheard("what are the main points", "MAIN POINT").is_empty());
        // unrelated terms: no false alarm
        assert!(misheard("what is TLS", "The JWT is signed with HS256").is_empty());
        assert!(misheard("", screen).is_empty());
        assert!(misheard("SSRF", "").is_empty());
        // the note
        assert!(mishearing_note("what is SSRF", screen).unwrap().contains("\"SSRF\" but the screen shows \"SSR\""));
        assert!(mishearing_note("", screen).is_none());
        assert!(mishearing_note("anything", "").is_none());
    }

    #[test]
    fn terms_are_acronyms_not_words() {
        assert_eq!(heard_terms("what is a JWT and S3 and OAuth and the HS256 thing"), vec!["JWT", "OAUTH", "HS256"].into_iter().map(String::from).collect::<Vec<_>>());
        // two spoken letters are too short to be sure of; "a" and "I" are words
        assert!(heard_terms("I said ok a b c").is_empty());
        assert_eq!(heard_terms("a j w t token"), vec!["JWT".to_string()]);
        assert!(heard_terms("hmm psst why gym fly").is_empty());
        assert_eq!(screen_terms("HTTP/2 and TLS 1.3, not Http"), vec!["HTTP", "TLS"]);
    }

    #[test]
    fn plan_reads_size() {
        assert_eq!(plan_of(&json!({"plan": "x", "size": "short"})).unwrap().size, Some(Size::Short));
        assert_eq!(plan_of(&json!({"plan": "x", "size": "Deep"})).unwrap().size, Some(Size::Deep));
        assert_eq!(plan_of(&json!({"plan": "x"})).unwrap().size, None);
    }

    #[test]
    fn size_caps_steps_but_keeps_the_recap() {
        let mut g = Gate::new("quick");
        g.feed(json!({"plan": "a fact", "draw": "none", "size": "short"}), one);
        let mut shown = 0;
        for i in 0..8 {
            shown += g.feed(json!({"say": format!("step {i}")}), one).len();
        }
        assert_eq!(shown, Size::Short.max_steps());
        assert_eq!(g.feed(json!({"say": "So, in short...", "tone": "recap"}), one).len(), 1);
        assert_eq!(g.feed(json!({"say": "again", "tone": "recap"}), one).len(), 0);
        assert_eq!(g.trimmed, 5);
        // no size: no ceiling
        let mut f = Gate::new("quick");
        f.feed(json!({"plan": "x"}), one);
        assert_eq!((0..30).map(|i| f.feed(json!({"say": format!("s{i}")}), one).len()).sum::<usize>(), 30);
    }
}
