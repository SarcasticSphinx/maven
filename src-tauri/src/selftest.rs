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

struct Case {
    name: &'static str,
    /// What a good lesson does here.
    expect: &'static str,
    mode: &'static str,
    app: &'static str,
    title: &'static str,
    /// The page (also what is on screen).
    page: &'static str,
    selection: &'static str,
    /// What the learner said.
    said: &'static str,
}

const CASES: &[Case] = &[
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
    let mut cases = vec![];
    let mut total = 0.0;
    for c in CASES {
        let r = run_case(&settings, &cfg, c).await;
        total += r["cost"].as_f64().unwrap_or(0.0);
        cases.push(r);
    }
    json!({"when": chrono::Local::now().to_rfc3339(), "total_cost": total, "cases": cases})
}

async fn run_case(settings: &store::Settings, cfg: &store::ModelsConfig, c: &Case) -> Value {
    // the model a lesson of this kind is routed to, with Maven's own key
    let wanted = match c.mode {
        "question" => settings.routing.question.clone(),
        "deeper" => settings.routing.deeper.clone(),
        "expert" => settings.routing.expert.clone(),
        _ => settings.routing.quick.clone(),
    };
    let found = cfg
        .models
        .get(&wanted)
        .cloned()
        .map(|m| (wanted.clone(), m))
        .or_else(|| cfg.models.iter().find(|(_, m)| m.same_as.as_deref() == Some(wanted.as_str())).map(|(k, m)| (k.clone(), m.clone())));
    let Some((key_name, model)) = found else {
        return json!({"name": c.name, "error": format!("no model called {wanted}")});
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
    let req = Req { system: lesson::system_parts(), messages: vec![Msg { role: "user", parts: vec![part(a, true), part(b, false)] }], max_tokens: lesson::max_tokens_for(cfg, c.mode) };

    let started = Instant::now();
    let mut ttft: Option<u128> = None;
    let mut scanner = ObjectScanner::default();
    let mut gate = Gate::new(c.mode);
    let mut steps: Vec<Value> = vec![];
    let mut raw = String::new();
    let result = llm::stream_until(cfg, &model, &api_key, &req, |t| {
        raw.push_str(t);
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
            store::log_usage(&store::UsageRow {
                ts: chrono::Utc::now().to_rfc3339(),
                mode: "selftest".into(),
                model: key_name.clone(),
                input: u.input,
                output: u.output,
                cache_read: u.cache_read,
                cache_write: u.cache_write,
                cost,
                ttft_ms: ttft.unwrap_or(0) as u64,
                total_ms,
            });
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
        "ttft_ms": ttft,
        "total_ms": total_ms,
        "usage": usage,
        "cost": cost,
        "error": error,
        "raw": raw.chars().take(12000).collect::<String>(),
    })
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
