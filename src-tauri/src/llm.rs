//! Provider adapters. Every provider sits behind `stream()`, so swapping a model
//! is a settings change. Two wire formats cover all providers in models.json:
//! Anthropic Messages (with prompt caching) and OpenAI-compatible chat
//! completions (Groq, Gemini's OpenAI endpoint, OpenAI).
//!
//! Keys stay here in Rust; the webview never sees them.

use crate::store::{self, ModelDef, ModelsConfig};
use anyhow::{anyhow, bail, Result};
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::{Duration, Instant};

/// One shared HTTP/2 client: TLS + connection stay warm between hotkey presses.
pub static CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(600))
        .pool_max_idle_per_host(4)
        .tcp_keepalive(Duration::from_secs(30))
        .http2_keep_alive_interval(Duration::from_secs(30))
        .http2_keep_alive_while_idle(true)
        .connect_timeout(Duration::from_secs(10))
        .build()
        .expect("http client")
});

#[derive(Clone)]
pub struct Part {
    pub text: String,
    /// Put a cache breakpoint after this part (Anthropic). Others cache prefixes implicitly.
    pub cache: bool,
    /// (media type, base64 data): an image instead of text.
    pub image: Option<(String, String)>,
}
pub fn part(text: impl Into<String>, cache: bool) -> Part {
    Part { text: text.into(), cache, image: None }
}
pub fn image_part(mime: &str, b64: &str) -> Part {
    Part { text: String::new(), cache: false, image: Some((mime.to_string(), b64.to_string())) }
}
fn keep(p: &Part) -> bool {
    p.image.is_some() || !p.text.is_empty()
}

#[derive(Clone)]
pub struct Msg {
    pub role: &'static str,
    pub parts: Vec<Part>,
}

pub struct Req {
    pub system: Vec<Part>,
    pub messages: Vec<Msg>,
    pub max_tokens: u32,
    /// Offer the model a web search it may call when the question needs fresh
    /// or checkable facts (OpenRouter only; ignored elsewhere). The model
    /// decides, so a lesson that needs no lookup costs nothing extra.
    pub web: bool,
}

/// A web page the answer drew on, shown under the lesson as a link.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Source {
    pub url: String,
    pub title: String,
}

impl Req {
    /// Rough input size in tokens (~4 characters each, an image ~1,500), for
    /// when a reply was cut short before the provider reported its counts.
    pub fn estimate_tokens(&self) -> u64 {
        let part = |p: &Part| if p.image.is_some() { 1500 } else { p.text.chars().count() as u64 / 4 };
        self.system.iter().map(part).sum::<u64>() + self.messages.iter().flat_map(|m| m.parts.iter()).map(part).sum::<u64>()
    }
}

impl Usage {
    /// We stopped reading early: fill in what the provider never reported, so
    /// the month's spend (and the budget guard) still counts this call.
    pub fn complete_estimate(&mut self, req: &Req, reply: &str) {
        if !self.stopped {
            return;
        }
        self.output = self.output.max(reply.chars().count() as u64 / 4);
        if self.input == 0 && self.cache_read == 0 && self.cache_write == 0 {
            self.input = req.estimate_tokens();
        }
    }

    /// Copy where the wait went into a usage-log row, as ms after the lesson
    /// started; `sent_ms` is when the request went out.
    pub fn timing_into(&self, sent_ms: u64, row: &mut store::UsageRow) {
        let at = |t: Option<u64>| t.map(|t| sent_ms + t);
        row.sent_ms = Some(sent_ms);
        row.first_byte_ms = at(self.first_event_ms);
        row.first_think_ms = at(self.first_reasoning_ms);
        row.first_text_ms = at(self.first_text_ms);
        row.reasoning = self.reasoning;
        row.upstream = self.upstream.clone();
    }
}

#[derive(Default, Serialize, Clone, Debug)]
pub struct Usage {
    pub input: u64,
    pub output: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    /// The provider's own figure for what this call cost (OpenRouter reports it).
    pub billed: Option<f64>,
    /// We stopped reading early: the provider's final counts never arrived.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stopped: bool,
    /// Where the wait went, in ms after the request was sent: the HTTP reply
    /// started, the first streamed event, the first hidden reasoning (thinking)
    /// and the first visible text.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub headers_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_event_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_reasoning_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_text_ms: Option<u64>,
    /// Hidden reasoning tokens (already counted in `output`), when the provider reports them.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<u64>,
    /// Which upstream served the call (OpenRouter names one).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
    /// Web searches the model ran for this answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub searches: Option<u64>,
    /// The pages those searches cited, in order, each once.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub sources: Vec<Source>,
}

impl Usage {
    fn add_sources(&mut self, annotations: Option<&Value>) {
        let Some(list) = annotations.and_then(Value::as_array) else { return };
        for a in list {
            let c = a.get("url_citation").unwrap_or(a);
            let Some(url) = c.get("url").and_then(Value::as_str).map(str::trim).filter(|u| u.starts_with("http")) else { continue };
            if self.sources.iter().any(|s| s.url == url) {
                continue;
            }
            let title = c.get("title").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(String::from).unwrap_or_else(|| host(url));
            self.sources.push(Source { url: url.to_string(), title });
        }
    }
}

/// "https://www.nasa.gov/x" -> "nasa.gov"
pub fn host(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or(url);
    let h = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    h.trim_start_matches("www.").to_string()
}

/// What one web search costs on top of tokens when the provider doesn't
/// report a total (Exa, up to 10 results).
pub const SEARCH_FEE: f64 = 0.007;

pub fn cost(m: &ModelDef, u: &Usage, free: bool) -> f64 {
    if free && m.free_tier {
        return 0.0;
    }
    if let Some(b) = u.billed {
        return b;
    }
    let per = 1_000_000.0;
    u.searches.unwrap_or(0) as f64 * SEARCH_FEE
        + (u.input as f64 * m.input
        + u.output as f64 * m.output
        + u.cache_read as f64 * m.cache_read.unwrap_or(m.input)
        + u.cache_write as f64 * m.cache_write.unwrap_or(m.input))
        / per
}

pub async fn stream(cfg: &ModelsConfig, model: &ModelDef, key: &str, req: &Req, mut on_text: impl FnMut(&str)) -> Result<Usage> {
    stream_until(cfg, model, key, req, |t| {
        on_text(t);
        true
    })
    .await
}

/// Nothing at all from the provider for this long (OpenRouter sends a sign of
/// life every few seconds while a model thinks): the connection is dead. Say so
/// instead of leaving the learner waiting for ever.
const SILENCE: Duration = Duration::from_secs(60);

fn silent(label: &str) -> anyhow::Error {
    anyhow!("{label} stopped answering. Check your internet connection, then ask again.")
}

/// Like `stream`, but `on_text` returns false to stop reading (the reply is
/// complete for our purposes, e.g. the model asked a question first). The
/// connection is dropped, so the model stops generating and billing.
pub async fn stream_until(
    cfg: &ModelsConfig,
    model: &ModelDef,
    key: &str,
    req: &Req,
    mut on_text: impl FnMut(&str) -> bool,
) -> Result<Usage> {
    let base = cfg
        .providers
        .get(&model.provider)
        .map(|p| p.base.trim_end_matches('/').to_string())
        .ok_or_else(|| anyhow!("unknown provider {}", model.provider))?;

    let anthropic = model.provider == "anthropic";
    let t0 = Instant::now();
    let now = move || t0.elapsed().as_millis() as u64;
    let asked = async {
        Ok::<_, anyhow::Error>(if anthropic {
        let system: Vec<Value> = req
            .system
            .iter()
            .filter(|p| !p.text.trim().is_empty())
            .map(|p| block(p))
            .collect();
        let messages: Vec<Value> = req
            .messages
            .iter()
            .map(|m| json!({"role": m.role, "content": m.parts.iter().filter(|p| keep(p)).map(block).collect::<Vec<_>>()}))
            .collect();
        let mut body = json!({
            "model": model.id,
            "max_tokens": req.max_tokens,
            "stream": true,
            "system": system,
            "messages": messages,
        });
        merge_extra(&mut body, &model.extra);
        CLIENT
            .post(format!("{base}/v1/messages"))
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01")
            .json(&body)
            .send()
            .await?
    } else {
        let mut messages = vec![];
        let has_image = req.messages.iter().any(|m| m.parts.iter().any(|p| p.image.is_some()));
        // Explicit 12-hour caching only when your habits make it pay (see
        // store::long_cache_pays); otherwise OpenAI's automatic cache, whose
        // first uncached request bills at the plain input price.
        let explicit = openai_explicit(model) && store::long_cache_pays();
        if explicit {
            // Only the marked prefixes are written: the teaching prompt for 12
            // hours, the document for 30 minutes. The per-question tail is never
            // written, so it bills at the plain input price.
            let ttl = "12h";
            let sys: Vec<Value> = req.system.iter().filter(|p| !p.text.trim().is_empty()).map(|p| oa_explicit(p, ttl)).collect();
            messages.push(json!({"role": "system", "content": sys}));
            for m in &req.messages {
                let parts: Vec<Value> = m.parts.iter().filter(|p| keep(p)).map(|p| oa_explicit(p, "30m")).collect();
                messages.push(json!({"role": m.role, "content": parts}));
            }
        } else if model.cache_control || has_image {
            // Content as parts so Claude-via-OpenRouter gets the same cache breakpoints
            // as the direct Anthropic adapter (system + me.md + examples, then Block A).
            let sys = |p: &Part| if model.cache_control { block(p) } else { json!({"type": "text", "text": p.text}) };
            let system: Vec<Value> = req.system.iter().filter(|p| !p.text.trim().is_empty()).map(sys).collect();
            messages.push(json!({"role": "system", "content": system}));
            for m in &req.messages {
                let parts: Vec<Value> = m.parts.iter().filter(|p| keep(p)).map(|p| oa_block(p, model.cache_control)).collect();
                messages.push(json!({"role": m.role, "content": parts}));
            }
        } else {
            let system = req.system.iter().map(|p| p.text.as_str()).filter(|t| !t.trim().is_empty()).collect::<Vec<_>>().join("\n\n");
            messages.push(json!({"role": "system", "content": system}));
            for m in &req.messages {
                let text = m.parts.iter().map(|p| p.text.as_str()).collect::<Vec<_>>().join("\n\n");
                messages.push(json!({"role": m.role, "content": text}));
            }
        }
        let mut body = json!({
            "model": model.id,
            "max_tokens": req.max_tokens,
            "stream": true,
            "stream_options": {"include_usage": true},
            "messages": messages,
        });
        if model.provider == "openrouter" {
            body["usage"] = json!({"include": true});
        }
        if openai_explicit(model) {
            // The cache lives with one provider. Ask for OpenAI itself every
            // time (others only if it is down), so a break longer than
            // OpenRouter's one-hour sticky routing doesn't land on a cold copy.
            body["provider"] = json!({"order": ["openai"], "allow_fallbacks": true});
        }
        if explicit {
            body["prompt_cache_options"] = json!({"mode": "explicit", "ttl": "30m"});
        }
        merge_extra(&mut body, &model.extra);
        let post = |body: &Value| {
            let mut r = CLIENT.post(format!("{base}/chat/completions")).bearer_auth(key);
            if model.provider == "openrouter" {
                r = r.header("X-Title", "Maven");
            }
            r.json(body).send()
        };
        if req.web && model.provider == "openrouter" {
            let mut with_web = body.clone();
            with_web["tools"] = json!([web_tool(&cfg.web_search)]);
            let r = post(&with_web).await?;
            // A model or upstream that can't take tools: answer without searching.
            if matches!(r.status().as_u16(), 400 | 404 | 422) {
                post(&body).await?
            } else {
                r
            }
        } else {
            post(&body).await?
        }
        })
    };
    let resp = tokio::time::timeout(SILENCE, asked).await.map_err(|_| silent(&model.label))??;

    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().await.unwrap_or_default();
        let msg = serde_json::from_str::<Value>(&text)
            .ok()
            .and_then(|v| {
                v.pointer("/error/message")
                    .or_else(|| v.pointer("/0/error/message"))
                    .and_then(Value::as_str)
                    .map(String::from)
            })
            .unwrap_or_else(|| text.chars().take(300).collect());
        let who = cfg.providers.get(&model.provider).map(|p| p.label.as_str()).unwrap_or(&model.provider);
        bail!("{}", http_error(&model.label, who, status.as_u16(), &msg));
    }

    let mut usage = Usage { headers_ms: Some(now()), ..Default::default() };
    let mut buf = String::new();
    let mut bytes = resp.bytes_stream();
    while let Some(chunk) = tokio::time::timeout(SILENCE, bytes.next()).await.map_err(|_| silent(&model.label))? {
        let chunk = chunk?;
        buf.push_str(&String::from_utf8_lossy(&chunk));
        while let Some(nl) = buf.find('\n') {
            let line = buf[..nl].trim_end_matches('\r').to_string();
            buf.drain(..=nl);
            let Some(data) = line.strip_prefix("data:") else { continue };
            let data = data.trim();
            if data == "[DONE]" || data.is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
            usage.first_event_ms.get_or_insert_with(now);
            if anthropic {
                match v["type"].as_str().unwrap_or("") {
                    "content_block_start" => {
                        if matches!(v["content_block"]["type"].as_str(), Some("thinking" | "redacted_thinking")) {
                            usage.first_reasoning_ms.get_or_insert_with(now);
                        }
                    }
                    "message_start" => {
                        let u = &v["message"]["usage"];
                        usage.input = u["input_tokens"].as_u64().unwrap_or(0);
                        usage.cache_read = u["cache_read_input_tokens"].as_u64().unwrap_or(0);
                        usage.cache_write = u["cache_creation_input_tokens"].as_u64().unwrap_or(0);
                        usage.output = u["output_tokens"].as_u64().unwrap_or(0);
                    }
                    "content_block_delta" => {
                        if v["delta"]["type"] == "thinking_delta" {
                            usage.first_reasoning_ms.get_or_insert_with(now);
                        }
                        if let Some(t) = v["delta"]["text"].as_str() {
                            if !t.is_empty() {
                                usage.first_text_ms.get_or_insert_with(now);
                            }
                            if !on_text(t) {
                                usage.stopped = true;
                                return Ok(usage);
                            }
                        }
                    }
                    "message_delta" => {
                        if let Some(o) = v["usage"]["output_tokens"].as_u64() {
                            usage.output = o;
                        }
                    }
                    "error" => bail!("{}: {}", model.label, v["error"]["message"].as_str().unwrap_or("stream error")),
                    _ => {}
                }
            } else {
                if usage.upstream.is_none() {
                    usage.upstream = v.get("provider").and_then(Value::as_str).map(String::from);
                }
                let delta = v.pointer("/choices/0/delta");
                let said = |k: &str| delta.and_then(|d| d.get(k)).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
                let details = delta.and_then(|d| d.get("reasoning_details")).and_then(Value::as_array).is_some_and(|a| !a.is_empty());
                if said("reasoning") || said("reasoning_content") || details {
                    usage.first_reasoning_ms.get_or_insert_with(now);
                }
                if let Some(t) = v.pointer("/choices/0/delta/content").and_then(Value::as_str) {
                    if !t.is_empty() {
                        usage.first_text_ms.get_or_insert_with(now);
                    }
                    if !on_text(t) {
                        usage.stopped = true;
                        return Ok(usage);
                    }
                }
                usage.add_sources(v.pointer("/choices/0/delta/annotations"));
                usage.add_sources(v.pointer("/choices/0/message/annotations"));
                if let Some(u) = v.get("usage").filter(|u| u.is_object()) {
                    if let Some(n) = u.pointer("/server_tool_use_details/web_search_requests").and_then(Value::as_u64) {
                        usage.searches = Some(n);
                    }
                    let cached = u.pointer("/prompt_tokens_details/cached_tokens").and_then(Value::as_u64).unwrap_or(0);
                    let written = u.pointer("/prompt_tokens_details/cache_write_tokens").and_then(Value::as_u64).unwrap_or(0);
                    usage.input = u["prompt_tokens"].as_u64().unwrap_or(0).saturating_sub(cached + written);
                    usage.cache_read = cached;
                    usage.cache_write = written;
                    usage.output = u["completion_tokens"].as_u64().unwrap_or(0);
                    usage.reasoning = u.pointer("/completion_tokens_details/reasoning_tokens").and_then(Value::as_u64);
                    usage.billed = u.get("cost").and_then(Value::as_f64);
                }
                if let Some(e) = v.get("error").filter(|e| e.is_object()) {
                    bail!("{}: {}", model.label, e["message"].as_str().unwrap_or("stream error"));
                }
            }
        }
    }
    check_explicit(model, req, &usage);
    Ok(usage)
}

/// GPT-5.6 and newer through OpenRouter take explicit cache breakpoints with
/// a lifetime of their own ("30m" or "12h"). Older OpenAI models cache
/// automatically and charge nothing extra to write, so they are left alone.
pub fn openai_explicit(model: &ModelDef) -> bool {
    if model.provider != "openrouter" || EXPLICIT_REFUSED.load(std::sync::atomic::Ordering::Relaxed) {
        return false;
    }
    let Some(rest) = model.id.strip_prefix("openai/gpt-") else { return false };
    let version: String = rest.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let mut nums = version.split('.').map(|n| n.parse::<u32>().unwrap_or(0));
    (nums.next().unwrap_or(0), nums.next().unwrap_or(0)) >= (5, 6)
}

/// Set when a long prompt sent with explicit breakpoints came back neither
/// read from nor written to the cache: the breakpoints were not understood,
/// so go back to automatic caching until Maven restarts.
static EXPLICIT_REFUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn check_explicit(model: &ModelDef, req: &Req, usage: &Usage) {
    let long = req.system.iter().map(|p| p.text.len()).sum::<usize>() > 8000;
    let counted = usage.input + usage.cache_read + usage.cache_write > 0;
    if openai_explicit(model) && store::long_cache_pays() && long && counted && !usage.stopped && usage.cache_read == 0 && usage.cache_write == 0 {
        eprintln!("[maven] {}: explicit cache breakpoints were ignored; using automatic caching", model.label);
        EXPLICIT_REFUSED.store(true, std::sync::atomic::Ordering::Relaxed);
    }
}

/// A text part with an OpenAI explicit cache breakpoint after it when marked.
fn oa_explicit(p: &Part, ttl: &str) -> Value {
    let mut v = oa_block(p, false);
    if p.cache && p.image.is_none() {
        v["prompt_cache_breakpoint"] = json!({"mode": "explicit", "ttl": ttl});
    }
    v
}

/// OpenRouter's web search server tool, as models.json "web_search" sets it up.
fn web_tool(w: &store::WebSearch) -> Value {
    json!({"type": "openrouter:web_search", "parameters": {
        "engine": w.engine,
        "max_results": w.max_results,
        "max_total_results": w.max_total_results,
        "search_context_size": w.context,
    }})
}

/// OpenAI-compatible content part (OpenRouter, Gemini, OpenAI).
fn oa_block(p: &Part, cache: bool) -> Value {
    if let Some((mime, data)) = &p.image {
        return json!({"type": "image_url", "image_url": {"url": format!("data:{mime};base64,{data}")}});
    }
    if cache { block(p) } else { json!({"type": "text", "text": p.text}) }
}

fn block(p: &Part) -> Value {
    if let Some((mime, data)) = &p.image {
        return json!({"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}});
    }
    if p.cache {
        json!({"type": "text", "text": p.text, "cache_control": {"type": "ephemeral"}})
    } else {
        json!({"type": "text", "text": p.text})
    }
}

fn merge_extra(body: &mut Value, extra: &Option<Value>) {
    if let Some(Value::Object(map)) = extra {
        for (k, v) in map {
            body[k] = v.clone();
        }
    }
}

/// Tiny authenticated GET that keeps the TLS/HTTP2 connection to a provider warm.
pub async fn warm(cfg: &ModelsConfig, provider: &str, key: &str) {
    let Some(p) = cfg.providers.get(provider) else { return };
    let base = p.base.trim_end_matches('/');
    let req = if provider == "anthropic" {
        CLIENT
            .get(format!("{base}/v1/models?limit=1"))
            .header("x-api-key", key)
            .header("anthropic-version", "2023-06-01")
    } else {
        CLIENT.get(format!("{base}/models")).bearer_auth(key)
    };
    let _ = tokio::time::timeout(Duration::from_secs(8), req.send()).await;
}

/// Pulls complete top-level JSON objects out of a token stream, whatever the
/// line breaks look like. Lesson steps are emitted the moment their closing
/// brace arrives, so step 1 plays while step 2 is still being generated.
#[derive(Default)]
pub struct ObjectScanner {
    buf: String,
    depth: i32,
    in_str: bool,
    esc: bool,
    start: Option<usize>,
}

impl ObjectScanner {
    /// The object still being written, from its opening brace (None between objects).
    pub fn partial(&self) -> Option<&str> {
        self.start.filter(|_| self.depth > 0).and_then(|s| self.buf.get(s..))
    }

    pub fn push(&mut self, text: &str) -> Vec<Value> {
        let mut out = vec![];
        for ch in text.chars() {
            let idx = self.buf.len();
            self.buf.push(ch);
            if self.in_str {
                if self.esc {
                    self.esc = false;
                } else if ch == '\\' {
                    self.esc = true;
                } else if ch == '"' {
                    self.in_str = false;
                }
                continue;
            }
            match ch {
                '"' if self.depth > 0 => self.in_str = true,
                '{' => {
                    if self.depth == 0 {
                        self.start = Some(idx);
                    }
                    self.depth += 1;
                }
                '}' if self.depth > 0 => {
                    self.depth -= 1;
                    if self.depth == 0 {
                        if let Some(s) = self.start.take() {
                            if let Ok(v) = serde_json::from_str::<Value>(&self.buf[s..]) {
                                out.push(v);
                            }
                        }
                        self.buf.clear();
                    }
                }
                _ => {}
            }
        }
        if self.depth == 0 && self.buf.len() > 4096 {
            self.buf.clear();
        }
        out
    }
}

/// What a refused request tells the user. A key that hit the spending limit
/// set on it is still a good key (OpenRouter answers 403 "Key limit exceeded"),
/// so it gets its own advice instead of "save the key again".
fn http_error(label: &str, who: &str, status: u16, msg: &str) -> String {
    let m = msg.to_lowercase();
    if (status == 401 || status == 403) && m.contains("limit") && (m.contains("key") || m.contains("exceeded")) {
        return format!(
            "{label} {status}: {msg} — the key works, but it has used up the spending limit set on it at {who}. Raise or remove that key's limit on {who}'s website; there is no need to save the key again."
        );
    }
    match status {
        401 | 403 => format!(
            "{label} {status}: {msg} — {who} rejected the saved key. Copy the whole key again from {who}'s website and save it in Settings → API keys → {who}."
        ),
        402 => format!("{label} 402: {msg} — out of credit on this account."),
        _ => format!("{label} {status}: {msg}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(provider: &str, id: &str) -> ModelDef {
        serde_json::from_value(json!({"provider": provider, "id": id, "label": id, "input": 2.0, "output": 10.0})).unwrap()
    }

    #[test]
    fn explicit_cache_breakpoints_only_for_new_openai_models_on_openrouter() {
        assert!(openai_explicit(&model("openrouter", "openai/gpt-6.2-sol")));
        assert!(openai_explicit(&model("openrouter", "openai/gpt-5.6")));
        assert!(!openai_explicit(&model("openrouter", "openai/gpt-5.5")));
        assert!(!openai_explicit(&model("openrouter", "openai/gpt-oss-120b")));
        assert!(!openai_explicit(&model("openrouter", "anthropic/claude-haiku-5.5")));
        assert!(!openai_explicit(&model("openai", "gpt-6.2-sol")));
    }

    #[test]
    fn breakpoints_carry_their_lifetime_and_unmarked_parts_none() {
        let v = oa_explicit(&part("teaching prompt", true), "12h");
        assert_eq!(v["prompt_cache_breakpoint"], json!({"mode": "explicit", "ttl": "12h"}));
        assert_eq!(v["text"], "teaching prompt");
        assert!(oa_explicit(&part("question", false), "30m").get("prompt_cache_breakpoint").is_none());
        assert!(oa_explicit(&image_part("image/png", "AAAA"), "30m").get("prompt_cache_breakpoint").is_none());
    }

    #[test]
    fn a_spent_key_limit_is_not_a_bad_key() {
        let spent = http_error("Claude Haiku 5.5 (OpenRouter)", "OpenRouter", 403, "Key limit exceeded (total limit). $1.00 of $1.00 used; does not reset.");
        assert!(spent.contains("spending limit") && !spent.contains("save it in Settings"), "{spent}");
        let bad = http_error("Claude Haiku 5.5 (OpenRouter)", "OpenRouter", 401, "No auth credentials found");
        assert!(bad.contains("rejected the saved key"), "{bad}");
        assert!(http_error("x", "OpenRouter", 402, "Insufficient credits").contains("out of credit"));
        assert_eq!(http_error("x", "OpenRouter", 500, "boom"), "x 500: boom");
    }

    #[test]
    fn a_reply_cut_short_still_counts() {
        let req = Req {
            system: vec![Part { text: "x".repeat(4000), cache: true, image: None }],
            messages: vec![Msg { role: "user", parts: vec![Part { text: "y".repeat(800), cache: false, image: None }, Part { text: String::new(), cache: false, image: Some(("image/png".into(), "AAAA".into())) }] }],
            max_tokens: 100,
            web: false,
        };
        assert_eq!(req.estimate_tokens(), 1000 + 200 + 1500);
        // stopped before the provider's counts came: estimated from the request and reply
        let mut u = Usage { stopped: true, ..Default::default() };
        u.complete_estimate(&req, &"z".repeat(400));
        assert_eq!((u.input, u.output), (2700, 100));
        // what the provider did report is kept
        let mut u = Usage { stopped: true, cache_read: 900, output: 150, ..Default::default() };
        u.complete_estimate(&req, &"z".repeat(400));
        assert_eq!((u.input, u.cache_read, u.output), (0, 900, 150));
        // a reply read to the end is left alone
        let mut u = Usage { output: 5, ..Default::default() };
        u.complete_estimate(&req, &"z".repeat(400));
        assert_eq!((u.input, u.output), (0, 5));
    }

    #[test]
    fn scanner_streams_steps_across_chunks() {
        let mut s = ObjectScanner::default();
        let mut got = vec![];
        // Code fence, a brace inside a string, an escaped quote, and a step split across chunks.
        for chunk in ["```json\n{\"say\": \"a {curly} \\\"quote\\\"\", \"board\": [{\"type\":\"write\",\"id\":\"t1\",\"te", "xt\":\"x\"}]}\n{\"say\":", " \"two\"}\n```"] {
            got.extend(s.push(chunk));
        }
        assert_eq!(got.len(), 2);
        assert_eq!(got[0]["say"], "a {curly} \"quote\"");
        assert_eq!(got[0]["board"][0]["text"], "x");
        assert_eq!(got[1]["say"], "two");
        // the object still being written
        let mut s = ObjectScanner::default();
        s.push("{\"say\": \"hi\"}\n{\"say\": \"next\", \"board\": [");
        assert_eq!(s.partial(), Some("{\"say\": \"next\", \"board\": ["));
        s.push("]}");
        assert_eq!(s.partial(), None);
    }

    #[test]
    fn cost_uses_cache_prices() {
        let m: ModelDef = serde_json::from_value(serde_json::json!({
            "provider": "anthropic", "id": "x", "label": "x", "input": 0.10, "output": 0.50, "cache_read": 0.01
        }))
        .unwrap();
        let u = Usage { input: 5000, output: 500, ..Default::default() };
        assert!((cost(&m, &u, false) - 0.00075).abs() < 1e-9);
        let cached = Usage { input: 200, output: 500, cache_read: 4800, ..Default::default() };
        assert!(cost(&m, &cached, false) < cost(&m, &u, false));
        let billed = Usage { billed: Some(0.0042), ..u.clone() };
        assert_eq!(cost(&m, &billed, false), 0.0042);
    }

    #[tokio::test]
    async fn openrouter_adapter_reports_auth_errors() {
        let cfg: ModelsConfig = serde_json::from_str(include_str!("../defaults/models.json")).unwrap();
        let model = cfg.models["or-haiku"].clone();
        let req = Req { system: vec![part("hi", true)], messages: vec![Msg { role: "user", parts: vec![part("hi", false)] }], max_tokens: 10, web: false };
        let err = stream(&cfg, &model, "sk-or-v1-invalid", &req, |_| {}).await.unwrap_err().to_string();
        println!("adapter error: {err}");
        assert!(err.contains("401"), "{err}");
    }

    #[tokio::test]
    async fn anthropic_adapter_reports_auth_errors() {
        let cfg: ModelsConfig = serde_json::from_str(include_str!("../defaults/models.json")).unwrap();
        let model = cfg.models["haiku"].clone();
        let req = Req { system: vec![part("hi", false)], messages: vec![Msg { role: "user", parts: vec![part("hi", true)] }], max_tokens: 10, web: false };
        let err = stream(&cfg, &model, "sk-ant-invalid", &req, |_| {}).await.unwrap_err().to_string();
        println!("adapter error: {err}");
        assert!(err.contains("401"), "{err}");
    }
}
