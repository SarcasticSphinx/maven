//! Everything MAVEN keeps on disk lives in ~/Maven as plain files you can open
//! in any editor (or point at from an Obsidian vault). Nothing about a lesson is
//! written here unless you press Keep.

use anyhow::Result;
use chrono::{Datelike, Local, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;

pub const KEYCHAIN_SERVICE: &str = "com.toha.maven";
pub const PROVIDERS: [&str; 5] = ["anthropic", "openrouter", "groq", "gemini", "openai"];

pub fn root() -> PathBuf {
    dirs::home_dir().expect("home dir").join("Maven")
}
pub fn path(name: &str) -> PathBuf {
    root().join(name)
}

/// Create ~/Maven and seed defaults the first time. Existing files are never overwritten.
pub fn ensure() -> Result<()> {
    fs::create_dir_all(root().join("prompts"))?;
    fs::create_dir_all(root().join("notes"))?;
    let seeds: [(&str, &str); 6] = [
        ("prompts/core.txt", include_str!("../defaults/core.txt")),
        ("prompts/block_a.txt", include_str!("../defaults/block_a.txt")),
        ("prompts/block_b.txt", include_str!("../defaults/block_b.txt")),
        ("examples.md", include_str!("../defaults/examples.md")),
        ("voice-words.txt", include_str!("../defaults/voice-words.txt")),
        ("models.json", include_str!("../defaults/models.json")),
    ];
    for (name, body) in seeds {
        let p = path(name);
        if !p.exists() {
            fs::write(p, body)?;
        }
    }
    refresh_prompt("core", include_str!("../defaults/core.txt"))?;
    refresh_prompt("block_b", include_str!("../defaults/block_b.txt"))?;
    for name in ["knowledge.jsonl", "usage.jsonl"] {
        let p = path(name);
        if !p.exists() {
            fs::write(p, "")?;
        }
    }
    install_extension()?;
    // Your own 3D objects for the board's scenes (the built-in library ships inside the app).
    fs::create_dir_all(root().join("objects"))?;
    for (name, body) in [
        ("objects/README.md", include_str!("../defaults/objects/README.md")),
        ("objects/_example.json", include_str!("../defaults/objects/_example.json")),
    ] {
        let p = path(name);
        if !p.exists() {
            fs::write(p, body)?;
        }
    }
    // The natural-voice server script; the voice itself is installed by scripts/install-voice.sh.
    fs::create_dir_all(root().join("voice"))?;
    let tts = root().join("voice/maven_tts.py");
    let body = include_str!("../defaults/maven_tts.py");
    if fs::read_to_string(&tts).map(|b| b != body).unwrap_or(true) {
        fs::write(tts, body)?;
    }
    prune_usage();
    Ok(())
}

/// FNV-1a: a stable fingerprint of a prompt file (std's hasher may change between Rust versions).
fn fingerprint(s: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{h:016x}")
}

/// Keep ~/Maven/prompts/<name>.txt (core, block_b) in step with the app's own
/// prompt unless you've edited it. `.<name>.seed` remembers which default was
/// last written: an untouched copy is replaced by a newer default; an edited
/// one is kept. A copy from before this marker existed is saved as
/// <name>.before-update.txt and replaced once, so older installs get the new prompt.
fn refresh_prompt(name: &str, default: &str) -> Result<()> {
    let live = path(&format!("prompts/{name}.txt"));
    let seed = path(&format!("prompts/.{name}.seed"));
    let want = fingerprint(default);
    let current = fs::read_to_string(&live).unwrap_or_default();
    let marked = fs::read_to_string(&seed).ok().map(|s| s.trim().to_string());
    let replace = match &marked {
        Some(m) if *m == want => false,                      // already this default
        Some(m) => fingerprint(&current) == *m,              // untouched older default: update
        None => {
            if !current.is_empty() && current != default {
                fs::write(path(&format!("prompts/{name}.before-update.txt")), &current)?;
            }
            true
        }
    };
    if replace {
        fs::write(&live, default)?;
    }
    if replace || marked.is_none() {
        fs::write(&seed, &want)?;
    }
    Ok(())
}

/// The browser extensions ship inside the app and are unpacked to ~/Maven:
/// `extension` for Chrome, Arc, Brave, Edge (Load unpacked) and
/// `extension-firefox` for Firefox (about:debugging, or a signed .xpi).
/// Both share the page script; only the manifest and background differ.
/// Files are rewritten only when they changed.
fn install_extension() -> Result<()> {
    let shared: [(&str, &[u8]); 3] = [
        ("content.js", include_bytes!("../../extension/content.js")),
        ("Readability.js", include_bytes!("../../extension/Readability.js")),
        ("icon128.png", include_bytes!("../../extension/icon128.png")),
    ];
    let chrome: [(&str, &[u8]); 2] = [
        ("manifest.json", include_bytes!("../../extension/manifest.json")),
        ("background.js", include_bytes!("../../extension/background.js")),
    ];
    let firefox: [(&str, &[u8]); 2] = [
        ("manifest.json", include_bytes!("../../extension-firefox/manifest.json")),
        ("background.js", include_bytes!("../../extension-firefox/background.js")),
    ];
    for (folder, own) in [("extension", chrome), ("extension-firefox", firefox)] {
        let dir = root().join(folder);
        fs::create_dir_all(&dir)?;
        for (name, body) in own.iter().chain(shared.iter()) {
            let p = dir.join(name);
            if fs::read(&p).map(|b| b != *body).unwrap_or(true) {
                fs::write(p, body)?;
            }
        }
    }
    Ok(())
}

/// Your own scene objects: ~/Maven/objects/*.json, keyed by file name (without
/// .json). Files starting with "_" or "." are skipped, so the example stays out
/// of lessons until you copy it to a real name. Size and count are capped.
pub fn objects() -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let Ok(rd) = fs::read_dir(root().join("objects")) else { return out };
    let mut files: Vec<_> = rd.flatten().map(|e| e.path()).collect();
    files.sort();
    for p in files {
        if out.len() >= 200 {
            break;
        }
        if p.extension().and_then(|x| x.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = p.file_stem().and_then(|x| x.to_str()) else { continue };
        if stem.starts_with('_') || stem.starts_with('.') || stem.len() > 60 {
            continue;
        }
        if fs::metadata(&p).map(|m| m.len() > 256 * 1024).unwrap_or(true) {
            continue;
        }
        if let Ok(body) = fs::read_to_string(&p) {
            out.insert(stem.to_string(), body);
        }
    }
    out
}

pub fn read(name: &str) -> String {
    fs::read_to_string(path(name)).unwrap_or_default()
}

pub fn sample_profile() -> &'static str {
    include_str!("../defaults/me.sample.md")
}

// ---------------------------------------------------------------- settings

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Routing {
    pub quick: String,
    pub question: String,
    pub deeper: String,
    pub expert: String,
    pub utility: String,
    /// "Visualize" lessons: planning a rich 3D scene is where a stronger model pays off.
    pub visualize: String,
    /// Small talk ("hey, how's it going"): a small fast model with a short
    /// prompt. It hands anything that needs teaching to the lesson models.
    pub chat: String,
}
impl Default for Routing {
    fn default() -> Self {
        Self {
            quick: "haiku".into(),
            question: "haiku".into(),
            deeper: "haiku".into(),
            // The same cheap model, allowed to think first: Sonnet and Sol cost 20x more.
            expert: "haiku-think".into(),
            utility: "haiku".into(),
            visualize: "haiku-think".into(),
            chat: "or-nano".into(),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub hotkey: String,
    pub voice: String,
    pub speed: f64,
    pub quiet: bool,
    pub pronunciations: BTreeMap<String, String>,
    pub monthly_cap: f64,
    pub notes_dir: String,
    pub denylist: Vec<String>,
    pub routing: Routing,
    pub annotations: bool,
    pub theme: String,
    pub gemini_free_tier: bool,
    pub onboarded: bool,
    pub last_learning_question: String,
    pub launch_at_login: bool,
    /// Ctrl+Option is active.
    pub lasso: bool,
    /// What Ctrl+Option does: "lasso" (circle on screen) or "text" (explain the selected text).
    pub capture_mode: String,
    /// Listen for a moment after selecting, so you can say which part you want.
    pub listen: bool,
    /// Text boxes listen by default (follow-up questions, answers): talk instead of typing.
    pub voice_input: bool,
    /// Talk over Maven to interrupt it (it listens while speaking, ignoring its own voice).
    pub barge_in: bool,
    /// Colour of your pointer while circling with Ctrl+Option (CSS colour).
    pub cursor_color: String,
    /// Lessons may search the web when a question needs fresh or checkable facts.
    pub web_search: bool,
    /// When the screen shows pictures (diagrams, charts), a small picture of it
    /// goes with the question so Maven can mark inside them.
    pub screen_vision: bool,
}
impl Default for Settings {
    fn default() -> Self {
        let mut p = BTreeMap::new();
        p.insert("SQL".into(), "sequel".into());
        p.insert("nginx".into(), "engine-x".into());
        p.insert("RUET".into(), "roo-et".into());
        Self {
            // Windows keeps Alt + Space for every window's system menu.
            hotkey: if cfg!(windows) { "Control+Alt+Space" } else { "Alt+Space" }.into(),
            voice: String::new(),
            speed: 1.0,
            quiet: false,
            pronunciations: p,
            monthly_cap: 5.0,
            notes_dir: String::new(),
            denylist: vec!["1Password".into(), "Bitwarden".into(), "Keychain Access".into()],
            routing: Routing::default(),
            annotations: true,
            theme: "auto".into(),
            gemini_free_tier: false,
            onboarded: false,
            last_learning_question: String::new(),
            launch_at_login: false,
            lasso: true,
            capture_mode: "lasso".into(),
            listen: true,
            voice_input: true,
            barge_in: true,
            cursor_color: "#F24822".into(),
            web_search: true,
            screen_vision: true,
        }
    }
}

pub fn load_settings() -> Settings {
    serde_json::from_str(&read("settings.json")).unwrap_or_default()
}
pub fn save_settings(s: &Settings) -> Result<()> {
    fs::write(path("settings.json"), serde_json::to_string_pretty(s)?)?;
    Ok(())
}

pub fn notes_dir(s: &Settings) -> PathBuf {
    if s.notes_dir.trim().is_empty() {
        root().join("notes")
    } else {
        PathBuf::from(shellexpand(&s.notes_dir))
    }
}
fn shellexpand(p: &str) -> String {
    if let Some(rest) = p.strip_prefix("~/") {
        dirs::home_dir().unwrap().join(rest).to_string_lossy().into()
    } else {
        p.into()
    }
}

// ---------------------------------------------------------------- models.json

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct ModelDef {
    pub provider: String,
    pub id: String,
    pub label: String,
    pub input: f64,
    pub output: f64,
    #[serde(default)]
    pub cache_read: Option<f64>,
    #[serde(default)]
    pub cache_write: Option<f64>,
    #[serde(default)]
    pub extra: Option<Value>,
    #[serde(default)]
    pub free_tier: bool,
    /// Same model as this key, reached through another provider (e.g. OpenRouter).
    /// Routing uses it when you have no key for the original.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub same_as: Option<String>,
    /// Send Anthropic-style cache_control breakpoints on an OpenAI-compatible
    /// endpoint (OpenRouter passes them through to Claude).
    #[serde(default)]
    pub cache_control: bool,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct ProviderDef {
    pub label: String,
    pub base: String,
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct ModelsConfig {
    pub providers: BTreeMap<String, ProviderDef>,
    pub models: BTreeMap<String, ModelDef>,
    pub max_tokens: BTreeMap<String, u32>,
    /// How a lesson looks things up on the web when it needs to.
    #[serde(default)]
    pub web_search: WebSearch,
}

/// OpenRouter web search for lessons. Exa with 3 short results keeps a
/// searched answer around 1-2 cents ($0.007 per search plus the results read
/// as input); lessons that don't search cost nothing extra.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct WebSearch {
    pub engine: String,
    pub max_results: u32,
    /// Across all searches in one answer.
    pub max_total_results: u32,
    /// "low" | "medium" | "high": how much of each page the model reads.
    pub context: String,
}
impl Default for WebSearch {
    fn default() -> Self {
        Self { engine: "exa".into(), max_results: 3, max_total_results: 6, context: "low".into() }
    }
}

fn default_models() -> ModelsConfig {
    serde_json::from_str(include_str!("../defaults/models.json")).unwrap()
}

/// Your ~/Maven/models.json wins for everything it lists; providers and models
/// added in newer MAVEN versions are filled in from the built-in defaults.
pub fn load_models() -> ModelsConfig {
    let defaults = default_models();
    let Ok(cfg) = serde_json::from_str::<ModelsConfig>(&read("models.json")) else { return defaults };
    fill_models(cfg, defaults)
}

fn fill_models(mut cfg: ModelsConfig, defaults: ModelsConfig) -> ModelsConfig {
    for (k, v) in defaults.providers {
        cfg.providers.entry(k).or_insert(v);
    }
    for (k, v) in defaults.models {
        // An older file has no word on thinking, and Haiku then thinks for
        // seconds before every answer. Write "extra": {} to keep it that way.
        if let Some(mine) = cfg.models.get_mut(&k) {
            if mine.extra.is_none() && mine.id == v.id {
                mine.extra = v.extra;
            }
            continue;
        }
        cfg.models.insert(k, v);
    }
    for (k, v) in defaults.max_tokens {
        cfg.max_tokens.entry(k).or_insert(v);
    }
    cfg
}

// ---------------------------------------------------------------- usage log (no text content)

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct UsageRow {
    pub ts: String,
    pub mode: String,
    pub model: String,
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub cost: f64,
    pub ttft_ms: u64,
    pub total_ms: u64,
    /// Where the wait went, in ms after the lesson started (absent in older
    /// rows): the request sent (screen read done), the first byte of the reply,
    /// the first hidden reasoning, the first visible text. `ttft_ms` is the
    /// first step shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sent_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_byte_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_think_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first_text_ms: Option<u64>,
    /// Hidden reasoning tokens (counted in `output`), when the provider reports them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<u64>,
    /// Which upstream served it (OpenRouter names one).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
}

/// One answer's waits (see turns.rs), next to usage.jsonl. Only times, no words.
pub fn log_turn(row: &crate::turns::Row) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path("turns.jsonl")) {
        let _ = writeln!(f, "{}", serde_json::to_string(row).unwrap_or_default());
    }
}

pub fn log_usage(row: &UsageRow) {
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path("usage.jsonl")) {
        let _ = writeln!(f, "{}", serde_json::to_string(row).unwrap_or_default());
    }
}

/// A rolling memory of what the learner asked Maven about lately (last 40
/// lessons and questions), so lessons build on each other and adapt to what
/// they keep coming back to. Lives in ~/Maven/recent.jsonl; delete it to forget.
pub fn log_recent(kind: &str, title: &str, text: &str) {
    let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(160).collect();
    if text.is_empty() {
        return;
    }
    let row = serde_json::json!({"ts": Utc::now().to_rfc3339(), "kind": kind, "title": title.chars().take(80).collect::<String>(), "text": text});
    let mut lines: Vec<String> = read("recent.jsonl").lines().map(String::from).filter(|l| !l.trim().is_empty()).collect();
    lines.push(row.to_string());
    let keep = lines.len().saturating_sub(40);
    let _ = fs::write(path("recent.jsonl"), lines[keep..].join("\n") + "\n");
}

/// The latest `n` entries, oldest first, as prompt lines.
pub fn recent(n: usize) -> String {
    let rows: Vec<serde_json::Value> = read("recent.jsonl").lines().filter_map(|l| serde_json::from_str(l).ok()).collect();
    let from = rows.len().saturating_sub(n);
    rows[from..]
        .iter()
        .map(|r| {
            let day = r["ts"].as_str().unwrap_or("").get(..10).unwrap_or("");
            let what = if r["kind"] == "question" { "asked" } else { "explained" };
            let title = r["title"].as_str().unwrap_or("");
            let in_doc = if title.is_empty() { String::new() } else { format!(" (in \"{title}\")") };
            format!("- {day} {what}: \"{}\"{in_doc}", r["text"].as_str().unwrap_or(""))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn usage_rows() -> Vec<UsageRow> {
    read("usage.jsonl").lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

/// Whether caching the teaching prompt for 12 hours pays for you. Through
/// OpenRouter, GPT-6.2 Sol's automatic cache bills the first, uncached request
/// at the plain input price (seen in usage.jsonl), and a break of over 30
/// minutes starts cold again. A 12-hour cache costs 2.5x the input price to
/// write, once. This replays your last two weeks of lessons under both and
/// says whether 12 hours is cheaper; with too little history, it isn't used.
pub fn long_cache_pays() -> bool {
    let now = Utc::now();
    let times: Vec<i64> = usage_rows()
        .iter()
        // Only calls that carried the long teaching prompt (lessons, not small utility calls).
        .filter(|r| r.input + r.cache_read + r.cache_write >= 4000)
        .filter_map(|r| chrono::DateTime::parse_from_rfc3339(&r.ts).ok())
        .map(|t| t.with_timezone(&Utc))
        .filter(|t| now.signed_duration_since(*t).num_days() < 14)
        .map(|t| t.timestamp())
        .collect();
    long_cache_now(&times, now.timestamp())
}

/// Whether the call made now should use the 12-hour cache, after lessons at
/// these times. Once one has been written it is used until it runs out: the
/// lesson that wrote it is itself a new entry in the history and could tip the
/// sum the other way, so the next question used to store everything again and
/// leave the 12-hour copy, already paid for, unread.
fn long_cache_now(times: &[i64], now: i64) -> bool {
    const LIFE: i64 = 12 * 3600;
    let mut written: Option<i64> = None;
    for (i, &t) in times.iter().enumerate() {
        // What was decided for the lesson at `t`, from the lessons before it.
        if written.is_none_or(|w| t - w >= LIFE) && long_cache_pays_for(&times[..i]) {
            written = Some(t);
        }
    }
    written.is_some_and(|w| now - w < LIFE) || long_cache_pays_for(times)
}

/// For lessons at these times (unix seconds, oldest first).
pub fn long_cache_pays_for(times: &[i64]) -> bool {
    if times.len() < 4 {
        return false;
    }
    let (mut cold_starts, mut writes_12h) = (0u32, 0u32);
    let (mut last, mut written_12h) = (i64::MIN / 2, i64::MIN / 2);
    for &t in times {
        // The automatic cache lives on while you keep using it; a 12-hour one
        // is counted from when it was written.
        if t - last > 30 * 60 {
            cold_starts += 1;
        }
        if t - written_12h > 12 * 3600 {
            writes_12h += 1;
            written_12h = t;
        }
        last = t;
    }
    // Ties go to 12h: same cost, and the first answer after a break is faster.
    writes_12h as f64 * 2.5 <= cold_starts as f64
}

/// Usage-log modes of Maven's own test runs (evals, self-tests, benchmarks).
/// They are logged with their cost but are not the learner's spending, so the
/// monthly cap and its budget guard leave them out.
pub fn is_dev_mode(mode: &str) -> bool {
    matches!(mode, "eval" | "eval-judge" | "selftest" | "chat-test" | "live-test" | "benchmark")
}

/// What the learner spent this month (Maven's own test runs not counted).
pub fn month_spend() -> f64 {
    let now = Utc::now();
    usage_rows()
        .iter()
        .filter(|r| !is_dev_mode(&r.mode))
        .filter(|r| {
            chrono::DateTime::parse_from_rfc3339(&r.ts)
                .map(|t| t.year() == now.year() && t.month() == now.month())
                .unwrap_or(false)
        })
        .map(|r| r.cost)
        .sum()
}

/// Rolling 90 days.
fn prune_usage() {
    let cutoff = Utc::now() - chrono::Duration::days(90);
    for file in ["usage.jsonl", "turns.jsonl"] {
        let kept: Vec<String> = read(file)
            .lines()
            .filter(|l| {
                serde_json::from_str::<Value>(l)
                    .ok()
                    .and_then(|r| chrono::DateTime::parse_from_rfc3339(r["ts"].as_str()?).ok())
                    .is_some_and(|t| t > cutoff)
            })
            .map(String::from)
            .collect();
        if !kept.is_empty() {
            let _ = fs::write(path(file), kept.join("\n") + "\n");
        }
    }
}

// ---------------------------------------------------------------- knowledge memory

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct KnownTerm {
    pub term: String,
    pub date: String,
    pub summary: String,
    #[serde(default)]
    pub tags: Vec<String>,
}

pub fn knowledge() -> Vec<KnownTerm> {
    read("knowledge.jsonl").lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

pub fn add_knowledge(t: &KnownTerm) -> Result<()> {
    let mut f = OpenOptions::new().create(true).append(true).open(path("knowledge.jsonl"))?;
    writeln!(f, "{}", serde_json::to_string(t)?)?;
    Ok(())
}

const STOP: &[&str] = &[
    "the", "and", "for", "that", "this", "with", "from", "are", "was", "were", "you", "your", "its", "into",
    "but", "not", "have", "has", "had", "how", "why", "what", "when", "which", "who", "can", "will", "about",
];

pub fn words(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 3 && !STOP.contains(w))
        .map(String::from)
        .collect()
}

/// Plain keyword overlap, no embeddings (v1). Up to 5 lines.
pub fn related_terms(selection: &str, title: &str) -> Vec<KnownTerm> {
    let sel: Vec<String> = words(&format!("{selection} {title}"));
    let mut scored: Vec<(usize, KnownTerm)> = knowledge()
        .into_iter()
        .map(|k| {
            let kw = words(&format!("{} {}", k.term, k.tags.join(" ")));
            let score = kw.iter().filter(|w| sel.contains(w)).count()
                + if selection.to_lowercase().contains(&k.term.to_lowercase()) { 3 } else { 0 };
            (score, k)
        })
        .filter(|(s, _)| *s > 0)
        .collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0));
    scored.into_iter().take(5).map(|(_, k)| k).collect()
}

pub fn today() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.to_lowercase().chars() {
        if c.is_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').chars().take(48).collect::<String>().trim_matches('-').to_string()
}

// ---------------------------------------------------------------- keys (macOS Keychain)

pub fn get_key(provider: &str) -> Option<String> {
    keyring::Entry::new(KEYCHAIN_SERVICE, provider)
        .ok()?
        .get_password()
        .ok()
        .filter(|k| !k.trim().is_empty())
}

/// Which provider a pasted key belongs to, judged by its prefix.
pub fn provider_for_key(key: &str) -> Option<&'static str> {
    let k = key.trim();
    if k.starts_with("sk-or-") {
        Some("openrouter")
    } else if k.starts_with("sk-ant-") {
        Some("anthropic")
    } else if k.starts_with("gsk_") {
        Some("groq")
    } else if k.starts_with("AIza") {
        Some("gemini")
    } else if k.starts_with("sk-") {
        Some("openai")
    } else {
        None
    }
}

pub fn set_key(provider: &str, key: &str) -> Result<()> {
    let e = keyring::Entry::new(KEYCHAIN_SERVICE, provider)?;
    if key.trim().is_empty() {
        let _ = e.delete_credential();
    } else {
        e.set_password(key.trim())?;
    }
    Ok(())
}

#[cfg(test)]
mod cache_ttl_tests {
    use super::{long_cache_now, long_cache_pays_for};

    const MIN: i64 = 60;
    const HOUR: i64 = 3600;
    const DAY: i64 = 24 * HOUR;

    #[test]
    fn one_sitting_a_day_keeps_automatic_caching() {
        // Every day: four questions a few minutes apart, then nothing until tomorrow.
        let times: Vec<i64> = (0..5).flat_map(|d| (0..4).map(move |i| d * DAY + i * 5 * MIN)).collect();
        assert!(!long_cache_pays_for(&times));
    }

    #[test]
    fn coming_back_after_breaks_the_same_day_pays_for_12_hours() {
        // Every day: morning, after lunch and evening sessions.
        let times: Vec<i64> = (0..5).flat_map(|d| [0, 10 * MIN, 4 * HOUR, 4 * HOUR + 5 * MIN, 9 * HOUR].map(|o| d * DAY + o)).collect();
        assert!(long_cache_pays_for(&times));
    }

    #[test]
    fn a_12_hour_cache_is_used_once_it_has_been_paid_for() {
        // Five separate sittings in two days: 12 hours pays, by the narrowest margin.
        let mut times: Vec<i64> = vec![0, HOUR, 2 * HOUR, DAY, DAY + HOUR];
        let ask = 2 * DAY;
        assert!(long_cache_now(&times, ask));
        // That lesson wrote the cache. Seconds later the bare sum says no...
        times.push(ask);
        assert!(!long_cache_pays_for(&times));
        // ...but the copy is there, and is read for as long as it lives.
        assert!(long_cache_now(&times, ask + 8));
        assert!(long_cache_now(&times, ask + 11 * HOUR));
        assert!(!long_cache_now(&times, ask + 13 * HOUR));
        // Someone it never paid for never gets one.
        let daily: Vec<i64> = (0..5).flat_map(|d| (0..4).map(move |i| d * DAY + i * 5 * MIN)).collect();
        assert!(!long_cache_now(&daily, 5 * DAY));
        assert!(!long_cache_now(&[], 0));
    }

    #[test]
    fn too_little_history_uses_the_default() {
        assert!(!long_cache_pays_for(&[]));
        assert!(!long_cache_pays_for(&[0, 2 * HOUR, 4 * HOUR]));
    }
}

#[cfg(test)]
mod model_tests {
    use super::*;

    #[test]
    fn everyday_models_are_cheap_and_do_not_think_first() {
        let cfg = default_models();
        let r = Routing::default();
        for k in [&r.quick, &r.question, &r.deeper, &r.expert, &r.utility, &r.visualize, &r.chat] {
            let m = &cfg.models[k];
            assert!(m.input + m.output < 2.0, "{k} is too expensive for a default");
        }
        assert_eq!(cfg.models["haiku"].extra.as_ref().unwrap()["thinking"]["type"], "disabled");
        assert_eq!(cfg.models["or-haiku"].extra.as_ref().unwrap()["reasoning"]["enabled"], false);
        assert_eq!(cfg.models["or-haiku-think"].same_as.as_deref(), Some("haiku-think"));
    }

    #[test]
    fn an_older_models_file_gets_the_thinking_setting_but_keeps_your_edits() {
        let mut old = default_models();
        old.models.get_mut("or-haiku").unwrap().extra = None;
        old.models.get_mut("haiku").unwrap().extra = Some(serde_json::json!({}));
        old.models.get_mut("or-nano").unwrap().input = 9.0;
        old.models.remove("or-luna");
        let cfg = fill_models(old, default_models());
        assert_eq!(cfg.models["or-haiku"].extra.as_ref().unwrap()["reasoning"]["enabled"], false);
        assert_eq!(cfg.models["haiku"].extra, Some(serde_json::json!({})));
        assert_eq!(cfg.models["or-nano"].input, 9.0);
        assert!(cfg.models.contains_key("or-luna"));
    }
}
