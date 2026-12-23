//! Natural voice: Kokoro-82M running locally through ~/Maven/voice/maven_tts.py.
//!
//! Steps are synthesized strictly in order by one worker, so step 2 is being
//! generated while step 1 plays. Each finished WAV goes to the Swift helper's
//! audio queue, which emits the same speech_start / speech_end events as the
//! built-in voice, so the board's audio-driven drawing works unchanged.
//! If anything goes wrong, the step is spoken by the built-in macOS voice instead.

use crate::native::Native;
use crate::store;
use anyhow::{anyhow, bail, Result};
use once_cell::sync::OnceCell;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::mpsc;

pub const PREFIX: &str = "kokoro:";
pub const DEFAULT_VOICE: &str = "af_heart";
/// Voxi: one British voice whose mood follows each line's tone (see maven_tts.py).
pub const VOXI: &str = "voxi";
pub const VOICES: &[(&str, &str, &str)] = &[
    ("af_heart", "Heart — warm, clear (recommended)", "en-US"),
    ("af_bella", "Bella — bright", "en-US"),
    ("af_nicole", "Nicole — soft, close", "en-US"),
    ("af_sarah", "Sarah", "en-US"),
    ("am_michael", "Michael", "en-US"),
    ("am_fenrir", "Fenrir — deep", "en-US"),
    ("am_puck", "Puck — lively", "en-US"),
    ("bf_emma", "Emma", "en-GB"),
    ("bf_isabella", "Isabella", "en-GB"),
    ("bm_george", "George", "en-GB"),
    ("bm_fable", "Fable", "en-GB"),
];

pub fn dir() -> PathBuf {
    store::root().join("voice")
}
/// The voice's own Python (a uv venv made by scripts/install-voice.sh or .ps1).
fn python() -> PathBuf {
    if cfg!(windows) {
        dir().join(".venv").join("Scripts").join("python.exe")
    } else {
        dir().join(".venv/bin/python")
    }
}

pub fn available() -> bool {
    let d = dir();
    let mlx = dirs::home_dir().map(|h| h.join(".cache/huggingface/hub/models--mlx-community--Kokoro-82M-bf16").exists()).unwrap_or(false);
    let onnx = d.join("kokoro-v1.0.onnx").exists() && d.join("voices-v1.0.bin").exists();
    python().exists() && d.join("maven_tts.py").exists() && (mlx || onnx)
}

/// Voxi's emotion voices, converted by `maven_tts.py --install-voxi`
/// (scripts/install-voice.sh): to MLX on Apple Silicon, to ONNX elsewhere.
pub fn voxi_available() -> bool {
    let d = dir().join("voxi");
    let mlx = d.join("kokoro-v1_0.safetensors").exists() && d.join("voices/bf_neutral.safetensors").exists();
    let onnx = d.join("voxi.onnx").exists() && d.join("voices.npz").exists();
    mlx || onnx
}

fn default_voice() -> &'static str {
    if voxi_available() {
        VOXI
    } else {
        DEFAULT_VOICE
    }
}

/// Split a step into sentences so the first one can start playing while the
/// rest are generated. Very short pieces are merged with the next one.
pub fn sentences(text: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut cur = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        cur.push(c);
        let boundary = matches!(c, '.' | '!' | '?' | ';') && chars.get(i + 1).map_or(true, |n| n.is_whitespace());
        if boundary && cur.trim().len() >= 40 {
            out.push(cur.trim().to_string());
            cur.clear();
        }
    }
    if !cur.trim().is_empty() {
        match out.last_mut() {
            Some(last) if cur.trim().len() < 25 => {
                last.push(' ');
                last.push_str(cur.trim());
            }
            _ => out.push(cur.trim().to_string()),
        }
    }
    out
}

/// The pieces one step is voiced in, and whether each ends a sentence (only
/// then is a beat of silence added after it).
///
/// Nothing can play before the whole first piece has been made, so an answer's
/// opening line also breaks at its first comma or colon: "In a heap," is on the
/// air while the rest of the sentence is still being made. The opening must
/// last long enough to cover that: the voice is made about five times faster
/// than it plays on a Mac, so the piece after it may be three times as long.
fn pieces(text: &str, opening: bool) -> Vec<(String, bool)> {
    const MIN: usize = 18;
    let mut parts: Vec<(String, bool)> = sentences(text).into_iter().map(|s| (s, true)).collect();
    let Some(first) = parts.first().map(|p| p.0.clone()).filter(|f| opening && f.len() >= 2 * MIN) else { return parts };
    let mut chars = first.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        let end = i + c.len_utf8();
        let (head, rest) = (first[..end].trim(), first[end..].trim());
        let spaced = chars.peek().is_some_and(|(_, n)| n.is_whitespace());
        if spaced && matches!(c, ',' | ':' | ';' | '.' | '!' | '?' | '—') && head.len() >= MIN && !rest.is_empty() && rest.len() <= 3 * head.len() {
            let whole = matches!(c, '.' | '!' | '?');
            parts[0] = (rest.to_string(), true);
            parts.insert(0, (head.to_string(), whole));
            break;
        }
    }
    parts
}

/// Kokoro voice name for a settings value, or None when the built-in voice should speak.
pub fn resolve(voice: &str) -> Option<String> {
    if !available() {
        return None;
    }
    if let Some(v) = voice.strip_prefix(PREFIX) {
        return Some(if v.is_empty() { default_voice().into() } else { v.into() });
    }
    // "Automatic" prefers the natural voice once it is installed (Voxi when it is there).
    voice.is_empty().then(|| default_voice().into())
}

pub fn voice_list() -> Vec<Value> {
    if !available() {
        return vec![];
    }
    let voxi = voxi_available().then_some((VOXI, "Voxi — expressive, follows the lesson's mood", "en-GB"));
    voxi.into_iter()
        .chain(VOICES.iter().copied())
        .map(|(id, name, lang)| json!({"id": format!("{PREFIX}{id}"), "name": name, "lang": lang, "quality": "natural"}))
        .collect()
}

struct Job {
    gen: u64,
    uid: String,
    text: String,
    voice: String,
    speed: f64,
    /// The lesson's tone for this line ("curious", "calm", ...): Voxi speaks in that mood.
    tone: String,
}

static GEN: AtomicU64 = AtomicU64::new(0);
static TX: OnceCell<mpsc::UnboundedSender<Job>> = OnceCell::new();

fn sender(native: &Arc<Native>) -> &'static mpsc::UnboundedSender<Job> {
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::unbounded_channel();
        tauri::async_runtime::spawn(worker(native.clone(), rx));
        tx
    })
}

/// Drop every step that is queued or being synthesized (Esc, new lesson, Stop).
pub fn cancel() {
    GEN.fetch_add(1, Ordering::SeqCst);
}

pub fn speak(native: &Arc<Native>, uid: String, text: String, voice: String, speed: f64, tone: String) {
    let _ = sender(native).send(Job { gen: GEN.load(Ordering::SeqCst), uid, text, voice, speed, tone });
}

/// Load the model in the background so the first lesson doesn't wait for it.
pub fn warm(native: &Arc<Native>) {
    let _ = sender(native).send(Job { gen: GEN.load(Ordering::SeqCst), uid: String::new(), text: String::new(), voice: String::new(), speed: 1.0, tone: String::new() });
}

struct Proc {
    stdin: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    _child: Child,
}

impl Proc {
    async fn start() -> Result<Self> {
        let mut cmd = Command::new(python());
        #[cfg(windows)]
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flashing up
        let mut child = cmd
            .arg(dir().join("maven_tts.py"))
            .current_dir(dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| anyhow!("cannot start natural voice: {e}"))?;
        let stdin = child.stdin.take().unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let ready = tokio::time::timeout(Duration::from_secs(90), async {
            while let Some(l) = lines.next_line().await? {
                if serde_json::from_str::<Value>(&l).map(|v| v["ready"] == true).unwrap_or(false) {
                    return Ok::<_, anyhow::Error>(());
                }
            }
            bail!("natural voice exited while loading")
        })
        .await;
        match ready {
            Ok(Ok(())) => Ok(Self { stdin, lines, _child: child }),
            Ok(Err(e)) => Err(e),
            Err(_) => bail!("natural voice took too long to load"),
        }
    }

    async fn synth(&mut self, id: u64, job: &Job, first: bool, end: bool, out: &PathBuf) -> Result<()> {
        let req = json!({"id": id, "text": job.text, "voice": job.voice, "speed": job.speed, "tone": job.tone, "first": first, "end": end, "out": out});
        self.stdin.write_all(format!("{req}\n").as_bytes()).await?;
        self.stdin.flush().await?;
        let reply = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(l) = self.lines.next_line().await? {
                let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
                if v["id"].as_u64() == Some(id) {
                    return Ok(v);
                }
            }
            bail!("natural voice stopped")
        })
        .await
        .map_err(|_| anyhow!("natural voice timed out"))??;
        if reply["ok"] == true {
            Ok(())
        } else {
            bail!("{}", reply["error"].as_str().unwrap_or("synthesis failed"))
        }
    }
}

async fn fallback(native: &Native, job: &Job) {
    let _ = native.call("speak", json!({"uid": job.uid, "text": job.text, "rate": job.speed}), 3000).await;
}

async fn worker(native: Arc<Native>, mut rx: mpsc::UnboundedReceiver<Job>) {
    let tmp = std::env::temp_dir().join("maven-voice");
    let _ = std::fs::create_dir_all(&tmp);
    let mut proc: Option<Proc> = None;
    let mut n: u64 = 0;
    while let Some(job) = rx.recv().await {
        if job.gen != GEN.load(Ordering::SeqCst) {
            continue; // cancelled while queued
        }
        if proc.is_none() {
            match Proc::start().await {
                Ok(p) => proc = Some(p),
                Err(e) => {
                    eprintln!("[maven] {e}; using the built-in voice");
                    if !job.text.is_empty() {
                        fallback(&native, &job).await;
                    }
                    continue;
                }
            }
        }
        if job.text.trim().is_empty() {
            continue; // warm-up only
        }
        // The first line of an answer ("<lesson>:0") is the one they are waiting for.
        let parts = pieces(&job.text, job.uid.ends_with(":0"));
        let last = parts.len().saturating_sub(1);
        for (i, (text, end)) in parts.iter().enumerate() {
            if job.gen != GEN.load(Ordering::SeqCst) {
                break;
            }
            n += 1;
            let out = tmp.join(format!("part-{}.wav", n % 64));
            let piece = Job { gen: job.gen, uid: job.uid.clone(), text: text.clone(), voice: job.voice.clone(), speed: job.speed, tone: job.tone.clone() };
            match proc.as_mut().unwrap().synth(n, &piece, i == 0, *end, &out).await {
                Ok(()) => {
                    if job.gen == GEN.load(Ordering::SeqCst) {
                        let msg = json!({"uid": job.uid, "path": out, "first": i == 0, "last": i == last});
                        let _ = native.call("playAudio", msg, 3000).await;
                    }
                }
                Err(e) => {
                    eprintln!("[maven] natural voice: {e}");
                    proc = None; // restart on the next step
                    if job.gen == GEN.load(Ordering::SeqCst) {
                        if i == 0 {
                            fallback(&native, &job).await;
                        } else {
                            // Finish the step with the built-in voice; close it out on the board.
                            let rest = Job { text: parts[i..].iter().map(|p| p.0.as_str()).collect::<Vec<_>>().join(" "), uid: "fallback".into(), ..piece };
                            fallback(&native, &rest).await;
                            let _ = native.call("playAudio", json!({"uid": job.uid, "path": "", "first": false, "last": true}), 3000).await;
                        }
                    }
                    break;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{pieces, sentences};

    #[test]
    fn splits_into_playable_sentences() {
        let s = sentences("A race condition is two requests at once. Both pass the check! Then what? The fix: make check and update one step.");
        assert_eq!(s.len(), 2, "{s:?}");
        assert!(s[0].starts_with("A race condition"));
        assert_eq!(sentences("Short one.").len(), 1);
        assert_eq!(sentences("").len(), 0);
        assert_eq!(sentences("e.g. this version 1.5 stays whole because it is one sentence without a real break").len(), 1);
    }

    #[test]
    fn the_opening_line_starts_on_its_first_phrase() {
        let p = |t: &str| pieces(t, true).into_iter().map(|(s, end)| format!("{s}{}", if end { "|" } else { "~" })).collect::<Vec<_>>();
        assert_eq!(p("Here, a heap is a tree in an array, so the smallest item is always on top."), ["Here, a heap is a tree in an array,~", "so the smallest item is always on top.|"]);
        // a short sentence at the start is a whole one, with its beat after it
        assert_eq!(p("It doesn't, actually. Only the length of the string matters."), ["It doesn't, actually.|", "Only the length of the string matters.|"]);
        // too short an opening would run out before the rest is ready
        let long = "In a sorted list, binary search looks at the middle item and throws away whichever half cannot hold the value you want";
        assert_eq!(p(long), [format!("{long}|")]);
        // a number's comma is not a pause, and nothing is lost
        assert_eq!(p("There are about 1,000,000 of them in there").len(), 1);
        // only the opening line is broken up; the later sentences stay whole
        let t = "Think of it as a queue, one with a boss. The most urgent job, not the oldest one, is always served first.";
        assert_eq!(p(t).len(), 3);
        assert_eq!(pieces(t, false).len(), 2);
        assert_eq!(pieces(t, true).iter().map(|x| x.0.as_str()).collect::<Vec<_>>().join(" "), t);
        assert!(pieces("", true).is_empty());
    }
}
