//! `Maven --eval <questions.json> <out-dir>`: Maven's lesson eval.
//!
//! Every question in the set runs through the same prompt, model routing and
//! harness as the app (the live test's `run_case`). Each lesson then gets coded
//! checks that cost nothing (did it ask instead of teach, run out of tokens,
//! draw the kind of picture the question needs, title its plot axes, scatter
//! windows across the screen, overload steps, name what it draws...), and,
//! optionally, a rubric score from judge models of another family (OpenRouter
//! ids), with a stronger tie-breaker only where the judges disagree. Writes one
//! JSON per question plus summary.json and summary.md. Spend is logged as
//! "eval" / "eval-judge" and counts toward the monthly cap like any lesson.
//!
//! Knobs (environment):
//!   MAVEN_CASES=id,id   MAVEN_GROUPS=engineering,...   MAVEN_LIMIT=n
//!   MAVEN_EVAL_BUDGET=0.30   dollars: no lesson or judge call starts past it
//!   MAVEN_JUDGES=openai/gpt-6-luna,deepseek/deepseek-v4.1-flash
//!   MAVEN_TIEBREAK=google/gemini-3.8-flash   only where the judges disagree
//!   MAVEN_EVAL_REPLAY=<dir>   use <dir>/<id>.txt as the model's reply (no spend)
//!   MAVEN_JUDGE_DRY=1         save each judge prompt in <out>/prompts/ instead of calling
//!   MAVEN_PROMPT_DIR=<dir>    teach with a candidate prompt (<dir>/core.txt, <dir>/examples.md)
//!                             instead of the live one in ~/Maven/prompts
//!   MAVEN_EVAL_RESUME=1       keep lessons already finished in <out>/cases/ (no spend), rescored
//!                             with this run's rule (tie-breaker verdicts dropped if it has none)
//!   MAVEN_MODEL=or-luna       teach with this models.json model instead of the routed one
//!   plus the live test's MAVEN_REASONING and MAVEN_UPSTREAM (one host).

use crate::harness::{self, Act, Gate};
use crate::lesson;
use crate::llm::{self, part, Msg, ObjectScanner, Req};
use crate::selftest;
use crate::store::{self, ModelDef, ModelsConfig};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Instant;

#[derive(Deserialize)]
struct EvalFile {
    cases: Vec<EvalCase>,
}

/// One question of the set (evals/lessons.json).
#[derive(Deserialize)]
struct EvalCase {
    id: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    field: String,
    #[serde(default)]
    pattern: String,
    mode: String,
    #[serde(default)]
    app: String,
    #[serde(default)]
    title: String,
    /// What is on screen.
    #[serde(default)]
    page: String,
    #[serde(default)]
    selection: String,
    /// What the learner said.
    #[serde(default)]
    said: String,
    /// How many separate things the question asks.
    #[serde(default = "one")]
    parts: u32,
    /// Asking a clarifying question first is acceptable.
    #[serde(default)]
    ask_ok: bool,
    /// The kind of picture a strong lesson needs: plot, diagram, scene, any, none.
    #[serde(default)]
    visual: String,
    /// What a full answer must show.
    #[serde(default)]
    must: Vec<String>,
}

fn one() -> u32 {
    1
}

/// A model reply read back the way the app reads it.
struct Parsed {
    plan: Option<String>,
    draw: Option<String>,
    asked: Option<Value>,
    steps: Vec<Value>,
}

pub fn run(questions: &str, out_dir: &str) -> i32 {
    if let Err(e) = store::ensure() {
        eprintln!("eval: {e}");
        return 2;
    }
    let file = std::fs::read_to_string(questions)
        .map_err(|e| e.to_string())
        .and_then(|t| serde_json::from_str::<EvalFile>(&t).map_err(|e| e.to_string()));
    let file = match file {
        Ok(f) => f,
        Err(e) => {
            eprintln!("eval: cannot read {questions}: {e}");
            return 2;
        }
    };
    let out = PathBuf::from(out_dir);
    if let Err(e) = std::fs::create_dir_all(out.join("cases")) {
        eprintln!("eval: cannot create {out_dir}: {e}");
        return 2;
    }
    let summary = tauri::async_runtime::block_on(run_all(&file.cases, &out));
    let _ = std::fs::write(out.join("summary.json"), serde_json::to_string_pretty(&summary).unwrap_or_default());
    let _ = std::fs::write(out.join("summary.md"), summary_md(&summary));
    println!("eval summary: {}", out.join("summary.md").display());
    0
}

fn env_list(var: &str) -> Vec<String> {
    std::env::var(var)
        .map(|s| s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect())
        .unwrap_or_default()
}

fn env_some(var: &str) -> Option<String> {
    std::env::var(var).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

async fn run_all(cases: &[EvalCase], out: &Path) -> Value {
    let settings = store::load_settings();
    let cfg = store::load_models();
    let only = env_list("MAVEN_CASES");
    let groups = env_list("MAVEN_GROUPS");
    let limit = env_some("MAVEN_LIMIT").and_then(|v| v.parse::<usize>().ok()).unwrap_or(usize::MAX);
    let budget = env_some("MAVEN_EVAL_BUDGET").and_then(|v| v.parse::<f64>().ok()).unwrap_or(0.30);
    let judges = env_list("MAVEN_JUDGES");
    let tiebreak = env_some("MAVEN_TIEBREAK");
    let replay = env_some("MAVEN_EVAL_REPLAY");
    let dry = env_some("MAVEN_JUDGE_DRY").is_some();
    let resume = env_some("MAVEN_EVAL_RESUME").is_some();
    let host = env_some("MAVEN_UPSTREAM").filter(|h| !h.contains(','));
    let picked: Vec<&EvalCase> = cases
        .iter()
        .filter(|c| only.is_empty() || only.contains(&c.id))
        .filter(|c| groups.is_empty() || groups.contains(&c.group))
        .take(limit)
        .collect();

    let started = Instant::now();
    let (mut spent, mut spent_judging) = (0.0_f64, 0.0_f64);
    let mut results = vec![];
    for (n, c) in picked.iter().enumerate() {
        let tag = format!("[{}/{}] {}", n + 1, picked.len(), c.id);
        let file = out.join("cases").join(format!("{}.json", c.id));
        if resume {
            let done = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
            if let Some(mut done) = done.filter(|d| d["error"].is_null() && d.get("verdict").is_some()) {
                // Judges of this run that never scored this lesson (one ran out of
                // room, say) score it now, from the lesson's original checks.
                let scored = |name: &str| done["judges"].as_array().is_some_and(|a| a.iter().any(|v| v["judge"] == name && v["total30"].is_number()));
                let missing: Vec<String> = judges.iter().filter(|j| !scored(j)).cloned().collect();
                let raw = done["raw"].as_str().unwrap_or("").to_string();
                if !missing.is_empty() && !dry && replay.is_none() && !raw.trim().is_empty() {
                    let prompt = judge_input(c, &parse(&c.mode, &raw), &done["checks"]);
                    let mut all: Vec<Value> = done["judges"].as_array().cloned().unwrap_or_default();
                    all.retain(|v| !(v["total30"].is_null() && missing.iter().any(|m| v["judge"] == m.as_str())));
                    for j in &missing {
                        if spent >= budget {
                            break;
                        }
                        let v = judge(&cfg, j, &prompt).await;
                        let cost = v["cost"].as_f64().unwrap_or(0.0);
                        spent += cost;
                        spent_judging += cost;
                        done["judge_cost"] = json!(done["judge_cost"].as_f64().unwrap_or(0.0) + cost);
                        all.push(v);
                    }
                    done["judges"] = json!(all);
                }
                // Every lesson scored by the same rule: without a tie-breaker in this
                // run, an earlier tie-breaker's verdict no longer decides.
                let counted: Vec<Value> = done["judges"].as_array().map(|a| a.iter().filter(|v| tiebreak.is_some() || v["tiebreak"] != true).cloned().collect()).unwrap_or_default();
                done["verdict"] = combine(&counted);
                let _ = std::fs::write(&file, serde_json::to_string_pretty(&done).unwrap_or_default());
                eprintln!("{tag}: kept from an earlier run ({})", done["verdict"]["total30"]);
                results.push(done);
                continue;
            }
        }
        if spent >= budget {
            eprintln!("{tag}: skipped, the eval budget of ${budget:.2} is spent");
            results.push(json!({"id": c.id, "group": c.group, "skipped": "budget"}));
            continue;
        }
        let lesson = match &replay {
            Some(dir) => replay_lesson(c, dir),
            None => {
                let case = selftest::Case {
                    name: &c.id,
                    expect: "",
                    mode: &c.mode,
                    app: &c.app,
                    title: &c.title,
                    page: &c.page,
                    selection: &c.selection,
                    said: &c.said,
                };
                selftest::run_case(&settings, &cfg, &case, host.as_deref(), "eval").await
            }
        };
        let lesson_cost = lesson["cost"].as_f64().unwrap_or(0.0);
        spent += lesson_cost;
        let raw = lesson["raw"].as_str().unwrap_or("").to_string();
        let parsed = parse(&c.mode, &raw);
        let facts = checks(c, &parsed, &lesson, &cfg);

        let mut verdicts: Vec<Value> = vec![];
        if lesson["error"].is_null() && !raw.trim().is_empty() {
            let prompt = judge_input(c, &parsed, &facts);
            if dry {
                let _ = std::fs::create_dir_all(out.join("prompts"));
                let _ = std::fs::write(out.join("prompts").join(format!("{}.txt", c.id)), format!("{RUBRIC}\n\n---\n\n{prompt}"));
            } else {
                for j in &judges {
                    if spent >= budget {
                        break;
                    }
                    let v = judge(&cfg, j, &prompt).await;
                    let cost = v["cost"].as_f64().unwrap_or(0.0);
                    spent += cost;
                    spent_judging += cost;
                    verdicts.push(v);
                }
                if let Some(t) = tiebreak.as_deref() {
                    if disputed(&verdicts) && spent < budget {
                        let mut v = judge(&cfg, t, &prompt).await;
                        let cost = v["cost"].as_f64().unwrap_or(0.0);
                        spent += cost;
                        spent_judging += cost;
                        v["tiebreak"] = json!(true);
                        verdicts.push(v);
                    }
                }
            }
        }
        let verdict = combine(&verdicts);
        let judge_cost: f64 = verdicts.iter().filter_map(|v| v["cost"].as_f64()).sum();
        let score = match verdict["total30"].as_f64() {
            Some(t) => format!("{t:.1}/30{}", if verdict["gate_fail"] == true { " FAIL" } else { "" }),
            None => "not judged".into(),
        };
        eprintln!("{tag}: {} steps, {score}, ${:.4} (spent ${spent:.4})", parsed.steps.len(), lesson_cost + judge_cost);
        let record = json!({
            "id": c.id, "group": c.group, "field": c.field, "pattern": c.pattern, "mode": c.mode,
            "parts": c.parts, "ask_ok": c.ask_ok, "visual": c.visual, "must": c.must,
            "said": c.said, "selection": c.selection,
            "error": lesson["error"],
            "plan": parsed.plan, "draw": parsed.draw, "asked": parsed.asked,
            "steps": parsed.steps,
            "checks": facts,
            "judges": verdicts,
            "verdict": verdict,
            "usage": lesson["usage"],
            "first_sentence_ms": lesson["first_sentence_ms"],
            "ttft_ms": lesson["ttft_ms"],
            "total_ms": lesson["total_ms"],
            "lesson_cost": lesson_cost,
            "judge_cost": judge_cost,
            "raw": raw,
        });
        let _ = std::fs::write(&file, serde_json::to_string_pretty(&record).unwrap_or_default());
        results.push(record);
    }
    eprintln!("this run spent ${spent:.4} (judging ${spent_judging:.4})");
    // Which prompt these lessons were taught with, so runs are never mixed up.
    let parts = lesson::system_parts();
    let prompt = json!({
        "dir": env_some("MAVEN_PROMPT_DIR").unwrap_or_else(|| "live (~/Maven/prompts)".into()),
        "chars": parts.iter().map(|p| p.text.chars().count()).sum::<usize>(),
    });
    let mut summary = summarize(&results, started.elapsed().as_secs(), &judges, tiebreak.as_deref(), replay.is_some());
    summary["prompt"] = prompt;
    summary
}

fn replay_lesson(c: &EvalCase, dir: &str) -> Value {
    let path = Path::new(dir).join(format!("{}.txt", c.id));
    match std::fs::read_to_string(&path) {
        Ok(raw) => json!({"raw": raw, "cost": 0.0, "error": null, "usage": null}),
        Err(e) => json!({"raw": "", "cost": 0.0, "error": format!("no replay file {}: {e}", path.display())}),
    }
}

/// Read a reply the way the app does: the plan line, a clarifying question, the steps.
fn parse(mode: &str, raw: &str) -> Parsed {
    let mut scanner = ObjectScanner::default();
    let mut gate = Gate::new(mode);
    // The setup line's few words, then the full plan written after the opening.
    let mut plan: Option<String> = None;
    let mut steps = vec![];
    for obj in scanner.push(raw) {
        if let Some(p) = obj.get("plan").and_then(Value::as_str) {
            plan = Some(plan.map_or_else(|| p.to_string(), |first| format!("{first}. {p}")));
        }
        for act in gate.feed(obj, lesson::lesson_steps) {
            steps.push(match act {
                Act::Step(s) => s,
                Act::Ask(q) => harness::ask_step(&q),
            });
        }
        if gate.closed() {
            break;
        }
    }
    Parsed { plan, draw: gate.planned.map(|d| d.as_str().to_string()), asked: gate.asked.as_ref().map(harness::clarify_json), steps }
}

// ---------------------------------------------------------------- coded checks

fn checks(c: &EvalCase, p: &Parsed, lesson: &Value, cfg: &ModelsConfig) -> Value {
    let cap = lesson::max_tokens_for(cfg, &c.mode) as u64;
    let output = lesson["usage"]["output"].as_u64();
    let asked = p.asked.is_some();
    let items: Vec<&Value> = p.steps.iter().flat_map(|s| s.get("board").and_then(Value::as_array).into_iter().flatten()).collect();
    let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
    for it in &items {
        *kinds.entry(it["type"].as_str().unwrap_or("?").to_string()).or_default() += 1;
    }
    // Graphs, one per id: a graph sent again in a later step (more curves) is
    // the same graph on the board.
    let mut graph_parts: Vec<(Option<&str>, Vec<&Value>)> = vec![];
    for it in items.iter().copied().filter(|it| matches!(it["type"].as_str(), Some("graph" | "plot" | "signal"))) {
        match it["id"].as_str().and_then(|id| graph_parts.iter_mut().find(|(k, _)| *k == Some(id))) {
            Some((_, parts)) => parts.push(it),
            None => graph_parts.push((it["id"].as_str(), vec![it])),
        }
    }
    let graphs: Vec<&Value> = graph_parts.iter().map(|(_, parts)| parts[0]).collect();
    // Titled: both axes named in "axes" (the older form has none).
    let titled = |parts: &Vec<&Value>| parts.iter().any(|g| ["x", "y"].iter().all(|a| g["axes"][a]["label"].as_str().is_some_and(|l| !l.trim().is_empty())));
    // Hand-typed: a curve drawn as a line through fewer than 30 typed points (spikes and samples aside).
    let typed = |g: &Value| match g["series"].as_array() {
        Some(ss) if !ss.is_empty() => {
            ss.iter().any(|s| s["expr"].is_null() && s["style"].as_str().map_or(true, |st| st == "line") && s["points"].as_array().is_some_and(|a| a.len() < 30))
        }
        _ => g["points"].as_array().is_some_and(|a| a.len() < 30),
    };
    let graphs_titled = graph_parts.iter().filter(|(_, parts)| titled(parts)).count();
    let sparse = graph_parts.iter().filter(|(_, parts)| parts.iter().any(|g| typed(g))).count();
    let from_formulas = graph_parts.iter().filter(|(_, parts)| parts.iter().any(|g| g["series"].as_array().is_some_and(|ss| ss.iter().any(|s| s["expr"].is_string())))).count();
    // Which window each item lives in: a frame is its own window; "in" puts an item inside one.
    let mut window: HashMap<&str, &str> = HashMap::new();
    for it in &items {
        if let Some(id) = it["id"].as_str() {
            let w = if it["type"] == "frame" { id } else { it["in"].as_str().unwrap_or("board") };
            window.insert(id, w);
        }
    }
    let arrows_between_windows = items
        .iter()
        .filter(|it| it["type"] == "arrow")
        .filter(|a| {
            let w = |k: &str| a[k].as_str().and_then(|id| window.get(id).copied());
            matches!((w("from"), w("to")), (Some(x), Some(y)) if x != y)
        })
        .count();
    let (mut overloaded, mut labels, mut named) = (0, 0, 0);
    for s in &p.steps {
        let say = s["say"].as_str().unwrap_or("");
        let board: Vec<&Value> = s.get("board").and_then(Value::as_array).map(|b| b.iter().collect()).unwrap_or_default();
        let added: usize = board.iter().map(|it| new_parts(it)).sum();
        if sentences(say) > 2 || added > 3 {
            overloaded += 1;
        }
        for label in board.iter().flat_map(|it| item_labels(it)) {
            labels += 1;
            if named_in(&label, say) {
                named += 1;
            }
        }
    }
    let visual_ok = (asked && c.ask_ok)
        || match c.visual.as_str() {
            "plot" => !graphs.is_empty(),
            "scene" => kinds.contains_key("scene"),
            "diagram" | "any" => !items.is_empty(),
            // the CS and maths widgets: that kind of item must be on the board
            "structure" | "derive" | "geometry" | "transform" | "plot3d" => kinds.contains_key(c.visual.as_str()),
            _ => true,
        };
    let last = p.steps.last().and_then(|s| s["say"].as_str()).unwrap_or("");
    json!({
        "steps": p.steps.len(),
        "format_ok": !p.steps.is_empty(),
        "asked": asked,
        "asked_but_should_teach": asked && !c.ask_ok,
        "truncated": output.map(|o| o + 2 >= cap),
        "output_tokens": output,
        "token_cap": cap,
        "items": items.len(),
        "kinds": kinds,
        "visual_expected": c.visual,
        "visual_ok": visual_ok,
        "graphs": graphs.len(),
        "graphs_with_axis_titles": graphs_titled,
        "graphs_under_30_points": sparse,
        "graphs_from_formulas": from_formulas,
        "windows_opened": kinds.get("frame").copied().unwrap_or(0),
        "arrows_between_windows": arrows_between_windows,
        "overloaded_steps": overloaded,
        "labels": labels,
        "labels_named_as_drawn": named,
        "ends_with_question": last.contains('?'),
    })
}

/// Sentences in a spoken line: a full stop, ! or ? followed by a space or the end.
fn sentences(say: &str) -> usize {
    let chars: Vec<char> = say.chars().collect();
    let n = chars.iter().enumerate().filter(|(i, ch)| matches!(ch, '.' | '!' | '?') && chars.get(i + 1).map_or(true, |c| c.is_whitespace())).count();
    if n == 0 && !say.trim().is_empty() {
        1
    } else {
        n
    }
}

/// New things a board item puts in front of the learner: each new part of a
/// scene counts; cues (focus, circle, underline) don't.
fn new_parts(it: &Value) -> usize {
    match it["type"].as_str().unwrap_or("") {
        "scene" => it["nodes"].as_array().map_or(0, |n| n.len()),
        "focus3d" | "circle" | "underline" | "highlight" => 0,
        _ => 1,
    }
}

/// The names a learner reads on an item (a scene's parts, a box's text); arrows' captions aside.
fn item_labels(it: &Value) -> Vec<String> {
    match it["type"].as_str().unwrap_or("") {
        "scene" => it["nodes"].as_array().into_iter().flatten().filter_map(|n| n["label"].as_str().or(n["obj"].as_str())).map(String::from).collect(),
        "diagram" => ["parts", "forces", "flows"]
            .iter()
            .flat_map(|k| it[*k].as_array().into_iter().flatten())
            .filter_map(|p| p["label"].as_str().or(p["text"].as_str()))
            .filter(|t| !t.trim().is_empty())
            .map(String::from)
            .collect(),
        "steps" => it["stages"].as_array().into_iter().flatten().filter_map(|s| s["title"].as_str().or(s.as_str())).map(String::from).collect(),
        "arrow" | "focus3d" | "circle" | "underline" | "highlight" => vec![],
        _ => it["text"].as_str().or(it["label"].as_str()).filter(|t| !t.trim().is_empty()).map(|t| vec![t.to_string()]).unwrap_or_default(),
    }
}

/// Is this label named in the step's words: the whole label, or one of its own longer words?
fn named_in(label: &str, say: &str) -> bool {
    let (label, say) = (label.to_lowercase(), say.to_lowercase());
    if say.contains(&label) {
        return true;
    }
    let words: Vec<&str> = say.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    label.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 4).any(|w| words.contains(&w))
}

// ---------------------------------------------------------------- the judge

const RUBRIC: &str = "You grade one lesson from Maven, an AI tutor. Maven explains a topic out loud, step by step, while drawing on a board; each step's drawing appears as its sentence is spoken. You get the learner's question, a checklist of what a full answer must show, how Maven displays each kind of board item today, the lesson's steps as JSON, and checks computed by code (trust those).

Score each criterion 0, 1 or 2 (2 = fully meets, 1 = partly, 0 = absent or wrong). Use null only where a criterion cannot apply (C12 when one representation is enough; most criteria when Maven rightly asked a clarifying question first).
C1 (gate) Answers the actual question, every part: each part answered explicitly in speech and visible on the board, and the parts connected. 0 if a part is missing, or if it asked a clarifying question although the question was clear.
C2 (gate) Technical correctness: no errors in speech, labels, numbers, formulas or drawn data (a plotted curve must have the right shape and values). 0 for an error in a core claim.
C3 Motivation and roadmap: opens with why it matters or a hook, and says where it is going.
C4 Concrete before abstract: a specific instance with real numbers before generalizing, tied back afterwards.
C5 One idea per step: steps of about 2 sentences and at most 3 new elements.
C6 Speech and drawing in sync: each element appears as it is named; every reference resolves.
C7 One connected, cumulative picture: new parts attach to earlier ones, not separate disconnected pictures or windows.
C8 Labels, axes, units, values: every plot has titled axes with units and readable values; every mark is labeled on the figure.
C9 Signaling: each step points at the one feature it is about, in speech and on the board.
C10 Coherence: nothing decorative or unexplained; board text is short labels, terms and numbers.
C11 Consistency: each thing keeps one name, color and symbol throughout.
C12 Linking representations: when two views are needed (time and frequency, equation and graph, circuit and waveform), they are aligned and the mapping is said.
C13 Layout as displayed: nothing overlaps, crosses the screen or is too small to read.
C14 Close: answers the literal question in a sentence or two at the end and gives a check question or next step.
C15 Fit and completeness: terms defined at first use, depth suits someone learning this, every checklist item covered.

Judge what the learner actually sees and hears, using the display notes. Be strict: a 2 means a demanding teacher would have nothing to add.

Return only a JSON object, with no other text:
{\"scores\": {\"C1\": 0, \"C2\": 0, \"C3\": 0, \"C4\": 0, \"C5\": 0, \"C6\": 0, \"C7\": 0, \"C8\": 0, \"C9\": 0, \"C10\": 0, \"C11\": 0, \"C12\": null, \"C13\": 0, \"C14\": 0, \"C15\": 0}, \"missing\": [\"checklist items or question parts not covered\"], \"errors\": [\"technical errors, quoted\"], \"notes\": \"the biggest weakness and the single best fix, in two sentences\"}";

/// How today's renderer shows each item. Update this when the board changes,
/// or the judge will grade the lesson against a display that no longer exists.
const HOW_MAVEN_SHOWS: &str = "HOW MAVEN DISPLAYS BOARD ITEMS TODAY (facts about the renderer, not the model's intent)
- Each step's sentence is spoken aloud; that step's board items are drawn as its speech starts.
- \"frame\": opens its own small always-on-top window (440x400 px). Several frames are laid out in a 3x2 grid across the whole screen. Items with \"in\" are drawn inside that window.
- \"graph\": a real plot, about 340x214 px, with the item's \"text\" as a caption under it. Each curve in \"series\" with an \"expr\" is computed by Maven from that formula (exact values); \"points\" are drawn as given (a line, \"stems\" spikes or \"dots\"). Axis titles with units come from \"axes\", with tick numbers, gridlines and a zero line; the curves of one graph share its axes and each is named at its end; \"marks\" are labelled dashed reference lines. The older form (only \"points\", no \"axes\") shows tick numbers but no axis titles. The same id sent again adds its new curves to the first graph. A formula Maven cannot read leaves that curve out.
- \"arrow\" between items in different windows: a straight line across the screen between the windows, drawn underneath them.
- \"scene\": an isometric 3D picture of named library objects with labels; \"links\" are labeled connectors; \"focus3d\" highlights parts.
- \"diagram\": an exact flat drawing in world coordinates (a side view or cut-away of a real thing): filled shapes with outlines, \"forces\" as thick coloured arrows with their names at the tip, \"flows\" as streams of moving dots with an arrowhead, part labels as callouts on leader lines outside the drawing. The same id sent again adds or changes parts, which glide to their new place.
- \"play\" on a diagram, graph or geometry: a real animation. Numbers written as formulas of t (or of \"vars\") are computed every frame, so the parts, forces and curves move smoothly in a loop, with pause, a handle to drag and slow motion; \"show\" is a strip of live numbers, \"trail\" the path a part leaves, \"follow\" a dot riding a curve. Items with the same \"play\" move in step.
- \"steps\": numbered stage cards in a row joined by arrows (a dashed return arrow when \"cycle\" is true); \"active\" lifts one stage.
- \"write\", \"box\", \"icon\": hand-drawn text, boxes and icons on the main board; \"code\": a code block.
- \"screen\" marks highlight, underline, circle, box, bracket, tick, cross, number, annotate (note, sticky note, handwriting) or arrow words, lines and pictures on the learner's real screen; they stay on the page while it scrolls.";

fn clip(t: &str, n: usize) -> String {
    if t.chars().count() <= n {
        t.to_string()
    } else {
        format!("{}…", t.chars().take(n).collect::<String>())
    }
}

fn judge_input(c: &EvalCase, p: &Parsed, facts: &Value) -> String {
    let mut s = String::from("QUESTION\n");
    s.push_str(&format!("App: {} | page title: {}\nOn screen: {}\n", c.app, c.title, clip(&c.page, 2500)));
    s.push_str(&format!("Selected text: {}\n", if c.selection.is_empty() { "(none)" } else { &c.selection }));
    s.push_str(&format!(
        "The learner said: {}\n",
        if c.said.is_empty() { "(nothing: they selected text and asked Maven to explain it)" } else { &c.said }
    ));
    s.push_str(&format!(
        "Parts in the question: {}. {}\n",
        c.parts,
        if c.ask_ok { "The question is ambiguous: asking which one they mean first is acceptable." } else { "The question is clear: the lesson should teach, not ask a clarifying question." }
    ));
    s.push_str("A full answer must show:\n");
    for m in &c.must {
        s.push_str(&format!("- {m}\n"));
    }
    s.push('\n');
    s.push_str(HOW_MAVEN_SHOWS);
    s.push_str("\n\nTHE LESSON\n");
    s.push_str(&format!("Plan line (not spoken): {}\n", p.plan.as_deref().unwrap_or("(none)")));
    if let Some(a) = &p.asked {
        s.push_str(&format!("Maven asked first: {a}\n"));
    }
    let mut body = String::new();
    for (i, step) in p.steps.iter().enumerate() {
        body.push_str(&format!("S{}: {step}\n", i + 1));
    }
    if p.steps.is_empty() {
        body.push_str("(no steps: the reply was not in the lesson format)\n");
    }
    s.push_str(&clip(&body, 40000));
    s.push_str("\nCHECKS COMPUTED BY CODE\n");
    s.push_str(&facts.to_string());
    s.push_str("\n\nGrade the lesson now. Return only the JSON object.");
    s
}

async fn judge(cfg: &ModelsConfig, model_id: &str, prompt: &str) -> Value {
    let Some(key) = store::get_key("openrouter") else {
        return json!({"judge": model_id, "error": "no OpenRouter key saved in Maven"});
    };
    // Prices are a fallback only: OpenRouter reports what each call actually cost.
    let model: ModelDef = match serde_json::from_value(json!({
        "provider": "openrouter", "id": model_id, "label": model_id, "input": 1.0, "output": 5.0,
        "extra": {"response_format": {"type": "json_object"}}
    })) {
        Ok(m) => m,
        Err(e) => return json!({"judge": model_id, "error": e.to_string()}),
    };
    // Reasoning judges can spend 4,000+ tokens thinking before the JSON; at a
    // 6,000 cap one of them ran out on 11 of 62 calls. Only used tokens are paid.
    let req = Req { system: vec![part(RUBRIC, false)], messages: vec![Msg { role: "user", parts: vec![part(prompt, false)] }], max_tokens: 16000, web: false };
    let mut cost = 0.0;
    let mut reply = String::new();
    for _attempt in 0..2 {
        let t0 = Instant::now();
        reply.clear();
        let usage = match llm::stream(cfg, &model, &key, &req, |t| reply.push_str(t)).await {
            Ok(u) => u,
            Err(e) => return json!({"judge": model_id, "error": e.to_string(), "cost": cost}),
        };
        let this = llm::cost(&model, &usage, false);
        cost += this;
        store::log_usage(&store::UsageRow {
            ts: chrono::Utc::now().to_rfc3339(),
            mode: "eval-judge".into(),
            model: model_id.into(),
            input: usage.input,
            output: usage.output,
            cache_read: usage.cache_read,
            cache_write: usage.cache_write,
            cost: this,
            ttft_ms: 0,
            total_ms: t0.elapsed().as_millis() as u64,
            ..Default::default()
        });
        if let Some(v) = lesson::first_json(&reply).filter(|v| v.get("scores").is_some()) {
            return score(model_id, &v, cost);
        }
    }
    json!({"judge": model_id, "error": "the judge's reply had no scores (twice)", "reply": clip(&reply, 2000), "cost": cost})
}

fn score(judge: &str, v: &Value, cost: f64) -> Value {
    let mut per = serde_json::Map::new();
    let (mut sum, mut max) = (0.0, 0.0);
    for i in 1..=15 {
        let k = format!("C{i}");
        let s = v["scores"].get(&k).and_then(Value::as_f64).map(|s| s.clamp(0.0, 2.0));
        if let Some(s) = s {
            sum += s;
            max += 2.0;
        }
        per.insert(k, json!(s));
    }
    let gate_fail = ["C1", "C2"].iter().any(|k| per.get(*k).and_then(Value::as_f64) == Some(0.0));
    json!({
        "judge": judge,
        "scores": per,
        "total30": if max > 0.0 { Some(round1(sum / max * 30.0)) } else { None },
        "gate_fail": gate_fail,
        "missing": v["missing"],
        "errors": v["errors"],
        "notes": v["notes"],
        "cost": cost,
    })
}

/// Two judges disagree on the gates or by 6 or more points out of 30.
fn disputed(verdicts: &[Value]) -> bool {
    let ok: Vec<&Value> = verdicts.iter().filter(|v| v["total30"].is_number()).collect();
    ok.windows(2).any(|w| {
        w[0]["gate_fail"] != w[1]["gate_fail"] || (w[0]["total30"].as_f64().unwrap_or(0.0) - w[1]["total30"].as_f64().unwrap_or(0.0)).abs() >= 6.0
    })
}

/// One verdict per lesson: the tie-breaker's where there was one, otherwise the
/// judges' mean score, failing the gates if at least half the judges failed them.
fn combine(verdicts: &[Value]) -> Value {
    let ok: Vec<&Value> = verdicts.iter().filter(|v| v["total30"].is_number()).collect();
    if ok.is_empty() {
        return json!({"judged": false});
    }
    let criteria = criteria_mean(&ok);
    if let Some(t) = ok.iter().find(|v| v["tiebreak"] == true) {
        return json!({"judged": true, "total30": t["total30"], "gate_fail": t["gate_fail"], "disputed": true, "decided_by": t["judge"], "criteria": criteria});
    }
    let total = ok.iter().filter_map(|v| v["total30"].as_f64()).sum::<f64>() / ok.len() as f64;
    let fails = ok.iter().filter(|v| v["gate_fail"] == true).count();
    json!({"judged": true, "total30": round1(total), "gate_fail": fails * 2 >= ok.len(), "disputed": disputed(verdicts), "criteria": criteria})
}

fn criteria_mean(ok: &[&Value]) -> Value {
    let mut m = serde_json::Map::new();
    for i in 1..=15 {
        let k = format!("C{i}");
        let xs: Vec<f64> = ok.iter().filter_map(|v| v["scores"][&k].as_f64()).collect();
        m.insert(k, mean(&xs).map_or(Value::Null, |x| json!(round2(x))));
    }
    Value::Object(m)
}

// ---------------------------------------------------------------- summary

fn mean(xs: &[f64]) -> Option<f64> {
    if xs.is_empty() {
        None
    } else {
        Some(xs.iter().sum::<f64>() / xs.len() as f64)
    }
}
fn share(a: f64, b: f64) -> Value {
    if b > 0.0 {
        json!(round2(a / b))
    } else {
        Value::Null
    }
}
fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}
fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}
fn round4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn stats(rs: &[&Value]) -> Value {
    let n = rs.len();
    let judged: Vec<&&Value> = rs.iter().filter(|r| r["verdict"]["judged"] == true).collect();
    let rate = |f: &dyn Fn(&Value) -> bool| if n == 0 { Value::Null } else { json!(round2(rs.iter().filter(|r| f(r)).count() as f64 / n as f64)) };
    let num = |k: &str| -> Vec<f64> { rs.iter().filter_map(|r| r[k].as_f64()).collect() };
    let sum = |k: &str| -> f64 { rs.iter().filter_map(|r| r["checks"][k].as_f64()).sum() };
    let graphs = sum("graphs");
    json!({
        "lessons": n,
        "judged": judged.len(),
        "pass_rate": if judged.is_empty() { Value::Null } else { json!(round2(judged.iter().filter(|r| r["verdict"]["gate_fail"] == false).count() as f64 / judged.len() as f64)) },
        "mean_score30": mean(&judged.iter().filter_map(|r| r["verdict"]["total30"].as_f64()).collect::<Vec<_>>()).map(round1),
        "asked_but_should_teach": rate(&|r| r["checks"]["asked_but_should_teach"] == true),
        "ran_out_of_tokens": rate(&|r| r["checks"]["truncated"] == true),
        "right_kind_of_visual": rate(&|r| r["checks"]["visual_ok"] == true),
        "lessons_with_graphs": rate(&|r| r["checks"]["graphs"].as_u64().unwrap_or(0) > 0),
        "graphs_with_axis_titles": share(sum("graphs_with_axis_titles"), graphs),
        "graphs_under_30_points": share(sum("graphs_under_30_points"), graphs),
        "graphs_from_formulas": share(sum("graphs_from_formulas"), graphs),
        "opened_extra_windows": rate(&|r| r["checks"]["windows_opened"].as_u64().unwrap_or(0) > 0),
        "arrows_between_windows": rate(&|r| r["checks"]["arrows_between_windows"].as_u64().unwrap_or(0) > 0),
        "overloaded_step_share": share(sum("overloaded_steps"), sum("steps")),
        "labels_named_as_drawn": share(sum("labels_named_as_drawn"), sum("labels")),
        "ends_with_question": rate(&|r| r["checks"]["ends_with_question"] == true),
        "first_sentence_s": mean(&num("first_sentence_ms")).map(|m| round1(m / 1000.0)),
        "whole_lesson_s": mean(&num("total_ms")).map(|m| round1(m / 1000.0)),
        "cost_per_lesson": mean(&num("lesson_cost")).map(round4),
    })
}

fn summarize(results: &[Value], secs: u64, judges: &[String], tiebreak: Option<&str>, replay: bool) -> Value {
    let ran: Vec<&Value> = results.iter().filter(|r| r.get("skipped").is_none()).collect();
    // What the lessons in this summary cost, including ones kept from earlier runs.
    let spent_lessons: f64 = ran.iter().filter_map(|r| r["lesson_cost"].as_f64()).sum();
    let spent_judging: f64 = ran.iter().filter_map(|r| r["judge_cost"].as_f64()).sum();
    let mut groups: BTreeMap<String, Vec<&Value>> = BTreeMap::new();
    for r in &ran {
        groups.entry(r["group"].as_str().unwrap_or("?").to_string()).or_default().push(r);
    }
    let by_group: serde_json::Map<String, Value> = groups.iter().map(|(g, rs)| (g.clone(), stats(rs))).collect();
    let judged: Vec<&Value> = ran.iter().copied().filter(|r| r["verdict"]["judged"] == true).collect();
    let mut criteria = serde_json::Map::new();
    for i in 1..=15 {
        let k = format!("C{i}");
        let xs: Vec<f64> = judged.iter().filter_map(|r| r["verdict"]["criteria"][&k].as_f64()).collect();
        criteria.insert(k, mean(&xs).map_or(Value::Null, |m| json!(round2(m))));
    }
    let mut worst = judged.clone();
    worst.sort_by(|a, b| {
        let s = |r: &Value| r["verdict"]["total30"].as_f64().unwrap_or(0.0);
        s(a).partial_cmp(&s(b)).unwrap_or(std::cmp::Ordering::Equal)
    });
    let worst: Vec<Value> = worst
        .iter()
        .take(10)
        .map(|r| {
            let note = r["judges"].as_array().and_then(|j| j.iter().find_map(|v| v["notes"].as_str())).unwrap_or("");
            json!({"id": r["id"], "total30": r["verdict"]["total30"], "gate_fail": r["verdict"]["gate_fail"], "notes": note})
        })
        .collect();
    json!({
        "when": chrono::Local::now().to_rfc3339(),
        "replay": replay,
        "judges": judges,
        "tiebreak": tiebreak,
        "lessons": ran.len(),
        "skipped": results.len() - ran.len(),
        "minutes": round1(secs as f64 / 60.0),
        "spend": {"total": round4(spent_lessons + spent_judging), "lessons": round4(spent_lessons), "judging": round4(spent_judging)},
        "overall": stats(&ran),
        "by_group": by_group,
        "criteria": criteria,
        "worst": worst,
    })
}

const CRITERIA: [&str; 15] = [
    "Answers every part (gate)",
    "Technically correct (gate)",
    "Motivation and roadmap",
    "Concrete before abstract",
    "One idea per step",
    "Speech and drawing in sync",
    "One connected picture",
    "Labels, axes, units",
    "Points at the key feature",
    "No clutter",
    "Consistent names and colors",
    "Links representations",
    "Layout as displayed",
    "Answer and check at the end",
    "Fits the learner, complete",
];

fn summary_md(s: &Value) -> String {
    let cell = |v: &Value, pct: bool| match v {
        Value::Null => "–".to_string(),
        Value::Number(n) if pct => format!("{:.0}%", n.as_f64().unwrap_or(0.0) * 100.0),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    };
    let mut md = format!(
        "# Maven lesson eval\n\n{} lessons{} in {} min. Spent ${} (lessons ${}, judging ${}).\n\n",
        s["lessons"],
        if s["replay"] == true { " (replayed replies, no model calls)" } else { "" },
        s["minutes"],
        s["spend"]["total"],
        s["spend"]["lessons"],
        s["spend"]["judging"]
    );
    let judges: Vec<&str> = s["judges"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    md.push_str(&format!(
        "Judges: {}{}.\n\n",
        if judges.is_empty() { "none (coded checks only)".to_string() } else { judges.join(", ") },
        s["tiebreak"].as_str().map(|t| format!("; tie-breaker {t}")).unwrap_or_default()
    ));
    let groups: Vec<String> = s["by_group"].as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    md.push_str(&format!("| Measure | All | {} |\n|---|---|{}\n", groups.join(" | "), "---|".repeat(groups.len())));
    let rows: [(&str, &str, bool); 19] = [
        ("lessons", "Lessons", false),
        ("judged", "Judged", false),
        ("pass_rate", "Pass the gates", true),
        ("mean_score30", "Mean score /30", false),
        ("asked_but_should_teach", "Asked instead of teaching", true),
        ("ran_out_of_tokens", "Ran out of tokens", true),
        ("right_kind_of_visual", "Right kind of picture", true),
        ("lessons_with_graphs", "Lessons with graphs", true),
        ("graphs_with_axis_titles", "Graphs with axis titles", true),
        ("graphs_under_30_points", "Graphs under 30 points", true),
        ("graphs_from_formulas", "Graphs drawn from formulas", true),
        ("opened_extra_windows", "Opened extra windows", true),
        ("arrows_between_windows", "Arrows between windows", true),
        ("overloaded_step_share", "Overloaded steps", true),
        ("labels_named_as_drawn", "Labels named as drawn", true),
        ("ends_with_question", "Ends with a question", true),
        ("first_sentence_s", "First sentence (s)", false),
        ("whole_lesson_s", "Whole lesson (s)", false),
        ("cost_per_lesson", "Cost per lesson ($)", false),
    ];
    for (k, label, pct) in rows {
        let mut line = format!("| {label} | {} |", cell(&s["overall"][k], pct));
        for g in &groups {
            line.push_str(&format!(" {} |", cell(&s["by_group"][g][k], pct)));
        }
        md.push_str(&line);
        md.push('\n');
    }
    md.push_str("\n## Rubric, mean of 0–2 per criterion\n\n| Criterion | Mean |\n|---|---|\n");
    for (i, name) in CRITERIA.iter().enumerate() {
        md.push_str(&format!("| C{} {name} | {} |\n", i + 1, cell(&s["criteria"][format!("C{}", i + 1)], false)));
    }
    if let Some(worst) = s["worst"].as_array().filter(|w| !w.is_empty()) {
        md.push_str("\n## Weakest lessons\n\n| Lesson | Score /30 | Gates | Judge's note |\n|---|---|---|---|\n");
        for w in worst {
            md.push_str(&format!(
                "| {} | {} | {} | {} |\n",
                w["id"].as_str().unwrap_or(""),
                cell(&w["total30"], false),
                if w["gate_fail"] == true { "fail" } else { "pass" },
                w["notes"].as_str().unwrap_or("").replace('|', "/")
            ));
        }
    }
    md
}
