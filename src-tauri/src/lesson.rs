//! Reading context, prompt assembly, routing + budget guard, and lesson streaming.

use crate::harness::{self, Act, Gate};
use crate::llm::{self, part, Msg, ObjectScanner, Req};
use crate::store::{self, ModelDef};
use crate::turns::{self, Stage};
use crate::AppState;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const BROWSERS: &[&str] = &[
    "com.google.Chrome",
    "com.google.Chrome.canary",
    "company.thebrowser.Browser",
    "com.brave.Browser",
    "com.microsoft.edgemac",
    "com.vivaldi.Vivaldi",
    "org.chromium.Chromium",
];
const FIREFOXES: &[&str] = &[
    "org.mozilla.firefox",
    "org.mozilla.firefoxdeveloperedition",
    "org.mozilla.nightly",
    "org.mozilla.librewolf",
    "app.zen-browser.zen",
    "net.waterfox.waterfox",
    "org.torproject.torbrowser",
];

/// Which extension build serves this app, if it is a supported browser.
fn browser_family(bundle_id: &str) -> Option<crate::ext::Family> {
    if BROWSERS.contains(&bundle_id) {
        Some(crate::ext::CHROMIUM)
    } else if FIREFOXES.contains(&bundle_id) {
        Some(crate::ext::FIREFOX)
    } else {
        None
    }
}
const DOC_WORD_CAP: usize = 6000;
/// The visible screen text for the lesson being built (see run_lesson).
static SCREEN: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());

/// Said before a picture of their screen, so it isn't taken for a circled region.
const SCREEN_IMAGE_NOTE: &str = "SCREEN IMAGE (not circled: their window as it is now; the numbers in the left gutter are the line numbers of ON SCREEN NOW, and each picture is outlined and tagged F1, F2, ... as in ON SCREEN NOW):";

/// What the screen shows (OCR), for the next prompt's ON SCREEN NOW.
pub fn set_screen(text: String) {
    *SCREEN.lock() = text;
}

// ---------------------------------------------------------------- reading context

#[derive(Clone, Serialize, Debug, Default)]
pub struct ReadingCtx {
    pub source: String, // browser | pdf | accessibility | ocr | none
    pub doc_key: String,
    pub title: String,
    pub location: String,
    pub app: String,
    pub bundle_id: String,
    pub pid: i64,
    pub section: String,
    pub selection: String,
    pub before: String,
    pub after: String,
    #[serde(skip)]
    pub earlier: String,
    /// A circled screen region (media type, base64), sent to the model as an image.
    #[serde(skip)]
    pub image: Option<(String, String)>,
}

pub struct BufEntry {
    pub document: String,
    pub summary: Option<String>,
    pub summarizing: bool,
    pub last_used: Instant,
}

fn squash(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn last_words(s: &str, n: usize) -> String {
    let w: Vec<&str> = s.split_whitespace().collect();
    w[w.len().saturating_sub(n)..].join(" ")
}
fn first_words(s: &str, n: usize) -> String {
    s.split_whitespace().take(n).collect::<Vec<_>>().join(" ")
}

/// Locate the selection in a body of text (whitespace- and case-insensitive).
fn split_around(text: &str, selection: &str) -> Option<(String, String)> {
    let flat = squash(text);
    let needle = squash(selection);
    if needle.is_empty() {
        return None;
    }
    let lower = flat.to_lowercase();
    let probe: String = needle.to_lowercase().chars().take(120).collect();
    let at = lower.find(&probe)?;
    // `to_lowercase` can change byte lengths for some scripts; fall back safely.
    if lower.len() != flat.len() {
        return None;
    }
    let end = (at + needle.len()).min(flat.len());
    if !flat.is_char_boundary(at) || !flat.is_char_boundary(end) {
        return None;
    }
    Some((flat[..at].to_string(), flat[end..].to_string()))
}

pub async fn build_context(state: &AppState, cap: &Value) -> ReadingCtx {
    let app = &cap["app"];
    let mut ctx = ReadingCtx {
        source: "none".into(),
        selection: cap["selection"].as_str().unwrap_or("").trim().to_string(),
        title: cap["windowTitle"].as_str().unwrap_or("").to_string(),
        app: app["name"].as_str().unwrap_or("").to_string(),
        bundle_id: app["bundleId"].as_str().unwrap_or("").to_string(),
        pid: app["pid"].as_i64().unwrap_or(0),
        section: "unknown".into(),
        ..Default::default()
    };
    let native = state.native();
    let mut document = String::new();

    // 1) Chromium browsers with the MAVEN extension connected.
    let fam = browser_family(&ctx.bundle_id).filter(|f| state.ext.connected_to(f));
    if let Some(fam) = fam {
        if let Ok(v) = state.ext.request_to(fam, "context", json!({"selection": ctx.selection}), 900).await {
            if v["text"].as_str().map(|t| t.len() > 40).unwrap_or(false) {
                ctx.source = "browser".into();
                ctx.title = v["title"].as_str().unwrap_or(&ctx.title).to_string();
                ctx.location = v["url"].as_str().unwrap_or("").to_string();
                ctx.section = v["heading"].as_str().filter(|s| !s.is_empty()).unwrap_or("unknown").to_string();
                document = v["text"].as_str().unwrap_or("").to_string();
                ctx.before = v["before"].as_str().unwrap_or("").to_string();
                ctx.after = v["after"].as_str().unwrap_or("").to_string();
                if ctx.selection.is_empty() {
                    ctx.selection = v["selection"].as_str().unwrap_or("").to_string();
                }
            }
        }
    }

    // 2) PDFs: file path from the Accessibility API, text from PDFKit.
    if ctx.source == "none" {
        if let Some(doc) = cap["document"].as_str().filter(|d| d.to_lowercase().ends_with(".pdf")) {
            if let Ok(v) = native.call("pdf", json!({"path": doc, "selection": ctx.selection}), 4000).await {
                if v.get("error").is_none() {
                    ctx.source = "pdf".into();
                    ctx.title = v["title"].as_str().unwrap_or(&ctx.title).to_string();
                    let page = v["pageIndex"].as_i64().unwrap_or(0) + 1;
                    ctx.location = format!("{} (page {} of {})", doc.trim_start_matches("file://"), page, v["pages"]);
                    ctx.section = format!("page {page}");
                    ctx.before = v["before"].as_str().unwrap_or("").to_string();
                    ctx.after = v["after"].as_str().unwrap_or("").to_string();
                    ctx.earlier = v["earlier"].as_str().unwrap_or("").to_string();
                    document = format!("{} [[SELECTION]] {}", last_words(&ctx.before, 1500), first_words(&ctx.after, 400));
                    ctx.doc_key = format!("pdf:{doc}:{page}");
                }
            }
        }
    }

    // 3) Native text views: the focused element's full value.
    if ctx.source == "none" {
        if let Some(full) = cap["fullText"].as_str() {
            let start = cap["selStart"].as_i64();
            let len = cap["selLength"].as_i64().unwrap_or(0);
            let utf16: Vec<u16> = full.encode_utf16().collect();
            let (before, after) = match start {
                Some(s) if s >= 0 && (s + len) as usize <= utf16.len() && len > 0 => (
                    String::from_utf16_lossy(&utf16[..s as usize]),
                    String::from_utf16_lossy(&utf16[(s + len) as usize..]),
                ),
                _ => split_around(full, &ctx.selection).unwrap_or_default(),
            };
            if !before.is_empty() || !after.is_empty() {
                ctx.source = "accessibility".into();
                ctx.before = before;
                ctx.after = after;
                document = full.to_string();
            }
        }
    }

    // 4) Anything else: OCR the active window (Apple Vision, local).
    if ctx.source == "none" && ctx.pid > 0 {
        // Usually being read already (see read_screen): never read it twice.
        if !state.screen.covers(ctx.pid) {
            let id = state.screen.begin(ctx.pid);
            let r = native.call("ocr", json!({"pid": ctx.pid}), 6000).await;
            state.screen.end(id, r.map(|v| v["text"].as_str().unwrap_or("").to_string()).map_err(|e| e.to_string()));
        }
        let text = state.screen.text(Duration::from_millis(6000)).await;
        if !text.is_empty() {
            ctx.source = "ocr".into();
            let (b, a) = split_around(&text, &ctx.selection).unwrap_or((text.clone(), String::new()));
            ctx.before = b;
            ctx.after = a;
            document = text;
        }
    }

    if ctx.doc_key.is_empty() {
        let base = if ctx.location.is_empty() { format!("{}|{}", ctx.app, ctx.title) } else { ctx.location.clone() };
        ctx.doc_key = if ctx.source == "ocr" { format!("{base}|{}", document.len()) } else { base };
    }

    // Reading buffer: the first lookup in a document fixes its text, so block A
    // stays byte-identical (and cache-hits) for every later lookup in it.
    let mut buf = state.buffer.lock();
    let entry = buf.entry(ctx.doc_key.clone()).or_insert_with(|| {
        let words: Vec<&str> = document.split_whitespace().collect();
        let doc = if words.len() <= DOC_WORD_CAP {
            document.clone()
        } else {
            let pos = squash(&ctx.before).split_whitespace().count();
            let start = pos.saturating_sub(DOC_WORD_CAP - 1500).min(words.len().saturating_sub(DOC_WORD_CAP));
            words[start..(start + DOC_WORD_CAP).min(words.len())].join(" ")
        };
        BufEntry { document: doc, summary: None, summarizing: false, last_used: Instant::now() }
    });
    entry.last_used = Instant::now();
    ctx
}

pub fn prune_buffer(state: &AppState) {
    state.buffer.lock().retain(|_, e| e.last_used.elapsed() < Duration::from_secs(30 * 60));
}

// ---------------------------------------------------------------- routing + budget

pub struct Route {
    pub key_name: String,
    pub model: ModelDef,
    pub api_key: String,
    pub note: Option<String>,
}

pub fn route(state: &AppState, mode: &str) -> Result<Route> {
    let settings = state.settings.read().clone();
    let cfg = store::load_models();
    let cap = settings.monthly_cap;
    let spent = store::month_spend();
    if cap > 0.0 && spent >= cap {
        return Err(anyhow!(
            "Monthly cap reached (${:.2} of ${:.2}). Maven is paused — raise the cap in Settings or wait for next month.",
            spent, cap
        ));
    }
    let r = &settings.routing;
    let wanted = match mode {
        "deeper" => &r.deeper,
        "expert" => &r.expert,
        "question" => &r.question,
        "chat" => &r.chat,
        "utility" | "summary" => &r.utility,
        // Visualize gets the stronger model only while the month's budget has
        // room (under 60% spent); after that it uses the everyday model, so a
        // few big pictures can never eat the whole budget.
        "visualize" if cap <= 0.0 || spent < 0.6 * cap => &r.visualize,
        _ => &r.quick,
    }
    .clone();

    let keyed: Vec<(String, ModelDef)> = cfg
        .models
        .iter()
        .filter(|(_, m)| state.key(&m.provider).is_some())
        .map(|(k, m)| (k.clone(), m.clone()))
        .collect();
    if keyed.is_empty() {
        return Err(anyhow!("No API key yet. Open Maven Settings → Keys and add an OpenRouter or Anthropic (or Groq/Gemini) key."));
    }
    let cheapest = || {
        keyed
            .iter()
            .min_by(|a, b| {
                let pa = if settings.gemini_free_tier && a.1.free_tier { 0.0 } else { a.1.output + a.1.input };
                let pb = if settings.gemini_free_tier && b.1.free_tier { 0.0 } else { b.1.output + b.1.input };
                pa.partial_cmp(&pb).unwrap()
            })
            .cloned()
            .unwrap()
    };

    // A routed model that already costs about as little as the cheapest one stays:
    // changing teacher would save next to nothing and make lessons worse.
    let frugal = {
        let (_, low) = cheapest();
        keyed
            .iter()
            .find(|(k, m)| *k == wanted || m.same_as.as_deref() == Some(wanted.as_str()))
            .is_some_and(|(_, m)| m.input + m.output <= 2.0 * (low.input + low.output))
    };
    let (key_name, model, note) = if cap > 0.0 && spent >= 0.9 * cap && !frugal {
        let (k, m) = cheapest();
        (k, m, Some(format!("Budget guard: ${spent:.2} of ${cap:.2} spent, using the cheapest model.")))
    } else if let Some((k, m)) = keyed.iter().find(|(k, _)| *k == wanted) {
        (k.clone(), m.clone(), None)
    } else if let Some((k, m)) = keyed.iter().find(|(_, m)| m.same_as.as_deref() == Some(wanted.as_str())) {
        // Same model through another provider (e.g. Haiku via OpenRouter): no note needed.
        (k.clone(), m.clone(), None)
    } else {
        let (k, m) = cheapest();
        let note = Some(format!("No key for the model routed to {mode}; using {} instead.", m.label));
        (k, m, note)
    };
    let api_key = state.key(&model.provider).unwrap();
    Ok(Route { key_name, model, api_key, note })
}

// ---------------------------------------------------------------- prompts

fn fill(template: &str, pairs: &[(&str, &str)]) -> String {
    let mut s = template.to_string();
    for (k, v) in pairs {
        s = s.replace(&format!("{{{k}}}"), v);
    }
    s
}

/// A board title from the plan's "title": one short line, no quotes or ending stop.
fn topic_title(t: &str) -> String {
    let t = t.split_whitespace().collect::<Vec<_>>().join(" ");
    let t = t.trim_matches(|c: char| c == '"' || c == '\'' || c == '“' || c == '”' || c == '.' || c.is_whitespace());
    if t.chars().count() <= 60 {
        return t.to_string();
    }
    let cut: String = t.chars().take(60).collect();
    match cut.rfind(' ') {
        Some(i) if i > 20 => format!("{}…", &cut[..i]),
        _ => format!("{cut}…"),
    }
}

/// The live prompt file, or, when MAVEN_PROMPT_DIR is set (evals and live
/// tests only), a candidate prompt's copy of it, so a new prompt can be
/// measured before the learner's live one changes.
fn prompt_text(live: &str, name: &str) -> String {
    if let Some(dir) = std::env::var("MAVEN_PROMPT_DIR").ok().filter(|d| !d.trim().is_empty()) {
        match std::fs::read_to_string(std::path::Path::new(&dir).join(name)) {
            Ok(t) if !t.trim().is_empty() => return t,
            _ => eprintln!("[maven] MAVEN_PROMPT_DIR has no {name}; using the live one"),
        }
    }
    store::read(live)
}

/// The app's own example lessons (always the current ones, so a newer Maven's
/// examples reach older installs), and separately the lessons you kept yourself
/// from ~/Maven/examples.md. Sections of that file that are one of the app's
/// own examples (an older copy of the defaults) are skipped.
fn examples_texts() -> (String, String) {
    if std::env::var("MAVEN_PROMPT_DIR").ok().is_some_and(|d| !d.trim().is_empty()) {
        return (prompt_text("examples.md", "examples.md"), String::new());
    }
    let built_in = include_str!("../defaults/examples.md");
    (format!("{}\n", built_in.trim_end()), kept_examples(built_in, &store::read("examples.md")))
}

/// Your own sections of examples.md: those whose heading is not one of the app's.
fn kept_examples(built_in: &str, yours: &str) -> String {
    let heading = |sec: &str| sec.lines().next().unwrap_or("").trim().to_string();
    let ours: std::collections::HashSet<String> = built_in.split("\n## Example").skip(1).map(heading).collect();
    let mut out = String::new();
    for sec in yours.split("\n## Example").skip(1) {
        if !ours.contains(&heading(sec)) {
            out.push_str("\n\n## Example");
            out.push_str(sec.trim_end());
        }
    }
    out.trim_start().to_string()
}

/// The system prompt, ordered for prompt caching: what is the same for every
/// learner and every lesson first (core prompt, the app's examples), then what
/// is yours and changes now and then (your objects, kept lessons, me.md). Each
/// group ends in a cache breakpoint, so editing me.md re-sends only the small
/// last group, never the long teaching prompt. Anything that changes per
/// lesson belongs in Block A/B, never here.
pub fn system_parts() -> Vec<llm::Part> {
    let me = store::read("me.md");
    let me = if me.trim().is_empty() { store::sample_profile().to_string() } else { me };
    let core = prompt_text("prompts/core.txt", "core.txt");
    let (built_in, kept) = examples_texts();
    let mut yours = String::new();
    let own: Vec<String> = store::objects().keys().map(|k| k.to_lowercase()).collect();
    if !own.is_empty() {
        yours.push_str(&format!("YOUR OWN SCENE OBJECTS (use these names in \"obj\" too): {}\n\n", own.join(", ")));
    }
    if !kept.trim().is_empty() {
        yours.push_str(&format!("MORE LESSONS THIS LEARNER KEPT (match tone and length)\n{kept}\n\n"));
    }
    yours.push_str(&format!("LEARNER PROFILE (me.md)\n{me}"));
    vec![
        part(core, false),
        part(format!("EXAMPLES OF LESSONS THIS LEARNER LOVED (match tone and length)\n{built_in}"), true),
        part(yours, true),
    ]
}

pub fn block_a(state: &AppState, ctx: &ReadingCtx) -> String {
    let buf = state.buffer.lock();
    let (document, summary) = buf
        .get(&ctx.doc_key)
        .map(|e| (e.document.clone(), e.summary.clone()))
        .unwrap_or_default();
    block_a_text(ctx, &document, summary.as_deref())
}

/// Block A from a document's text (the app reads it from the reading buffer).
pub fn block_a_text(ctx: &ReadingCtx, document: &str, summary: Option<&str>) -> String {
    let document = if document.trim().is_empty() { "(no surrounding text could be read)" } else { document };
    fill(
        &store::read("prompts/block_a.txt"),
        &[
            ("title", if ctx.title.is_empty() { "unknown" } else { &ctx.title }),
            ("location", if ctx.location.is_empty() { "-" } else { &ctx.location }),
            ("app", &ctx.app),
            ("section", &ctx.section),
            ("summary", summary.unwrap_or("none")),
            ("document", document),
        ],
    )
}

pub fn block_b(ctx: &ReadingCtx, mode: &str, selection: &str, board: &str, question: &str, where_text: Option<&str>) -> String {
    let related = store::related_terms(selection, &ctx.title);
    let related = if related.is_empty() {
        "none".to_string()
    } else {
        related
            .iter()
            .map(|k| format!("- {} (kept {}): {}", k.term, k.date, k.summary))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let (before, after) = match where_text {
        Some(w) => (w.to_string(), String::new()),
        None => (last_words(&ctx.before, 80), first_words(&ctx.after, 40)),
    };
    fill(
        &store::read("prompts/block_b.txt"),
        &[
            ("mode", &mode.to_uppercase()),
            ("board", if board.trim().is_empty() { "empty" } else { board }),
            ("question", if question.trim().is_empty() { "none" } else { question }),
            ("related", &related),
            ("screen", &{
                let sc = SCREEN.lock().clone();
                if sc.trim().is_empty() { "(couldn't read the screen: don't mark it, mark the board instead)".to_string() } else { sc }
            }),
            ("recent", &{
                // Skip the newest entry: it is this lesson itself.
                let all = store::recent(13);
                let r = all.rsplit_once('\n').map(|(a, _)| a.to_string()).unwrap_or_default();
                if r.is_empty() { "none yet".to_string() } else { r }
            }),
            ("before", &before),
            ("after", &after),
            ("selection", selection),
        ],
    )
}

// ---------------------------------------------------------------- lesson

#[derive(Deserialize, Debug, Default)]
pub struct Prior {
    pub selection: String,
    pub script: String,
}

#[derive(Deserialize, Debug, Default)]
#[serde(default)]
pub struct LessonArgs {
    pub mode: String,
    pub selection: Option<String>,
    pub question: Option<String>,
    pub board: Option<String>,
    pub prior: Option<Prior>,
    /// Drill-down: text of the parent lesson the new term was picked from.
    pub where_text: Option<String>,
    /// What the learner said right after selecting (which part they want).
    pub focus: Option<String>,
    /// This lesson answers Maven's own clarifying question: don't second-guess the words again.
    pub clarified: bool,
    /// Asked in the middle of another lesson: runs beside it instead of replacing it.
    pub aside: bool,
    /// Small talk ("chat"): the app they were in, read only if the small model
    /// hands the request to the teacher.
    #[serde(skip)]
    pub front: Option<Value>,
}

pub async fn run_lesson(app: AppHandle, id: String, mut args: LessonArgs) {
    let state = app.state::<AppState>();
    let started = Instant::now();
    if args.mode == "chat" {
        let said = args.focus.clone().unwrap_or_default();
        if run_chat(&app, &id, &said, args.aside, started).await {
            return;
        }
        // It needs teaching after all: read the app they were in, as any question does.
        args.mode = "ask".into();
        crate::read_context(&app, &args.front.take().unwrap_or_else(|| json!({}))).await;
    }
    // A question asked in the middle of a lesson: answered beside it, the lesson waits.
    let aside = args.aside;
    let mut session = state.session.lock().clone();
    if session.is_none() && args.mode == "question" {
        // There is nothing it could be about (small talk so far, or the lesson
        // was closed): it is a first question, so read the app they are in.
        if let Some(q) = args.question.take().filter(|q| !q.trim().is_empty()) {
            args.mode = "ask".into();
            args.focus = Some(q);
            let front = crate::asking_app(&app).await;
            crate::read_context(&app, &front).await;
            session = state.session.lock().clone();
        }
    }
    let Some(session) = session else {
        let _ = app.emit("lesson:done", json!({"id": id, "aside": aside, "error": "Select some text and press the hotkey first."}));
        return;
    };
    let mode = if args.mode.is_empty() { "quick".to_string() } else { args.mode.clone() };
    let selection = args.selection.clone().unwrap_or_else(|| session.selection.clone());
    // Remember what was asked. The prompt lists the entries before this one.
    if mode == "question" {
        store::log_recent("question", &session.title, args.question.as_deref().unwrap_or(""));
    } else if mode == "ask" {
        store::log_recent("question", &session.title, args.focus.as_deref().unwrap_or(""));
    } else {
        let focus = args.focus.as_deref().filter(|f| !f.trim().is_empty()).map(|f| format!(" — they said: {f}")).unwrap_or_default();
        store::log_recent(&mode, &session.title, &format!("{}{focus}", selection.chars().take(110).collect::<String>()));
    }

    let route = match route(&state, &mode) {
        Ok(r) => r,
        Err(e) => {
            let _ = app.emit("lesson:done", json!({"id": id, "aside": aside, "error": e.to_string()}));
            return;
        }
    };
    let cfg = store::load_models();
    // Generous floors: hidden thinking shares this limit with the lesson itself.
    let max_tokens = max_tokens_for(&cfg, &mode);

    // What is visible on screen right now (OCR), so screen marks quote only
    // words that are really there. A read under way gets a moment to finish; one
    // that failed, or never started, is not waited for.
    let mut screen = String::new();
    if let Some(native) = state.native.get().cloned() {
        let waited = Instant::now();
        let read = state.screen.settled(Duration::from_millis(1500)).await;
        screen = native.call("screenText", json!({"limit": 4000}), 800).await.ok().and_then(|v| v.as_str().map(String::from)).unwrap_or_default();
        turns::about(&id, |r| {
            r.mode = mode.clone();
            r.model = route.key_name.clone();
            r.screen = read.as_str().into();
            r.screen_wait_ms = waited.elapsed().as_millis() as u64;
            r.screen_error = state.screen.why().chars().take(200).collect();
        });
    }
    // When the screen shows pictures (a diagram, a chart, a photo), the model
    // sees them too, with the line numbers beside the text and each picture
    // tagged, so it can circle a spot inside one. Not when the learner circled
    // something: that picture is already there.
    let mut screen_image: Option<(String, String)> = None;
    let has_pictures = screen.lines().any(|l| l.starts_with("[F"));
    if has_pictures && session.image.is_none() && state.settings.read().screen_vision {
        if let Some(native) = state.native.get().cloned() {
            if let Ok(v) = native.call("screenImage", json!({"maxWidth": 1024}), 1500).await {
                if let Some(img) = v["image"].as_str().filter(|s| !s.is_empty()) {
                    screen_image = Some((v["mime"].as_str().unwrap_or("image/jpeg").to_string(), img.to_string()));
                }
            }
        }
    }
    let screen_parts = |parts: &mut Vec<llm::Part>| {
        if let Some((mime, data)) = &screen_image {
            parts.push(part(SCREEN_IMAGE_NOTE.to_string(), false));
            parts.push(llm::image_part(mime, data));
        }
    };
    // What they said against what is on screen: a likely mishearing ("SSRF"
    // said, "SSR" shown) is flagged so the model asks instead of guessing.
    let heard = if mode == "question" { args.question.clone() } else { args.focus.clone() }.unwrap_or_default();
    let check = if args.clarified {
        None
    } else {
        let visible = format!("{selection}\n{screen}\n{}\n{}\n{}", session.title, last_words(&session.before, 150), first_words(&session.after, 80));
        harness::mishearing_note(&heard, &visible)
    };
    let with_check = |q: &str| match &check {
        Some(note) => format!("{q} {note}"),
        None => q.to_string(),
    };
    // Enough to ask again the same way once they answer a clarifying question.
    let retry = json!({"mode": mode, "selection": selection, "question": args.question, "focus": args.focus, "where_text": args.where_text});
    *SCREEN.lock() = screen;
    let a = block_a(&state, &session);
    let board = args.board.clone().unwrap_or_default();
    let messages = if mode == "question" {
        let prior = args.prior.unwrap_or_default();
        let b0 = block_b(&session, "quick", &prior.selection, "empty", "", None);
        let bq = block_b(&session, "question", &prior.selection, &board, &with_check(args.question.as_deref().unwrap_or("")), None);
        let mut first = vec![part(a, true)];
        if let Some((mime, data)) = &session.image {
            first.push(llm::image_part(mime, data));
        }
        screen_parts(&mut first);
        first.push(part(b0, false));
        vec![
            Msg { role: "user", parts: first },
            Msg { role: "assistant", parts: vec![part(if prior.script.trim().is_empty() { "{}".into() } else { prior.script }, false)] },
            Msg { role: "user", parts: vec![part(bq, false)] },
        ]
    } else {
        let b = block_b(&session, &mode, &selection, &board, &with_check(args.focus.as_deref().unwrap_or("")), args.where_text.as_deref());
        let mut parts = vec![part(a, true)];
        if let Some((mime, data)) = &session.image {
            parts.push(llm::image_part(mime, data));
        }
        screen_parts(&mut parts);
        parts.push(part(b, false));
        vec![Msg { role: "user", parts }]
    };
    let web = state.settings.read().web_search;
    let req = Req { system: system_parts(), messages, max_tokens, web };

    // A new lesson starts on a clean page: the last lesson's marks would point
    // at things this one isn't about. (A question asked beside a running
    // lesson keeps them; the model clears them if it moves elsewhere.)
    if !aside {
        crate::clear_annotations_inner(&app).await;
    }
    let note = match route.note.clone() {
        Some(n) => Some(n),
        None => crate::blind_note(&state).await,
    };
    let _ = app.emit(
        "lesson:start",
        json!({"id": id, "aside": aside, "mode": mode, "selection": selection, "focus": args.focus, "model": route.model.label, "note": note,
               "source": session.source, "title": session.title, "location": session.location}),
    );

    let mut scanner = ObjectScanner::default();
    let mut ttft: Option<u128> = None;
    let mut index = 0usize;
    let app2 = app.clone();
    let id2 = id.clone();
    let mut raw = String::new();
    let mut about: Option<String> = None;
    let mut titled = false;
    // The harness: the plan line says how much to draw (and the lesson is held
    // to it); a clarifying question before any teaching stops the lesson there.
    let mut gate = Gate::new(&mode);
    let (mut led, mut lead_pending) = (false, false);
    // Everything before this (the screen read) is waiting the model never sees.
    let sent_ms = started.elapsed().as_millis() as u64;
    turns::mark(&id, Stage::Sent);
    let result = llm::stream_until(&cfg, &route.model, &route.api_key, &req, |t| {
        if raw.is_empty() {
            turns::mark(&id2, Stage::Text);
        }
        raw.push_str(t);
        for obj in scanner.push(t) {
            // The plan line says whether a question cut in mid-lesson is about that lesson.
            if about.is_none() {
                if let Some(a) = obj.get("about").and_then(Value::as_str) {
                    about = Some(a.trim().to_lowercase());
                }
            }
            // The plan line names the topic: boards are headed with it, never with what was said.
            if !titled && obj.get("plan").is_some() {
                titled = true;
                if let Some(t) = obj.get("title").and_then(Value::as_str).map(topic_title).filter(|t| !t.is_empty()) {
                    // With the subject and level: the lesson's revision page is filed by them.
                    let _ = app2.emit(
                        "lesson:title",
                        json!({"id": id2, "aside": aside, "title": t, "domain": obj.get("domain").and_then(Value::as_str), "level": obj.get("level").and_then(Value::as_str)}),
                    );
                }
            }
            // The first step's words were already spoken (see below): what is
            // left of it is its drawing, shown as it arrives.
            let mut obj = obj;
            let rest_of_lead = lead_pending;
            if lead_pending {
                lead_pending = false;
                if let Some(m) = obj.as_object_mut() {
                    m.remove("say");
                }
            }
            let shown_before = gate.shown;
            for act in gate.feed(obj, lesson_steps) {
                ttft.get_or_insert(started.elapsed().as_millis());
                let step = match act {
                    Act::Step(s) => s,
                    Act::Ask(c) => harness::ask_step(&c),
                };
                turns::mark(&id2, Stage::Step);
                let _ = app2.emit("lesson:step", json!({"id": id2, "aside": aside, "index": index, "step": step}));
                index += 1;
            }
            if rest_of_lead && gate.shown > shown_before {
                gate.shown -= 1; // the words and the drawing are one step of the lesson
            }
            if gate.closed() {
                return false; // the rest waits for their answer
            }
        }
        // Speak from the first sentence: once the first step's "say" is written
        // and the model has moved on to its drawing, the voice starts while the
        // drawing is still being written (a scene can take a couple of seconds).
        if !led && gate.planned.is_some() && gate.shown == 0 && !gate.closed() {
            if let Some((say, tone)) = scanner.partial().and_then(harness::lead_say) {
                led = true;
                let mut first = json!({"say": say});
                if let Some(t) = tone {
                    first["tone"] = json!(t);
                }
                for act in gate.feed(first, lesson_steps) {
                    if let Act::Step(step) = act {
                        ttft.get_or_insert(started.elapsed().as_millis());
                        turns::mark(&id2, Stage::Step);
                        let _ = app2.emit("lesson:step", json!({"id": id2, "aside": aside, "index": index, "step": step}));
                        index += 1;
                        lead_pending = true;
                    }
                }
            }
        }
        true
    })
    .await;
    let (planned, asked, size, trimmed) = (gate.planned, gate.asked, gate.size, gate.trimmed);
    // Keep the model's raw reply of the last lesson, to see what went wrong if one fails.
    let _ = std::fs::create_dir_all(store::path("logs"));
    let _ = std::fs::write(
        store::path("logs/last-lesson.txt"),
        format!(
            "model: {}\nmode: {mode}\ndraw: {}\nsize: {} (trimmed {trimmed})\ncheck: {}\nasked: {}\n\n{raw}",
            route.model.label,
            planned.map(|d| d.as_str()).unwrap_or("(no plan line)"),
            size.map(|s| s.as_str()).unwrap_or("-"),
            check.as_deref().unwrap_or("-"),
            asked.as_ref().map(|c| c.ask.as_str()).unwrap_or("-")
        ),
    );
    // The model answered in plain sentences instead of JSON lines: still teach
    // it out loud, a couple of sentences per step, instead of showing an error.
    if index == 0 && result.is_ok() {
        for say in prose_steps(&raw) {
            ttft.get_or_insert(started.elapsed().as_millis());
            turns::mark(&id, Stage::Step);
            let _ = app.emit("lesson:step", json!({"id": id, "aside": aside, "index": index, "step": {"say": say}}));
            index += 1;
        }
    }

    let total = started.elapsed().as_millis() as u64;
    match result {
        Ok(mut usage) => {
            // We hung up early (a clarifying question): the final counts never came.
            usage.complete_estimate(&req, &raw);
            let free = state.settings.read().gemini_free_tier;
            let c = llm::cost(&route.model, &usage, free);
            let mut row = store::UsageRow {
                ts: chrono::Utc::now().to_rfc3339(),
                mode: mode.clone(),
                model: route.key_name.clone(),
                input: usage.input,
                output: usage.output,
                cache_read: usage.cache_read,
                cache_write: usage.cache_write,
                cost: c,
                ttft_ms: ttft.unwrap_or(0) as u64,
                total_ms: total,
                ..Default::default()
            };
            usage.timing_into(sent_ms, &mut row);
            store::log_usage(&row);
            let clarify = asked.as_ref().map(|c| {
                let mut v = harness::clarify_json(c);
                v["retry"] = retry.clone();
                v
            });
            // The pages a searched answer used (also on lesson:done), for the board and saved revision pages.
            if !usage.sources.is_empty() {
                let _ = app.emit("lesson:sources", json!({"id": id, "aside": aside, "sources": usage.sources}));
            }
            let _ = app.emit(
                "lesson:done",
                json!({"id": id, "aside": aside, "cost": c, "ttft_ms": ttft, "total_ms": total, "usage": usage,
                       "steps": index, "spend": store::month_spend(), "cap": state.settings.read().monthly_cap,
                       "draw": planned.map(|d| d.as_str()), "clarify": clarify, "about": about,
                       "sources": usage.sources, "searches": usage.searches,
                       "error": if index == 0 { Some("The model answered, but not in the lesson format. Try again or switch model.") } else { None }}),
            );
            if asked.is_none() {
                state.lessons_today.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                state.session_terms.lock().push(selection.chars().take(60).collect());
            }
        }
        Err(e) => {
            let _ = app.emit("lesson:done", json!({"id": id, "aside": aside, "error": e.to_string()}));
        }
    }

    // Long PDFs: write the earlier-pages summary once per document, in the background.
    maybe_summarize(app.clone(), session.doc_key.clone(), session.earlier.clone());
}

// ---------------------------------------------------------------- small talk

/// The last few small-talk exchanges (when, what they said, what Maven said),
/// so a chat can carry on for a turn or two. Forgotten after 15 minutes.
static CHAT_LOG: parking_lot::Mutex<Vec<(Instant, String, String)>> = parking_lot::Mutex::new(Vec::new());

/// The small-talk prompt: a few hundred tokens instead of the 22k teaching
/// prompt, with who the learner is and what they studied lately.
pub(crate) fn chat_system() -> String {
    let me = store::read("me.md");
    let me = if me.trim().is_empty() { store::sample_profile().to_string() } else { me };
    let me: String = me.chars().take(1500).collect();
    let recent = store::recent(6);
    let now = chrono::Local::now().format("%A %H:%M");
    format!(
        "{}\nLEARNER PROFILE\n{me}\n\nWHAT THEY STUDIED RECENTLY\n{}\n\nTheir local day and time: {now}.\n",
        include_str!("../defaults/chat.txt"),
        if recent.trim().is_empty() { "nothing yet" } else { recent.as_str() }
    )
}

/// What the small model wrote so far, as complete sentences to speak and the
/// unfinished rest.
pub(crate) fn take_sentences(buf: &mut String, end: bool) -> Vec<String> {
    let mut out = vec![];
    loop {
        let chars: Vec<(usize, char)> = buf.char_indices().collect();
        let cut = chars.windows(2).find(|w| matches!(w[0].1, '.' | '!' | '?') && w[1].1.is_whitespace()).map(|w| w[1].0);
        match cut {
            Some(at) => {
                let s = buf[..at].trim().to_string();
                buf.drain(..at);
                if !s.is_empty() {
                    out.push(s);
                }
            }
            None => break,
        }
    }
    if end {
        let s = buf.trim().to_string();
        buf.clear();
        if !s.is_empty() {
            out.push(s);
        }
    }
    out
}

/// Is this the small model handing the request to the teacher? `Some(true)`
/// yes, `Some(false)` no, `None` too early to tell.
pub(crate) fn handed_off(text: &str) -> Option<bool> {
    let t: String = text.trim_start().trim_start_matches(['[', '*', '"', '`']).chars().take(5).collect::<String>().to_uppercase();
    if t.is_empty() || ("TEACH".starts_with(&t) && t.len() < 5) {
        None
    } else {
        Some(t == "TEACH")
    }
}

/// Small talk, answered by a small fast model with a short prompt: no screen
/// reading, no teaching prompt, and the first sentence is spoken as soon as it
/// is written. Returns false when it should be a lesson after all (the small
/// model said so, or it failed before saying anything): nothing has been shown.
async fn run_chat(app: &AppHandle, id: &str, said: &str, aside: bool, started: Instant) -> bool {
    let state = app.state::<AppState>();
    let Ok(route) = route(&state, "chat") else { return false };
    let cfg = store::load_models();
    let mut messages = vec![];
    {
        let mut log = CHAT_LOG.lock();
        log.retain(|(t, _, _)| t.elapsed() < Duration::from_secs(15 * 60));
        for (_, q, a) in log.iter().rev().take(3).rev() {
            messages.push(Msg { role: "user", parts: vec![part(q.clone(), false)] });
            messages.push(Msg { role: "assistant", parts: vec![part(a.clone(), false)] });
        }
    }
    messages.push(Msg { role: "user", parts: vec![part(said.to_string(), false)] });
    let req = Req { system: vec![part(chat_system(), false)], messages, max_tokens: max_tokens_for(&cfg, "chat"), web: false };

    let mut raw = String::new();
    let mut pending = String::new();
    let mut decided: Option<bool> = None;
    let mut ttft: Option<u128> = None;
    let mut index = 0usize;
    let label = route.model.label.clone();
    let speak = |s: String, index: &mut usize, ttft: &mut Option<u128>| {
        ttft.get_or_insert(started.elapsed().as_millis());
        turns::mark(id, Stage::Step);
        let _ = app.emit("lesson:step", json!({"id": id, "aside": aside, "index": *index, "step": {"say": s, "tone": "friendly"}}));
        *index += 1;
    };
    let sent_ms = started.elapsed().as_millis() as u64;
    turns::about(id, |r| {
        r.mode = "chat".into();
        r.model = route.key_name.clone();
        r.screen = "none".into(); // small talk never waits for the screen
    });
    turns::mark(id, Stage::Sent);
    let result = llm::stream_until(&cfg, &route.model, &route.api_key, &req, |t| {
        if raw.is_empty() {
            turns::mark(id, Stage::Text);
        }
        raw.push_str(t);
        if decided.is_none() {
            decided = handed_off(&raw);
            match decided {
                None => return true,
                Some(true) => return false, // the teacher takes over
                Some(false) => {
                    let _ = app.emit(
                        "lesson:start",
                        json!({"id": id, "aside": aside, "mode": "chat", "selection": "", "focus": said, "model": label, "note": route.note,
                               "source": "none", "title": "", "location": "", "chat": true}),
                    );
                    pending.push_str(&raw);
                }
            }
        } else {
            pending.push_str(t);
        }
        for s in take_sentences(&mut pending, false) {
            speak(s, &mut index, &mut ttft);
        }
        true
    })
    .await;
    let usage = match result {
        Ok(u) => u,
        Err(e) => {
            eprintln!("[maven] small talk: {e}");
            if decided != Some(false) {
                return false; // nothing shown yet: the teacher answers instead
            }
            Default::default()
        }
    };
    let handoff = decided != Some(false);
    if !handoff {
        for s in take_sentences(&mut pending, true) {
            speak(s, &mut index, &mut ttft);
        }
    }
    let mut usage = usage;
    usage.complete_estimate(&req, &raw);
    let free = state.settings.read().gemini_free_tier;
    let c = llm::cost(&route.model, &usage, free);
    let total = started.elapsed().as_millis() as u64;
    let mut row = store::UsageRow {
        ts: chrono::Utc::now().to_rfc3339(),
        mode: if handoff { "chat-handoff".into() } else { "chat".into() },
        model: route.key_name.clone(),
        input: usage.input,
        output: usage.output,
        cache_read: usage.cache_read,
        cache_write: usage.cache_write,
        cost: c,
        ttft_ms: ttft.unwrap_or(0) as u64,
        total_ms: total,
        ..Default::default()
    };
    usage.timing_into(sent_ms, &mut row);
    store::log_usage(&row);
    if handoff {
        return false;
    }
    if index == 0 {
        speak("Hey! What would you like to learn?".into(), &mut index, &mut ttft);
    }
    {
        let mut log = CHAT_LOG.lock();
        log.push((Instant::now(), said.to_string(), raw.trim().to_string()));
        let keep = log.len().saturating_sub(6);
        log.drain(..keep);
    }
    let _ = app.emit(
        "lesson:done",
        json!({"id": id, "aside": aside, "cost": c, "ttft_ms": ttft, "total_ms": total, "usage": usage, "steps": index,
               "spend": store::month_spend(), "cap": state.settings.read().monthly_cap, "draw": "none", "chat": true}),
    );
    true
}

/// Room for a lesson's answer. The model's hidden thinking counts against this
/// limit too (0-2,600 tokens measured on one lesson), and a long think used to
/// cut lessons off after a few steps. The model never sees the limit, so a
/// lesson that fits is unchanged, and only tokens actually written are paid for.
pub fn max_tokens_for(cfg: &store::ModelsConfig, mode: &str) -> u32 {
    let floor = match mode {
        "chat" => 400,
        "quick" | "ask" => 8000,
        "question" => 6000,
        "deeper" | "expert" | "visualize" => 12000,
        _ => 800,
    };
    (*cfg.max_tokens.get(mode).unwrap_or(&500)).max(floor)
}

/// One parsed JSON object from the model -> the lesson steps in it.
/// Accepts the documented `{"say","board","screen"}` lines, steps that only
/// mark the screen, `speech`/`text`/`narration` instead of `say`, and models
/// that wrap everything in one object such as `{"steps":[...]}`.
pub fn lesson_steps(obj: Value) -> Vec<Value> {
    let Value::Object(mut m) = obj else { return vec![] };
    if !m.contains_key("say") {
        for alias in ["speech", "speak", "narration", "text", "spoken"] {
            if let Some(v) = m.get(alias).filter(|v| v.is_string()).cloned() {
                m.insert("say".into(), v);
                break;
            }
        }
    }
    // Spoken text never carries links or citation marks: sources show under the lesson.
    if let Some(say) = m.get("say").and_then(Value::as_str) {
        let clean = strip_links(say);
        if clean != say {
            m.insert("say".into(), Value::String(clean));
        }
    }
    let is_step = m.get("say").and_then(Value::as_str).is_some()
        || m.get("board").is_some_and(Value::is_array)
        || m.get("screen").is_some_and(Value::is_array);
    if is_step {
        return vec![Value::Object(m)];
    }
    // A wrapper: take the first array of objects inside it.
    for v in m.values() {
        if let Some(arr) = v.as_array() {
            if arr.iter().any(Value::is_object) {
                return arr.iter().cloned().flat_map(lesson_steps).collect();
            }
        }
    }
    vec![]
}

/// Take links and citation marks out of a spoken line: "[the 2024 paper](https://…)"
/// becomes "the 2024 paper", "([nasa.gov](https://…))", bare URLs, "【3】" and
/// "[2]" go. A web-searched answer otherwise reads URLs aloud.
pub fn strip_links(s: &str) -> String {
    let looks_like_host = |t: &str| !t.contains(' ') && t.contains('.') && t.rsplit('.').next().is_some_and(|tld| (2..=6).contains(&tld.len()) && tld.chars().all(|c| c.is_ascii_alphabetic()));
    let chars: Vec<char> = s.chars().collect();
    let mut out = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        // [text](http…)  or  [3]
        if c == '[' {
            if let Some(close) = chars[i + 1..].iter().position(|&c| c == ']').map(|p| i + 1 + p) {
                let text: String = chars[i + 1..close].iter().collect();
                if chars.get(close + 1) == Some(&'(') {
                    if let Some(end) = chars[close + 2..].iter().position(|&c| c == ')').map(|p| close + 2 + p) {
                        let target: String = chars[close + 2..end].iter().collect();
                        if target.starts_with("http") {
                            if !looks_like_host(text.trim()) {
                                out.push_str(&text);
                            }
                            i = end + 1;
                            continue;
                        }
                    }
                }
                // A citation number follows a word and a space ("faster [2]"), unlike an index ("a[2]").
                let after_word = out.chars().last().is_none_or(|p| p.is_whitespace() || (p.is_ascii_punctuation() && !matches!(p, ']' | ')' | '_')));
                if after_word && !text.is_empty() && text.chars().all(|c| c.is_ascii_digit() || c == ',' || c == ' ' || c == '-') {
                    i = close + 1;
                    continue;
                }
            }
        }
        // 【3†source】
        if c == '【' {
            if let Some(close) = chars[i..].iter().position(|&c| c == '】') {
                i += close + 1;
                continue;
            }
        }
        // a bare URL
        if c == 'h' && (chars[i..].starts_with(&['h', 't', 't', 'p', ':']) || chars[i..].starts_with(&['h', 't', 't', 'p', 's', ':'])) {
            while i < chars.len() && !chars[i].is_whitespace() && chars[i] != ')' {
                i += 1;
            }
            continue;
        }
        out.push(c);
        i += 1;
    }
    // Leftovers: "()", "( )", a space before punctuation, double spaces.
    let mut t = out.replace("( )", "").replace("()", "");
    for p in [" .", " ,", " ;", " :", " !", " ?"] {
        t = t.replace(p, &p[1..]);
    }
    while t.contains("  ") {
        t = t.replace("  ", " ");
    }
    t.trim().to_string()
}

/// Plain-prose fallback: strip code fences and markdown, group sentences in twos.
fn prose_steps(raw: &str) -> Vec<String> {
    let text: String = raw
        .lines()
        .filter(|l| !l.trim_start().starts_with("```"))
        .map(|l| l.trim().trim_start_matches(['#', '*', '-', '>']).trim())
        .filter(|l| !l.is_empty() && !l.starts_with('{') && !l.starts_with('['))
        .collect::<Vec<_>>()
        .join(" ")
        .replace("**", "");
    let mut out = vec![];
    let mut cur = String::new();
    let mut n = 0;
    for part in text.split_inclusive(['.', '?', '!']) {
        cur.push_str(part);
        n += 1;
        if n == 2 {
            out.push(cur.trim().to_string());
            cur.clear();
            n = 0;
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out.into_iter().filter(|s| s.split_whitespace().count() > 1).take(14).collect()
}

fn maybe_summarize(app: AppHandle, key: String, earlier: String) {
    if earlier.split_whitespace().count() < 300 {
        return;
    }
    {
        let state = app.state::<AppState>();
        let mut buf = state.buffer.lock();
        let Some(e) = buf.get_mut(&key) else { return };
        if e.summary.is_some() || e.summarizing {
            return;
        }
        e.summarizing = true;
    }
    tauri::async_runtime::spawn(async move {
        let state = app.state::<AppState>();
        let text: String = earlier.split_whitespace().take(12000).collect::<Vec<_>>().join(" ");
        let out = utility(
            &state,
            "summary",
            "Summarize the earlier pages of a document a student is reading. At most 200 words, plain prose, keep defined terms and the argument's thread.",
            &text,
        )
        .await;
        let mut buf = state.buffer.lock();
        if let Some(e) = buf.get_mut(&key) {
            e.summarizing = false;
            if let Ok(s) = out {
                e.summary = Some(s.trim().to_string());
            }
        }
    });
}

/// One-shot helper call on the utility model (summaries, interview, Keep metadata).
pub async fn utility(state: &AppState, mode: &str, system: &str, user: &str) -> Result<String> {
    let route = route(state, mode)?;
    let cfg = store::load_models();
    let started = Instant::now();
    let req = Req {
        system: vec![part(system, false)],
        messages: vec![Msg { role: "user", parts: vec![part(user, false)] }],
        max_tokens: *cfg.max_tokens.get("utility").unwrap_or(&400),
        web: false,
    };
    let mut out = String::new();
    let usage = llm::stream(&cfg, &route.model, &route.api_key, &req, |t| out.push_str(t)).await?;
    let free = state.settings.read().gemini_free_tier;
    store::log_usage(&store::UsageRow {
        ts: chrono::Utc::now().to_rfc3339(),
        mode: mode.into(),
        model: route.key_name,
        input: usage.input,
        output: usage.output,
        cache_read: usage.cache_read,
        cache_write: usage.cache_write,
        cost: llm::cost(&route.model, &usage, free),
        ttft_ms: 0,
        total_ms: started.elapsed().as_millis() as u64,
        ..Default::default()
    });
    Ok(out)
}

pub fn first_json(text: &str) -> Option<Value> {
    ObjectScanner::default().push(text).into_iter().next()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steps_accept_wrappers_aliases_and_screen_only() {
        assert_eq!(lesson_steps(json!({"say": "hi"})).len(), 1);
        assert_eq!(lesson_steps(json!({"screen": [{"type": "box", "text": "x"}]})).len(), 1);
        let s = lesson_steps(json!({"speech": "hello"}));
        assert_eq!(s[0]["say"], "hello");
        let w = lesson_steps(json!({"steps": [{"say": "a"}, {"say": "b", "board": []}]}));
        assert_eq!(w.len(), 2);
        assert!(lesson_steps(json!({"type": "box", "id": "b1"})).is_empty());
        // The private plan line is never a step (not spoken, not drawn).
        assert!(lesson_steps(json!({"plan": "sequence of 3 actors, then code"})).is_empty());
    }

    #[test]
    fn a_whole_reply_through_the_gate() {
        use crate::harness::{Act, Gate};
        // the model's reply as it streams, in odd-sized chunks
        let reply = concat!(
            "{\"plan\": \"a fact\", \"draw\": \"none\"}\n",
            "{\"say\": \"A nonce is a number used once.\", \"board\": [{\"type\": \"write\", \"text\": \"nonce\"}]}\n",
            "{\"steps\": [{\"speech\": \"It stops replays.\"}, {\"board\": [{\"type\": \"box\"}]}]}\n"
        );
        let mut scanner = ObjectScanner::default();
        let mut gate = Gate::new("ask");
        let mut said = vec![];
        for chunk in reply.as_bytes().chunks(7) {
            for obj in scanner.push(std::str::from_utf8(chunk).unwrap()) {
                for act in gate.feed(obj, lesson_steps) {
                    match act {
                        Act::Step(s) => {
                            assert!(s.get("board").is_none(), "no drawing in a draw:none answer");
                            said.push(s["say"].as_str().unwrap().to_string());
                        }
                        Act::Ask(_) => panic!("nothing to ask"),
                    }
                }
            }
        }
        assert_eq!(said, vec!["A nonce is a number used once.", "It stops replays."]);

        // a question first: one spoken question, and nothing after it
        let reply = "{\"plan\": \"unsure\", \"ask\": \"SSR or SSRF?\", \"options\": [\"SSR\", \"SSRF\"]}\n{\"say\": \"SSRF is…\"}\n";
        let mut scanner = ObjectScanner::default();
        let mut gate = Gate::new("ask");
        let mut acts = vec![];
        for obj in scanner.push(reply) {
            acts.extend(gate.feed(obj, lesson_steps));
        }
        assert_eq!(acts.len(), 1);
        assert!(matches!(&acts[0], Act::Ask(c) if c.options == vec!["SSR".to_string(), "SSRF".to_string()]));
    }

    #[test]
    fn spoken_lines_lose_links_and_citations() {
        assert_eq!(strip_links("Voyager 1 is about 25 billion km away ([nasa.gov](https://science.nasa.gov/x))."), "Voyager 1 is about 25 billion km away.");
        assert_eq!(strip_links("See [the 2024 paper](https://arxiv.org/abs/1) for more [2]."), "See the 2024 paper for more.");
        assert_eq!(strip_links("Read it at https://example.com/a?b=1 today"), "Read it at today");
        assert_eq!(strip_links("Python 3.14 shipped in October【4†source】."), "Python 3.14 shipped in October.");
        assert_eq!(strip_links("A list a[i] stays a[i], a[2] stays, and f(x) stays."), "A list a[i] stays a[i], a[2] stays, and f(x) stays.");
        let say = "Plain words stay exactly as they are.";
        assert_eq!(strip_links(say), say);
    }

    #[test]
    fn small_talk_speaks_sentence_by_sentence() {
        let mut b = String::from("Going well, thanks! What are we");
        assert_eq!(take_sentences(&mut b, false), vec!["Going well, thanks!"]);
        assert_eq!(b, " What are we");
        b.push_str(" learning today? Maybe more on heaps");
        assert_eq!(take_sentences(&mut b, false), vec!["What are we learning today?"]);
        assert_eq!(take_sentences(&mut b, true), vec!["Maybe more on heaps"]);
        assert!(b.is_empty());
        // the hand-off word, even split across chunks
        assert_eq!(handed_off(""), None);
        assert_eq!(handed_off("TE"), None);
        assert_eq!(handed_off("TEACH"), Some(true));
        assert_eq!(handed_off(" [TEACH]"), Some(true));
        assert_eq!(handed_off("teach"), Some(true));
        assert_eq!(handed_off("Teaching is fun"), Some(true)); // close enough: the teacher answers
        assert_eq!(handed_off("Hey!"), Some(false));
        assert_eq!(handed_off("T"), None);
        assert_eq!(handed_off("Tired? Me too."), Some(false));
    }

    #[test]
    fn prose_becomes_spoken_steps() {
        let p = prose_steps("```\n## CSRF\nIt tricks your browser. The cookie goes along. So the bank trusts it!\n```");
        assert_eq!(p, vec!["CSRF It tricks your browser. The cookie goes along.".to_string(), "So the bank trusts it!".to_string()]);
    }
}

#[cfg(test)]
mod examples_tests {
    use super::kept_examples;

    #[test]
    fn only_your_own_examples_are_kept_apart_from_the_built_in_ones() {
        let built = "# Lessons\n\n## Example: \"a\"\nA1\n\n## Example: \"b\"\nB1\n";
        let yours = "# Lessons\n\n## Example: \"a\"\nold A\n\n## Example: \"mine\" (kept)\nM1\n";
        let k = kept_examples(built, yours);
        assert!(k.starts_with("## Example: \"mine\"") && k.contains("M1"));
        assert!(!k.contains("old A") && !k.contains("A1") && !k.contains("B1"));
        assert_eq!(kept_examples(built, ""), "");
    }

    /// The learner waits in silence until the first sentence is written: every
    /// example must show the order the prompt asks for (a few words of setup,
    /// a short opening with no drawing, and only then the full plan).
    #[test]
    fn the_examples_speak_before_they_plan() {
        use super::*;
        let mut taught = 0;
        for sec in include_str!("../defaults/examples.md").split("\n## Example").skip(1) {
            let name = sec.lines().next().unwrap_or("");
            let lines = ObjectScanner::default().push(sec);
            let mut gate = Gate::new("ask");
            if lines[0].get("ask").is_some() {
                continue;
            }
            assert!(gate.feed(lines[0].clone(), lesson_steps).is_empty(), "{name}");
            assert!(lines[0]["plan"].as_str().unwrap().split_whitespace().count() <= 8, "{name}: the setup line is a few words");
            assert!(lines[0]["title"].is_string() && gate.planned.is_some(), "{name}");
            let words = lines[1]["say"].as_str().unwrap().split_whitespace().count();
            assert!((8..=16).contains(&words) && lines[1].get("board").is_none(), "{name}: a short opening ({words} words)");
            assert_eq!(gate.feed(lines[1].clone(), lesson_steps).len(), 1, "{name}");
            // the full plan is private: nothing of it is shown, and the drawing level stays
            let level = gate.planned;
            if lines[2].get("plan").is_some() {
                assert!(gate.feed(lines[2].clone(), lesson_steps).is_empty(), "{name}");
                assert_eq!(gate.planned, level, "{name}");
            }
            assert!(lines[3..].iter().all(|l| l.get("plan").is_none()), "{name}");
            taught += 1;
        }
        assert!(taught >= 8);
    }
}
