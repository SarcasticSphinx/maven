//! The in-process stand-in for the Swift helper, used where there is no
//! `maven-native` sidecar (Windows today). It answers the same commands with
//! the same reply shapes and emits the same events, so lessons, the natural
//! voice and the board's audio-driven drawing run unchanged.
//!
//! Working here: natural-voice playback (`playAudio`, with speech_start /
//! speech_end / speech_cancel), the built-in voice (`speak`, through Windows'
//! own speech engine), stop / pause / resume, the app in front, and the
//! selected text (copied with Ctrl+C, the clipboard put back afterwards).
//! Not yet: listening, OCR, screen text, PDF context, circling (snap).
//! Those reply with an error or an empty result, which Maven already treats as
//! "nothing there".

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use super::{Desktop, Os};

pub type Emit = Arc<dyn Fn(Value) + Send + Sync>;

pub struct Local {
    audio: Arc<AudioQueue>,
    voice: Arc<BuiltInVoice>,
}

impl Local {
    pub fn new(emit: Emit) -> Self {
        Self { audio: AudioQueue::new(emit.clone(), Player::system()), voice: Arc::new(BuiltInVoice::new(emit)) }
    }

    pub async fn call(&self, cmd: &str, args: Value) -> Result<Value, String> {
        let s = |k: &str| args[k].as_str().unwrap_or("").to_string();
        let b = |k: &str, d: bool| args[k].as_bool().unwrap_or(d);
        Ok(match cmd {
            "ping" => json!("pong"),
            "permissions" => json!({"accessibility": true, "screenRecording": true}),
            "frontmost" => sys::frontmost(),
            "capture" => {
                let clip = b("clipboard", true);
                tokio::task::spawn_blocking(move || sys::capture(clip)).await.map_err(|e| e.to_string())?
            }
            "voices" => json!([]),
            "speak" => {
                self.audio.stop();
                self.voice.speak(s("uid"), s("text"), args["rate"].as_f64().unwrap_or(1.0));
                json!(true)
            }
            "playAudio" => {
                self.audio.enqueue(s("uid"), s("path"), b("first", true), b("last", true));
                json!(true)
            }
            "stopSpeech" => {
                self.voice.stop();
                self.audio.stop();
                json!(true)
            }
            "pauseSpeech" => {
                self.audio.pause();
                json!(true)
            }
            "resumeSpeech" => {
                self.audio.resume();
                json!(true)
            }
            "fixText" => json!(s("text")),
            "screenText" => json!(""),
            "outputRoute" => json!({"headphones": false, "name": ""}),
            "lassoTrack" => json!(false),
            "locate" => json!([]),
            // The screen isn't read here yet, so nothing can be marked or followed.
            "locate2" => {
                let n = args["anchors"].as_array().map_or(0, |a| a.len());
                json!({"results": vec![Value::Null; n], "obstacles": [], "figures": [], "area": null, "delta": {"x": 0, "y": 0}})
            }
            "screenImage" => Value::Null,
            "activate" | "clearOcr" | "setVoiceWords" | "watchScroll" | "track" | "listenUpdate" | "stopListen" => json!(true),
            "listen" => return Err(format!("Listening isn't available on {} yet", Os::NAME)),
            _ => return Err(format!("{cmd} isn't available on {} yet", Os::NAME)),
        })
    }
}

// ---------------------------------------------------------------- WAV playback

/// Plays one file to the end (true) or until `stop` is called (false).
#[derive(Clone, Copy)]
pub struct Player {
    pub play: fn(&Path) -> bool,
    pub stop: fn(),
}

impl Player {
    fn system() -> Self {
        Self { play: sys::play_blocking, stop: sys::stop_playing }
    }
}

/// Fire-and-forget cue (the listening blip). Shares the output with speech,
/// which is always stopped before a cue plays.
pub fn play_async(path: &Path) {
    sys::play_async(path)
}

struct Item {
    uid: String,
    path: Option<PathBuf>,
    first: bool,
    last: bool,
}

#[derive(Default)]
struct QueueState {
    items: VecDeque<Item>,
    current: Option<Item>,
    paused: bool,
    /// Set when the current file was cut off on purpose (stop or pause).
    interrupted: bool,
}

/// Same rules as the Swift AudioQueue: a step arrives as one or more sentence
/// files; only its first announces speech_start and only its last speech_end.
pub struct AudioQueue {
    state: parking_lot::Mutex<QueueState>,
    wake: parking_lot::Condvar,
    emit: Emit,
    player: Player,
}

impl AudioQueue {
    pub fn new(emit: Emit, player: Player) -> Arc<Self> {
        let q = Arc::new(Self { state: Default::default(), wake: Default::default(), emit, player });
        let q2 = q.clone();
        std::thread::Builder::new().name("maven-audio".into()).spawn(move || q2.run()).expect("audio thread");
        q
    }

    pub fn enqueue(&self, uid: String, path: String, first: bool, last: bool) {
        let path = (!path.is_empty()).then(|| PathBuf::from(path));
        self.state.lock().items.push_back(Item { uid, path, first, last });
        self.wake.notify_all();
    }

    pub fn stop(&self) {
        let mut st = self.state.lock();
        st.items.clear();
        st.paused = false;
        if let Some(cur) = st.current.take() {
            st.interrupted = true;
            drop(st);
            (self.player.stop)();
            (self.emit)(json!({"event": "speech_cancel", "uid": cur.uid}));
        }
        self.wake.notify_all();
    }

    /// Pausing cuts the sentence that is playing; resume starts it again.
    pub fn pause(&self) {
        let mut st = self.state.lock();
        st.paused = true;
        if let Some(mut cur) = st.current.take() {
            st.interrupted = true;
            cur.first = false; // its speech_start was already sent
            st.items.push_front(cur);
            drop(st);
            (self.player.stop)();
        }
    }

    pub fn resume(&self) {
        self.state.lock().paused = false;
        self.wake.notify_all();
    }

    fn run(&self) {
        loop {
            let item = {
                let mut st = self.state.lock();
                loop {
                    if !st.paused {
                        if let Some(it) = st.items.pop_front() {
                            break it;
                        }
                    }
                    self.wake.wait(&mut st);
                }
            };
            let Some(path) = item.path.clone() else {
                // An empty part only closes out a step (see tts.rs fallback).
                if item.first {
                    (self.emit)(json!({"event": "speech_start", "uid": item.uid}));
                }
                if item.last {
                    (self.emit)(json!({"event": "speech_end", "uid": item.uid}));
                }
                continue;
            };
            if item.first {
                (self.emit)(json!({"event": "speech_start", "uid": item.uid}));
            }
            let (uid, last) = (item.uid.clone(), item.last);
            {
                let mut st = self.state.lock();
                st.interrupted = false;
                st.current = Some(item);
            }
            (self.player.play)(&path);
            let finished = {
                let mut st = self.state.lock();
                let done = !st.interrupted;
                if done {
                    st.current = None;
                }
                done
            };
            if finished {
                if last {
                    (self.emit)(json!({"event": "speech_end", "uid": uid}));
                }
                // A short breath between steps, a shorter one between sentences.
                std::thread::sleep(Duration::from_millis(if last { 120 } else { 40 }));
            }
        }
    }
}

// ---------------------------------------------------------------- built-in voice

/// The system voice, for when the natural voice isn't installed or fails.
struct BuiltInVoice {
    emit: Emit,
    child: Arc<parking_lot::Mutex<Option<(String, std::process::Child)>>>,
}

impl BuiltInVoice {
    fn new(emit: Emit) -> Self {
        Self { emit, child: Default::default() }
    }

    fn speak(&self, uid: String, text: String, rate: f64) {
        self.stop();
        let Some(child) = sys::speak_process(&text, rate) else {
            // No system voice: still move the lesson along.
            (self.emit)(json!({"event": "speech_start", "uid": uid}));
            (self.emit)(json!({"event": "speech_end", "uid": uid}));
            return;
        };
        (self.emit)(json!({"event": "speech_start", "uid": uid}));
        *self.child.lock() = Some((uid.clone(), child));
        let (slot, emit) = (self.child.clone(), self.emit.clone());
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_millis(50));
            let mut g = slot.lock();
            match g.as_mut() {
                Some((u, c)) if *u == uid => {
                    if let Ok(Some(_)) = c.try_wait() {
                        *g = None;
                        drop(g);
                        emit(json!({"event": "speech_end", "uid": uid}));
                        return;
                    }
                }
                _ => return, // stopped or replaced
            }
        });
    }

    fn stop(&self) {
        if let Some((uid, mut c)) = self.child.lock().take() {
            let _ = c.kill();
            (self.emit)(json!({"event": "speech_cancel", "uid": uid}));
        }
    }
}

// ---------------------------------------------------------------- OS calls

#[cfg(windows)]
mod sys {
    use serde_json::{json, Value};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::path::Path;
    use std::process::{Child, Command, Stdio};
    use std::time::Duration;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_FILENAME, SND_NODEFAULT, SND_SYNC};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId};

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    fn wide(p: &Path) -> Vec<u16> {
        p.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    pub fn play_blocking(path: &Path) -> bool {
        let w = wide(path);
        unsafe { PlaySoundW(w.as_ptr(), std::ptr::null_mut(), SND_FILENAME | SND_SYNC | SND_NODEFAULT) != 0 }
    }

    pub fn stop_playing() {
        unsafe {
            PlaySoundW(std::ptr::null(), std::ptr::null_mut(), 0);
        }
    }

    pub fn play_async(path: &Path) {
        let w = wide(path);
        unsafe {
            PlaySoundW(w.as_ptr(), std::ptr::null_mut(), SND_FILENAME | SND_ASYNC | SND_NODEFAULT);
        }
    }

    /// Windows' own voice (System.Speech), text on stdin so nothing needs quoting.
    pub fn speak_process(text: &str, rate: f64) -> Option<Child> {
        // System.Speech rate runs -10..10; Maven's 1.0 is normal speed.
        let r = (((rate - 1.0) * 10.0).round() as i32).clamp(-10, 10);
        let script = format!(
            "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Rate = {r}; $s.Speak([Console]::In.ReadToEnd())"
        );
        let mut child = Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .ok()?;
        use std::io::Write;
        let mut stdin = child.stdin.take()?;
        let _ = stdin.write_all(text.as_bytes());
        drop(stdin);
        Some(child)
    }

    fn window_text(hwnd: *mut core::ffi::c_void) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(hwnd as _, buf.as_mut_ptr(), buf.len() as i32) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    fn exe_name(pid: u32) -> String {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(h, 0, buf.as_mut_ptr(), &mut len);
            CloseHandle(h);
            if ok == 0 {
                return String::new();
            }
            let full = String::from_utf16_lossy(&buf[..len as usize]);
            Path::new(&full).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
        }
    }

    /// Same shape as the Swift helper's appInfo: name, bundleId (the exe name), pid.
    pub fn frontmost() -> Value {
        unsafe {
            let hwnd = GetForegroundWindow();
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            let exe = exe_name(pid);
            json!({"name": exe, "bundleId": exe.to_lowercase(), "pid": pid, "windowTitle": window_text(hwnd as _)})
        }
    }

    fn key(vk: VIRTUAL_KEY, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: if up { KEYEVENTF_KEYUP } else { 0 }, time: 0, dwExtraInfo: 0 } },
        }
    }

    /// The selected text in the app in front, copied with Ctrl+C. The keys of
    /// the hotkey (Alt, Shift, Win) are let go first so the app sees a plain
    /// Ctrl+C, and the clipboard is put back as it was.
    pub fn capture(allow_clipboard: bool) -> Value {
        let front = frontmost();
        let mut out = json!({"app": front, "windowTitle": front["windowTitle"], "selection": "", "method": "none"});
        if !allow_clipboard {
            return out;
        }
        let Ok(mut clip) = arboard::Clipboard::new() else { return out };
        let before = clip.get_text().ok();
        let _ = clip.clear();
        let inputs = [
            key(VK_MENU, true),
            key(VK_SHIFT, true),
            key(VK_LWIN, true),
            key(VK_RWIN, true),
            key(VK_CONTROL, false),
            key(b'C' as VIRTUAL_KEY, false),
            key(b'C' as VIRTUAL_KEY, true),
            key(VK_CONTROL, true),
        ];
        unsafe {
            SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32);
        }
        let mut text = String::new();
        for _ in 0..12 {
            std::thread::sleep(Duration::from_millis(25));
            if let Ok(t) = clip.get_text() {
                if !t.is_empty() {
                    text = t;
                    break;
                }
            }
        }
        match before {
            Some(b) => {
                let _ = clip.set_text(b);
            }
            None => {
                let _ = clip.clear();
            }
        }
        if !text.trim().is_empty() {
            out["selection"] = json!(text);
            out["method"] = json!("clipboard");
        }
        out
    }
}

#[cfg(not(windows))]
mod sys {
    //! Linux: enough to build and test. Plays with `aplay`, speaks with `espeak-ng`.
    use serde_json::{json, Value};
    use std::path::Path;
    use std::process::{Child, Command, Stdio};

    static PLAYING: parking_lot::Mutex<Option<Child>> = parking_lot::Mutex::new(None);

    pub fn play_blocking(path: &Path) -> bool {
        let Ok(child) = Command::new("aplay").arg("-q").arg(path).stdin(Stdio::null()).spawn() else { return false };
        *PLAYING.lock() = Some(child);
        loop {
            std::thread::sleep(std::time::Duration::from_millis(20));
            let mut g = PLAYING.lock();
            match g.as_mut().map(|c| c.try_wait()) {
                Some(Ok(Some(st))) => {
                    *g = None;
                    return st.success();
                }
                Some(Ok(None)) => continue,
                _ => return false, // stopped
            }
        }
    }

    pub fn stop_playing() {
        if let Some(mut c) = PLAYING.lock().take() {
            let _ = c.kill();
        }
    }

    pub fn play_async(path: &Path) {
        let _ = Command::new("aplay").arg("-q").arg(path).spawn();
    }

    pub fn speak_process(text: &str, rate: f64) -> Option<Child> {
        Command::new("espeak-ng").arg("-s").arg(format!("{}", (175.0 * rate) as i32)).arg(text).stdout(Stdio::null()).stderr(Stdio::null()).spawn().ok()
    }

    pub fn frontmost() -> Value {
        json!({"name": "", "bundleId": "", "pid": 0})
    }

    pub fn capture(_allow_clipboard: bool) -> Value {
        json!({"app": frontmost(), "selection": "", "method": "none"})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    static PLAYS: AtomicUsize = AtomicUsize::new(0);
    static STOPPED: AtomicBool = AtomicBool::new(false);

    fn fake_play(_: &Path) -> bool {
        PLAYS.fetch_add(1, Ordering::SeqCst);
        STOPPED.store(false, Ordering::SeqCst);
        for _ in 0..20 {
            std::thread::sleep(Duration::from_millis(5));
            if STOPPED.load(Ordering::SeqCst) {
                return false;
            }
        }
        true
    }
    fn fake_stop() {
        STOPPED.store(true, Ordering::SeqCst);
    }

    fn collect() -> (Emit, Arc<parking_lot::Mutex<Vec<String>>>) {
        let log: Arc<parking_lot::Mutex<Vec<String>>> = Default::default();
        let l2 = log.clone();
        (Arc::new(move |v: Value| l2.lock().push(format!("{}:{}", v["event"].as_str().unwrap(), v["uid"].as_str().unwrap()))), log)
    }

    fn wait_for(log: &parking_lot::Mutex<Vec<String>>, n: usize) {
        for _ in 0..200 {
            if log.lock().len() >= n {
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn a_step_in_parts_starts_once_and_ends_once() {
        let (emit, log) = collect();
        let q = AudioQueue::new(emit, Player { play: fake_play, stop: fake_stop });
        q.enqueue("a".into(), "/x/1.wav".into(), true, false);
        q.enqueue("a".into(), "/x/2.wav".into(), false, true);
        q.enqueue("b".into(), "".into(), true, true);
        wait_for(&log, 4);
        assert_eq!(*log.lock(), ["speech_start:a", "speech_end:a", "speech_start:b", "speech_end:b"]);
        // Stopping mid-step cancels it and drops what was queued.
        q.enqueue("c".into(), "/x/3.wav".into(), true, false);
        q.enqueue("c".into(), "/x/4.wav".into(), false, true);
        wait_for(&log, 5);
        std::thread::sleep(Duration::from_millis(20));
        q.stop();
        std::thread::sleep(Duration::from_millis(200));
        assert_eq!(log.lock()[4..], ["speech_start:c", "speech_cancel:c"]);
    }
}
