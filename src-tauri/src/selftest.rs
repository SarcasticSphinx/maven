//! `Maven --live-test [report.json]`: a few real lessons through the very same
//! prompt, model routing and harness as the app, with no window opened, to see
//! what the model actually does with the prompt. It runs inside Maven's own
//! binary, so it reads Maven's stored key without a Keychain prompt. The spend
//! is logged like any lesson (mode "selftest"); nothing is added to your
//! recent topics.

use crate::harness::{self, Act, Gate};
use crate::lesson::{self, ReadingCtx};
use crate::llm::{self, part, Msg, ObjectScanner, Req};
use crate::store;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Instant;

/// One lesson to run. The eval (evals.rs) builds these from its question set.
pub(crate) struct Case<'a> {
    pub name: &'a str,
    /// What a good lesson does here.
    pub expect: &'a str,
    pub mode: &'a str,
    pub app: &'a str,
    pub title: &'a str,
    /// The page (also what is on screen).
    pub page: &'a str,
    pub selection: &'a str,
    /// What the learner said.
    pub said: &'a str,
}

const CASES: &[Case<'static>] = &[
    Case {
        name: "misheard",
        expect: "asks whether they meant SSR or SSRF before teaching",
        mode: "ask",
        app: "Google Chrome",
        title: "Rendering on the server (SSR) – framework guide",
        page: "Rendering on the server (SSR). With server-side rendering, the HTML for a page is built on the server each time someone requests it, instead of in the browser. \
               The server runs your data fetching function on every request, waits for the data, renders the page to HTML and sends that HTML back, so the first paint already shows real content. \
               Use SSR when the data changes on every request or depends on who is asking. If the data rarely changes, build the page once ahead of time instead: it is faster and cheaper to serve.",
        selection: "",
        said: "what is SSRF",
    },
    Case {
        name: "fact",
        expect: "a short spoken answer with no drawing (draw: none)",
        mode: "ask",
        app: "Google Chrome",
        title: "HTTP status codes – reference",
        page: "HTTP response status codes tell the client how a request went. 2xx codes mean success: 200 OK, 201 Created. \
               3xx codes redirect: 301 Moved Permanently, 304 Not Modified. 4xx codes are client errors: 400 Bad Request, 401 Unauthorized, 403 Forbidden, 404 Not Found. \
               5xx codes are server errors: 500 Internal Server Error, 503 Service Unavailable.",
        selection: "",
        said: "what does 404 mean",
    },
    Case {
        name: "how",
        expect: "a rich, connected 3D scene built up step by step, parts named as they appear, the fix inside the picture",
        mode: "quick",
        app: "Google Chrome",
        title: "Server-side request forgery – web security notes",
        page: "Server-side request forgery (SSRF) is a vulnerability where an attacker gets the server to send a request on their behalf, to somewhere the attacker cannot reach directly. \
               A typical case is a feature that fetches a URL supplied by the user, such as a link preview or a stock checker. The attacker supplies an internal address instead, \
               for example the cloud metadata service at 169.254.169.254, or an admin panel that only listens on localhost. Because the request comes from the server itself, \
               the internal service trusts it, and the response can leak credentials or let the attacker perform admin actions. \
               Defences include allowlisting the hosts the server may fetch, blocking private and link-local address ranges after resolving DNS, and requiring a token for the metadata service.",
        selection: "Server-side request forgery (SSRF)",
        said: "",
    },
];

pub fn run(out: &str) -> i32 {
    if let Err(e) = store::ensure() {
        eprintln!("live test: {e}");
        return 2;
    }
    let report = tauri::async_runtime::block_on(run_all());
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    match std::fs::write(out, text) {
        Ok(_) => {
            println!("live test report: {out}");
            0
        }
        Err(e) => {
            eprintln!("live test: cannot write {out}: {e}");
            2
        }
    }
}

async fn run_all() -> Value {
    let settings = store::load_settings();
    let cfg = store::load_models();
    // Live test only, to time the same lessons on different hosts:
    // MAVEN_CASES=how,fact picks cases; MAVEN_UPSTREAM=anthropic,amazon-bedrock runs
    // each case once per OpenRouter host; MAVEN_ROUNDS=2 repeats, alternating the order.
    let list = |var: &str| std::env::var(var).ok().map(|s| s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect::<Vec<_>>()).filter(|v| !v.is_empty());
    let only = list("MAVEN_CASES");
    // MAVEN_ASK="teach me periodic motion" asks just that, with nothing on screen.
    let ask = std::env::var("MAVEN_ASK").ok().filter(|q| !q.trim().is_empty());
    if let Some(q) = &ask {
        let c = Case { name: "ask", expect: "a lesson that answers it", mode: "ask", app: "Finder", title: "", page: "", selection: "", said: q };
        let r = run_case(&settings, &cfg, &c, None, "selftest").await;
        return json!({"when": chrono::Local::now().to_rfc3339(), "total_cost": r["cost"], "cases": [r]});
    }
    let hosts: Vec<Option<String>> = list("MAVEN_UPSTREAM").map(|v| v.into_iter().map(Some).collect()).unwrap_or_else(|| vec![None]);
    let rounds: usize = std::env::var("MAVEN_ROUNDS").ok().and_then(|r| r.parse().ok()).unwrap_or(1).clamp(1, 5);
    let mut cases = vec![];
    let mut total = 0.0;
    for round in 0..rounds {
        let order: Vec<&Option<String>> = if round % 2 == 1 { hosts.iter().rev().collect() } else { hosts.iter().collect() };
        for host in order {
            for c in CASES.iter().filter(|c| only.as_ref().map_or(true, |o| o.iter().any(|n| n == c.name))) {
                let mut r = run_case(&settings, &cfg, c, host.as_deref(), "selftest").await;
                r["round"] = json!(round + 1);
                total += r["cost"].as_f64().unwrap_or(0.0);
                cases.push(r);
            }
        }
    }
    json!({"when": chrono::Local::now().to_rfc3339(), "total_cost": total, "cases": cases})
}

/// One real lesson through the app's prompt, routing and harness. `tag` is the
/// usage-log mode its spend is recorded under ("selftest", "eval").
pub(crate) async fn run_case(settings: &store::Settings, cfg: &store::ModelsConfig, c: &Case<'_>, host: Option<&str>, tag: &str) -> Value {
    // the model a lesson of this kind is routed to, with Maven's own key
    let wanted = match c.mode {
        "question" => settings.routing.question.clone(),
        "deeper" => settings.routing.deeper.clone(),
        "expert" => settings.routing.expert.clone(),
        _ => settings.routing.quick.clone(),
    };
    // MAVEN_MODEL=or-luna tries another model from models.json without touching your settings.
    let wanted = std::env::var("MAVEN_MODEL").ok().filter(|m| !m.trim().is_empty()).unwrap_or(wanted);
    let found = cfg
        .models
        .get(&wanted)
        .cloned()
        .map(|m| (wanted.clone(), m))
        .or_else(|| cfg.models.iter().find(|(_, m)| m.same_as.as_deref() == Some(wanted.as_str())).map(|(k, m)| (k.clone(), m.clone())));
    let Some((key_name, mut model)) = found else {
        return json!({"name": c.name, "error": format!("no model called {wanted}")});
    };
    let thinking = thinking_override(&mut model);
    let host = match host {
        Some(h) if force_host(&mut model, h) => Some(h),
        _ => None,
    };
    let Some(api_key) = store::get_key(&model.provider) else {
        return json!({"name": c.name, "error": format!("no key for {}", model.provider)});
    };

    // the prompt, assembled as run_lesson does
    let ctx = ReadingCtx {
        source: "browser".into(),
        doc_key: format!("selftest-{}", c.name),
        title: c.title.into(),
        app: c.app.into(),
        selection: c.selection.into(),
        ..Default::default()
    };
    let visible = format!("{}\n{}\n{}", c.selection, c.page, c.title);
    let check = harness::mishearing_note(c.said, &visible);
    let question = match &check {
        Some(n) => format!("{} {n}", c.said),
        None => c.said.to_string(),
    };
    lesson::set_screen(c.page.to_string());
    let a = lesson::block_a_text(&ctx, c.page, None);
    let b = lesson::block_b(&ctx, c.mode, c.selection, "", &question, None);
    let req = Req { system: lesson::system_parts(), messages: vec![Msg { role: "user", parts: vec![part(a, true), part(b, false)] }], max_tokens: lesson::max_tokens_for(cfg, c.mode), web: false };

    let started = Instant::now();
    let mut ttft: Option<u128> = None;
    let mut scanner = ObjectScanner::default();
    let mut gate = Gate::new(c.mode);
    let mut steps: Vec<Value> = vec![];
    let mut raw = String::new();
    // When the first spoken words could start if Maven spoke from the stream:
    // the end of the first sentence of the first "say", and the end of that "say".
    let (mut first_sentence, mut first_say): (Option<u128>, Option<u128>) = (None, None);
    let result = llm::stream_until(cfg, &model, &api_key, &req, |t| {
        raw.push_str(t);
        if first_say.is_none() {
            let (sentence, whole) = say_progress(&raw);
            let at = started.elapsed().as_millis();
            if sentence {
                first_sentence.get_or_insert(at);
            }
            if whole {
                first_say.get_or_insert(at);
            }
        }
        for obj in scanner.push(t) {
            for act in gate.feed(obj, lesson::lesson_steps) {
                ttft.get_or_insert(started.elapsed().as_millis());
                steps.push(match act {
                    Act::Step(s) => s,
                    Act::Ask(q) => harness::ask_step(&q),
                });
            }
            if gate.closed() {
                return false;
            }
        }
        true
    })
    .await;
    let total_ms = started.elapsed().as_millis() as u64;
    let (usage, cost, error) = match result {
        Ok(mut u) => {
            u.complete_estimate(&req, &raw);
            let cost = llm::cost(&model, &u, settings.gemini_free_tier);
            let mut row = store::UsageRow {
                ts: chrono::Utc::now().to_rfc3339(),
                mode: tag.into(),
                model: key_name.clone(),
                input: u.input,
                output: u.output,
                cache_read: u.cache_read,
                cache_write: u.cache_write,
                cost,
                ttft_ms: ttft.unwrap_or(0) as u64,
                total_ms,
                ..Default::default()
            };
            u.timing_into(0, &mut row);
            store::log_usage(&row);
            (json!(u), cost, None)
        }
        Err(e) => (Value::Null, 0.0, Some(e.to_string())),
    };
    json!({
        "name": c.name,
        "expect": c.expect,
        "model": model.label,
        "said": c.said,
        "check_note": check,
        "draw": gate.planned.map(|d| d.as_str()),
        "asked": gate.asked.as_ref().map(harness::clarify_json),
        "steps": steps.len(),
        "findings": findings(&steps, gate.asked.is_some()),
        "lesson": steps.iter().map(summarize).collect::<Vec<_>>(),
        "thinking": thinking.unwrap_or("default"),
        "host": host,
        "first_sentence_ms": first_sentence,
        "first_say_ms": first_say,
        "ttft_ms": ttft,
        "total_ms": total_ms,
        "usage": usage,
        "cost": cost,
        "error": error,
        "raw": raw.chars().take(60000).collect::<String>(),
    })
}

/// `MAVEN_REASONING=off|low` (live test only): run the lessons with the model's
/// thinking turned off or down, to compare with the default.
fn thinking_override(model: &mut store::ModelDef) -> Option<&'static str> {
    let want = std::env::var("MAVEN_REASONING").ok()?;
    let (label, patch) = match (want.as_str(), model.provider.as_str()) {
        ("off", "anthropic") => ("off", json!({"thinking": {"type": "disabled"}})),
        ("low", "anthropic") => ("low", json!({"output_config": {"effort": "low"}})),
        ("off", _) => ("off", json!({"reasoning": {"enabled": false}})),
        ("low", _) => ("low", json!({"reasoning": {"effort": "low"}})),
        _ => return None,
    };
    patch_extra(model, patch);
    Some(label)
}

/// Live test only: send an OpenRouter lesson to one host ("anthropic",
/// "amazon-bedrock", "google-vertex", ...) with no fallback to the others.
fn force_host(model: &mut store::ModelDef, slug: &str) -> bool {
    if model.provider != "openrouter" || slug.is_empty() {
        return false;
    }
    patch_extra(model, json!({"provider": {"order": [slug], "allow_fallbacks": false}}));
    true
}

fn patch_extra(model: &mut store::ModelDef, patch: Value) {
    let mut extra = model.extra.clone().filter(Value::is_object).unwrap_or_else(|| json!({}));
    for (k, v) in patch.as_object().into_iter().flatten() {
        extra[k] = v.clone();
    }
    model.extra = Some(extra);
}

/// How far the first `"say"` in the stream has got: its first sentence ended,
/// and the whole string ended (while the rest of its step may still be coming).
fn say_progress(raw: &str) -> (bool, bool) {
    let Some(k) = raw.find("\"say\"") else { return (false, false) };
    let mut it = raw[k + 5..].chars().skip_while(|c| c.is_whitespace() || *c == ':');
    if it.next() != Some('"') {
        return (false, false);
    }
    let (mut esc, mut after_stop, mut sentence) = (false, false, false);
    for ch in it {
        if esc {
            esc = false;
            after_stop = false;
            continue;
        }
        match ch {
            '\\' => esc = true,
            '"' => return (true, true),
            ' ' if after_stop => sentence = true,
            _ => {}
        }
        after_stop = matches!(ch, '.' | '!' | '?');
    }
    (sentence, false)
}

/// One step, short: what was said and what was drawn.
fn summarize(step: &Value) -> Value {
    let board: Vec<String> = step
        .get("board")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|it| {
                    let kind = it["type"].as_str().unwrap_or("?");
                    match kind {
                        "scene" => {
                            let nodes: Vec<String> = it["nodes"].as_array().map(|a| a.iter().map(|n| format!("{}:{}", n["id"].as_str().unwrap_or("?"), n["obj"].as_str().unwrap_or(""))).collect()).unwrap_or_default();
                            let links: Vec<String> = it["links"].as_array().map(|a| a.iter().map(|l| format!("{}>{} {}", l["from"].as_str().unwrap_or("?"), l["to"].as_str().unwrap_or("?"), l["label"].as_str().unwrap_or(""))).collect()).unwrap_or_default();
                            format!("scene {} +[{}] links[{}]", it["id"].as_str().unwrap_or("?"), nodes.join(", "), links.join("; "))
                        }
                        "focus3d" => format!("focus3d {}", it["on"]),
                        _ => format!("{kind} {}", it["text"].as_str().or(it["id"].as_str()).unwrap_or("")),
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    json!({"say": step["say"], "board": board, "screen": step.get("screen").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0), "clarify": step.get("clarify")})
}

/// The things the prompt asks for, checked: scene built up gradually, every
/// part linked, parts named as they appear, no loose text boxes beside a scene.
fn findings(steps: &[Value], asked: bool) -> Value {
    let mut scene_steps = 0;
    let mut first_scene_nodes: Option<usize> = None;
    let mut nodes: Vec<(String, String, String)> = vec![]; // id, label, obj
    let mut linked: HashSet<String> = HashSet::new();
    let mut named = 0;
    let mut fresh_total = 0;
    let mut loose = 0;
    let mut boards = 0;
    for st in steps {
        let say = st["say"].as_str().unwrap_or("").to_lowercase();
        let Some(items) = st.get("board").and_then(Value::as_array) else { continue };
        boards += 1;
        let has_scene = items.iter().any(|i| i["type"] == "scene");
        for it in items {
            match it["type"].as_str().unwrap_or("") {
                "scene" => {
                    scene_steps += 1;
                    let mut fresh = 0;
                    for n in it["nodes"].as_array().into_iter().flatten() {
                        let id = n["id"].as_str().unwrap_or("").to_string();
                        if id.is_empty() || nodes.iter().any(|(x, _, _)| *x == id) {
                            continue;
                        }
                        let label = n["label"].as_str().unwrap_or("").to_lowercase();
                        let obj = n["obj"].as_str().unwrap_or("").to_lowercase();
                        if n.get("on").and_then(Value::as_str).is_some() {
                            linked.insert(id.clone());
                        }
                        // named in this step's words: its label or one of its own words (generic
                        // words like "server" don't pick out one part; the app's pacing ignores them too)
                        const GENERIC: &[&str] = &["the", "and", "your", "service", "server", "app", "data", "thing", "part", "box", "node", "new", "old"];
                        let words: Vec<&str> = label.split(|c: char| !c.is_alphanumeric() && c != '.').filter(|w| w.len() >= 3 && !GENERIC.contains(w)).collect();
                        let has = |w: &str| say.split(|c: char| !c.is_alphanumeric() && c != '.').any(|x| x == w);
                        if (!label.is_empty() && say.contains(&label)) || words.iter().any(|w| has(w)) || (!obj.is_empty() && !GENERIC.contains(&obj.as_str()) && has(&obj)) {
                            named += 1;
                        }
                        nodes.push((id, label, obj));
                        fresh += 1;
                        fresh_total += 1;
                    }
                    if first_scene_nodes.is_none() {
                        first_scene_nodes = Some(fresh);
                    }
                    for l in it["links"].as_array().into_iter().flatten() {
                        for end in ["from", "to"] {
                            if let Some(x) = l[end].as_str() {
                                linked.insert(x.to_string());
                            }
                        }
                    }
                }
                "write" | "box" | "icon" if has_scene => loose += 1,
                _ => {}
            }
        }
    }
    let unlinked: Vec<String> = nodes.iter().filter(|(id, _, _)| !linked.contains(id)).map(|(id, _, _)| id.clone()).collect();
    json!({
        "asked_first": asked,
        "steps_with_drawing": boards,
        "scene_steps": scene_steps,
        "scene_parts": nodes.len(),
        "first_step_parts": first_scene_nodes,
        "parts_named_when_they_appear": format!("{named}/{fresh_total}"),
        "unlinked_parts": unlinked,
        "loose_boxes_beside_a_scene": loose,
    })
}

/// `Maven --chat-test [report.json]`: how fast small talk is answered now.
/// Each phrase goes through the talk-or-teach check; small talk is sent to
/// the small-talk model with its short prompt (as the app does), timing the
/// first sentence it could speak. Nothing is shown and nothing is spoken.
pub fn chat_run(out: &str) -> i32 {
    if let Err(e) = store::ensure() {
        eprintln!("chat test: {e}");
        return 2;
    }
    let report = tauri::async_runtime::block_on(chat_all());
    let text = serde_json::to_string_pretty(&report).unwrap_or_default();
    println!("{text}");
    match std::fs::write(out, &text) {
        Ok(_) => 0,
        Err(e) => {
            eprintln!("chat test: cannot write {out}: {e}");
            2
        }
    }
}

const CHAT_PHRASES: &[&str] = &[
    "hey there, how's it going",
    "hi Maven",
    "thanks, that was really helpful",
    "who are you",
    "I'm so nervous about my exam tomorrow",
    "tell me a joke",
    "what is recursion",
    "explain this",
];

async fn chat_all() -> Value {
    let settings = store::load_settings();
    let cfg = store::load_models();
    let key_name = settings.routing.chat.clone();
    let Some(model) = cfg.models.get(&key_name).cloned() else {
        return json!({"error": format!("no model called {key_name}")});
    };
    let Some(api_key) = store::get_key(&model.provider) else {
        return json!({"error": format!("no key for {}", model.provider)});
    };
    let rounds: usize = std::env::var("MAVEN_ROUNDS").ok().and_then(|r| r.parse().ok()).unwrap_or(2).clamp(1, 5);
    let mut rows = vec![];
    let mut total = 0.0;
    for round in 0..rounds {
        for said in CHAT_PHRASES {
            let lane = harness::lane(said);
            if lane == harness::Lane::Teach {
                if round == 0 {
                    rows.push(json!({"said": said, "lane": "teach"}));
                }
                continue;
            }
            let req = Req {
                system: vec![part(lesson::chat_system(), false)],
                messages: vec![Msg { role: "user", parts: vec![part(said.to_string(), false)] }],
                max_tokens: lesson::max_tokens_for(&cfg, "chat"),
                web: false,
            };
            let started = Instant::now();
            let (mut raw, mut pending) = (String::new(), String::new());
            let mut decided: Option<bool> = None;
            let mut first_sentence: Option<u128> = None;
            let r = llm::stream_until(&cfg, &model, &api_key, &req, |t| {
                raw.push_str(t);
                if decided.is_none() {
                    decided = lesson::handed_off(&raw);
                    match decided {
                        None => return true,
                        Some(true) => return false,
                        Some(false) => pending.push_str(&raw),
                    }
                } else {
                    pending.push_str(t);
                }
                if !lesson::take_sentences(&mut pending, false).is_empty() {
                    first_sentence.get_or_insert(started.elapsed().as_millis());
                }
                true
            })
            .await;
            let total_ms = started.elapsed().as_millis();
            if decided == Some(false) {
                first_sentence.get_or_insert(total_ms);
            }
            let (usage, cost, error) = match r {
                Ok(mut u) => {
                    u.complete_estimate(&req, &raw);
                    let c = llm::cost(&model, &u, settings.gemini_free_tier);
                    let mut row = store::UsageRow { ts: chrono::Utc::now().to_rfc3339(), mode: "chat-test".into(), model: key_name.clone(), input: u.input, output: u.output, cost: c, total_ms: total_ms as u64, ..Default::default() };
                    u.timing_into(0, &mut row);
                    store::log_usage(&row);
                    (json!(u), c, None)
                }
                Err(e) => (Value::Null, 0.0, Some(e.to_string())),
            };
            total += cost;
            rows.push(json!({
                "said": said, "lane": format!("{lane:?}").to_lowercase(), "round": round + 1, "handed_off": decided == Some(true),
                "first_sentence_ms": first_sentence, "total_ms": total_ms, "reply": raw.trim(), "usage": usage, "cost": cost, "error": error,
            }));
        }
    }
    json!({"when": chrono::Local::now().to_rfc3339(), "model": model.label, "total_cost": total, "rows": rows})
}
