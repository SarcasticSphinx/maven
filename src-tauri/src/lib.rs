//! MAVEN — Multimodal Assistant for Voice-Explained Notions.
//! A menu-bar tutor: select text anywhere, press ⌥Space, and it explains out
//! loud while sketching on a small board and pointing at your screen.

mod ext;
mod harness;
mod island;
mod sheets;
mod voicewords;
mod lesson;
mod llm;
mod selftest;
mod evals;
mod native;
mod platform;
mod notes;
mod pictures;
mod screenread;
mod store;
mod tts;
mod turns;

use lesson::{LessonArgs, ReadingCtx};
use native::Native;
use platform::{make_floating, order_front, Desktop as _};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

pub struct AppState {
    native: once_cell::sync::OnceCell<Arc<Native>>,
    pub ext: Arc<ext::Ext>,
    pub session: parking_lot::Mutex<Option<Arc<ReadingCtx>>>,
    pub buffer: parking_lot::Mutex<HashMap<String, lesson::BufEntry>>,
    pub settings: parking_lot::RwLock<store::Settings>,
    keys: parking_lot::Mutex<HashMap<String, Option<String>>>,
    lesson_task: parking_lot::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// A question asked in the middle of a lesson, answered while that lesson waits.
    aside_task: parking_lot::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    capturing: AtomicBool,
    /// How the reading of the window they are looking at stands.
    pub screen: screenread::ScreenRead,
    annot_gen: AtomicU64,
    pub lessons_today: AtomicU32,
    pub session_terms: parking_lot::Mutex<Vec<String>>,
    hotkey: parking_lot::Mutex<Option<Shortcut>>,
    /// Lasso in progress: (frontmost app when it started, overlay window label).
    lasso: parking_lot::Mutex<Option<(Value, String)>>,
}

impl AppState {
    pub fn native(&self) -> Arc<Native> {
        self.native.get().expect("helper started").clone()
    }
    pub fn key(&self, provider: &str) -> Option<String> {
        let mut keys = self.keys.lock();
        keys.entry(provider.to_string()).or_insert_with(|| store::get_key(provider)).clone()
    }
}

/// Control + Option on a Mac (reported by the Swift helper), Ctrl + Alt + C
/// elsewhere (a global shortcut): circle (lasso) or explain the selected text,
/// per the switch. Held, it is also push to talk. Where circling doesn't work
/// yet, it always explains the selected text.
fn on_chord(app: &AppHandle, held_ms: u64) {
    key_down(held_ms);
    let h3 = app.clone();
    let (enabled, text_mode) = {
        let st = h3.state::<AppState>();
        let set = st.settings.read();
        (set.lasso, set.capture_mode == "text" || !platform::Os::HAS_LASSO)
    };
    if !enabled {
    } else if text_mode {
        tauri::async_runtime::spawn(on_hotkey(h3));
    } else {
        tauri::async_runtime::spawn(async move { start_lasso(h3).await });
    }
}

/// The chord as a global shortcut where no helper watches the modifier keys.
#[cfg(not(target_os = "macos"))]
fn chord_shortcut() -> Shortcut {
    "Control+Alt+KeyC".parse().unwrap()
}

fn esc_shortcut() -> Shortcut {
    "Escape".parse().unwrap()
}

// ---------------------------------------------------------------- windows (floating, see platform/)

/// Puts the board beside the pointer at its default size. Returns where the
/// pointer is relative to the board (points), so the board can grow out of it.
fn place_board(app: &AppHandle, board: &WebviewWindow) -> Option<(f64, f64)> {
    let Ok(cur) = app.cursor_position() else { return None };
    let mon = app
        .monitor_from_point(cur.x, cur.y)
        .ok()
        .flatten()
        .or_else(|| board.primary_monitor().ok().flatten());
    let Some(mon) = mon else { return None };
    let s = mon.scale_factor();
    let (mx, my) = (mon.position().x as f64, mon.position().y as f64);
    let (mw, mh) = (mon.size().width as f64, mon.size().height as f64);
    // Every lesson starts on the default-size board; it grows as the drawing needs.
    let _ = board.set_size(tauri::LogicalSize::new(BOARD_W, BOARD_H));
    let (w, h) = (BOARD_W * s, BOARD_H * s);
    let mut x = cur.x + 18.0 * s;
    let mut y = cur.y + 22.0 * s;
    if x + w > mx + mw - 8.0 * s {
        x = cur.x - w - 18.0 * s;
    }
    if y + h > my + mh - 8.0 * s {
        y = cur.y - h - 14.0 * s;
    }
    x = x.clamp(mx + 8.0 * s, (mx + mw - w - 8.0 * s).max(mx));
    y = y.clamp(my + 30.0 * s, (my + mh - h - 8.0 * s).max(my));
    let _ = board.set_position(PhysicalPosition::new(x, y));
    Some(((cur.x - x) / s, (cur.y - y) / s))
}

/// Put the board in place but keep it invisible and click-through. Maven only
/// shows it (`reveal_board`) when a lesson actually starts drawing; answers that
/// are just spoken, or marked on the real screen, never open it.
fn show_board_stealth(app: &AppHandle, board: &WebviewWindow) -> Option<(f64, f64)> {
    let from = place_board(app, board);
    let _ = board.set_shadow(false);
    let _ = board.set_ignore_cursor_events(true);
    order_front(board);
    from
}

/// The first drawing arrived: the board grows out of the pointer (web side)
/// and starts taking the mouse; the window shadow follows once it has landed.
#[tauri::command]
fn reveal_board(app: AppHandle) {
    sheets::BOARD_SHOWN.store(true, Ordering::SeqCst);
    if let Some(b) = app.get_webview_window("board") {
        let _ = b.set_ignore_cursor_events(false);
        order_front(&b);
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(520)).await;
            let _ = b.set_shadow(true);
        });
    }
}

const BOARD_W: f64 = 480.0;
const BOARD_H: f64 = 470.0;

fn create_windows(app: &AppHandle) -> tauri::Result<()> {
    // Pre-created and hidden: showing it on hotkey costs one orderFront, not a webview boot.
    let board = WebviewWindowBuilder::new(app, "board", WebviewUrl::App("index.html".into()))
        .title("Maven")
        .inner_size(BOARD_W, BOARD_H)
        .min_inner_size(360.0, 300.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(true)
        .focused(false)
        .visible(false)
        .build()?;
    make_floating(&board, 25);

    for (i, m) in app.available_monitors()?.iter().enumerate() {
        let s = m.scale_factor();
        let w = WebviewWindowBuilder::new(app, format!("overlay-{i}"), WebviewUrl::App("overlay.html".into()))
            .title("Maven overlay")
            .position(m.position().x as f64 / s, m.position().y as f64 / s)
            .inner_size(m.size().width as f64 / s, m.size().height as f64 / s)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .shadow(false)
            .focused(false)
            .visible(false)
            .build()?;
        let _ = w.set_ignore_cursor_events(true); // click-through
        make_floating(&w, 24);
    }
    sheets::create(app, make_floating)?;
    Ok(())
}

// ---------------------------------------------------------------- extra boards

#[tauri::command]
fn open_sheet(app: AppHandle, index: usize) {
    if index < sheets::COUNT {
        sheets::open(&app, index);
    }
}

/// A sheet asks for more room for its drawing (same as the main board).
#[tauri::command]
fn grow_sheet(window: tauri::WebviewWindow, width: f64, height: f64) {
    island::grow_window(&window, width, height);
}

#[tauri::command]
fn close_sheet(app: AppHandle, window: tauri::WebviewWindow) {
    sheets::close_one(&app, window.label());
}

#[tauri::command]
fn hide_main_board(app: AppHandle) {
    sheets::hide_main(&app);
}

/// A lesson is on screen or being spoken (the board says so): the hotkey cuts in instead of starting over.
static LESSON_LIVE: AtomicBool = AtomicBool::new(false);

#[tauri::command]
fn lesson_live(on: bool) {
    LESSON_LIVE.store(on, Ordering::SeqCst);
}

/// Close one extra board by its window label (Maven closing a board you asked it to close).
#[tauri::command]
fn close_sheet_label(app: AppHandle, label: String) {
    if label.starts_with("sheet-") {
        sheets::close_one(&app, &label);
    }
}

#[tauri::command]
fn close_sheets(app: AppHandle) {
    sheets::close_all(&app);
}

#[tauri::command]
fn set_wires(app: AppHandle, wires: Vec<sheets::Wire>) {
    sheets::set_wires(&app, wires);
}

fn open_settings(app: &AppHandle, tab: Option<&str>) {
    let url = format!("settings.html{}", tab.map(|t| format!("#{t}")).unwrap_or_default());
    if let Some(w) = app.get_webview_window("settings") {
        let _ = w.emit("settings:tab", tab.unwrap_or(""));
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    if let Ok(w) = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Maven Settings")
        .inner_size(820.0, 680.0)
        .min_inner_size(640.0, 520.0)
        .build()
    {
        let _ = w.set_focus();
    }
}

// ---------------------------------------------------------------- hotkey

fn register_hotkey(app: &AppHandle, spec: &str) -> Result<(), String> {
    let new: Shortcut = spec.parse().map_err(|e| format!("Invalid hotkey '{spec}': {e:?}"))?;
    let gs = app.global_shortcut();
    let state = app.state::<AppState>();
    let mut cur = state.hotkey.lock();
    if let Some(old) = cur.take() {
        let _ = gs.unregister(old);
    }
    gs.register(new).map_err(|e| format!("Could not register '{spec}' (another app may own it): {e}"))?;
    *cur = Some(new);
    Ok(())
}

async fn on_hotkey(app: AppHandle) {
    stop_listening(&app);
    let state = app.state::<AppState>();
    if state.capturing.swap(true, Ordering::SeqCst) {
        return;
    }
    let _guard = scopeguard(|| app.state::<AppState>().capturing.store(false, Ordering::SeqCst));
    let native = state.native();
    let Some(board) = app.get_webview_window("board") else { return };

    let front = native.call("frontmost", json!({}), 500).await.unwrap_or_default();
    let front_pid = front["pid"].as_u64().unwrap_or(0);

    // Hotkey pressed while MAVEN itself is frontmost → drill down into a word
    // selected on the board or in the transcript.
    if front_pid == std::process::id() as u64 && board.is_visible().unwrap_or(false) {
        // Nothing selected there: the board asks a follow-up by voice (held: until let go).
        let _ = board.emit("board:drill", json!({"held": KEY_HELD.load(Ordering::SeqCst)}));
        return;
    }

    // A lesson is on (its boards are up, or Maven is talking): pressing the
    // hotkey again cuts in with a question. The lesson pauses where it is, the
    // question is answered on a board of its own, then the lesson carries on.
    // Whatever is newly selected in the app in front goes with the question, so
    // Maven can tell a question about the lesson from a new topic.
    if (board.is_visible().unwrap_or(false) && LESSON_LIVE.load(Ordering::SeqCst)) || sheets::any_open() {
        let held = KEY_HELD.load(Ordering::SeqCst);
        let lesson_sel = state.session.lock().as_ref().map(|s| s.selection.trim().to_string()).unwrap_or_default();
        let cap = native.call("capture", json!({"clipboard": false, "pid": front_pid}), 600).await.unwrap_or_default();
        let fresh = cap["selection"].as_str().unwrap_or("").trim().to_string();
        let selected = if fresh.is_empty() || fresh == lesson_sel { None } else { Some(fresh.chars().take(1500).collect::<String>()) };
        let _ = board.emit("board:interrupt", json!({"held": held, "selected": selected, "app": front["name"]}));
        return;
    }

    // App denylist: do nothing at all in password managers / banking apps.
    let name = front["name"].as_str().unwrap_or("").to_lowercase();
    let bundle = front["bundleId"].as_str().unwrap_or("").to_lowercase();
    let deny = state.settings.read().denylist.clone();
    if deny.iter().any(|d| {
        let d = d.trim().to_lowercase();
        !d.is_empty() && (name == d || bundle == d || name.contains(&d))
    }) {
        return;
    }

    cancel_running(&state);
    tts::cancel();
    let _ = native.call("stopSpeech", json!({}), 300).await;
    clear_annotations_inner(&app).await;

    let t0 = Instant::now();
    let from = show_board_stealth(&app, &board);
    let _ = app.global_shortcut().register(esc_shortcut());
    let _ = board.emit("board:open", json!({"phase": "capturing", "app": front["name"], "from": from}));

    let cap = match native.call("capture", json!({"clipboard": true}), 2000).await {
        Ok(c) => c,
        Err(e) => {
            let _ = board.emit("board:open", json!({"phase": "error", "error": e.to_string()}));
            return;
        }
    };
    let selection = cap["selection"].as_str().unwrap_or("").trim().to_string();
    if selection.is_empty() {
        // Nothing selected: Maven becomes an assistant and listens for a question.
        if state.settings.read().listen {
            let _ = board.emit("board:open", json!({"phase": "assist", "app": front["name"], "from": from}));
            drop(_guard);
            start_assist(app.clone(), front.clone());
            return;
        }
        let perms = native.call("permissions", json!({"prompt": false}), 500).await.unwrap_or_default();
        let _ = board.emit(
            "board:open",
            json!({"phase": "empty", "app": front["name"], "accessibility": perms["accessibility"]}),
        );
        let _ = app.emit_to("board", "board:reveal", ());
        return;
    }
    let _ = board.emit(
        "board:open",
        json!({"phase": "context", "selection": selection, "app": front["name"], "method": cap["method"],
               "capture_ms": t0.elapsed().as_millis()}),
    );

    state.screen.reset();
    let _ = native.call("clearOcr", json!({}), 300).await;
    // Read the screen (for the marks, and for the text around the selection
    // when nothing else has it) beside the rest, while they are still talking.
    // Browser pages too: marks are drawn with the pen on the screen layer, and
    // the extension only takes the ones OCR can't place.
    read_screen(&app, cap["app"]["pid"].as_i64().unwrap_or(0));
    let ctx = lesson::build_context(&state, &cap).await;
    voicewords::push(&state, &format!("{} {} {} {}", ctx.title, ctx.before, ctx.selection, ctx.after));
    *state.session.lock() = Some(Arc::new(ctx));

    tauri::async_runtime::spawn(listen_then_start(app.clone(), LessonArgs { mode: "quick".into(), ..Default::default() }));
}

// ---------------------------------------------------------------- lasso (Ctrl+Option)

/// Diagnostics for the lasso: ~/Maven/logs/lasso.log (rewritten each lasso).
fn lasso_trace(line: &str, fresh: bool) {
    let dir = store::root().join("logs");
    let _ = std::fs::create_dir_all(&dir);
    let p = dir.join("lasso.log");
    let stamp = chrono::Local::now().format("%H:%M:%S%.3f");
    let body = format!("{stamp} {line}\n");
    if fresh {
        let _ = std::fs::write(p, body);
    } else if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
        use std::io::Write;
        let _ = f.write_all(body.as_bytes());
    }
}

#[tauri::command]
fn lasso_log(line: String) {
    lasso_trace(&format!("[overlay] {line}"), false);
}

fn denied(state: &AppState, front: &Value) -> bool {
    let name = front["name"].as_str().unwrap_or("").to_lowercase();
    let bundle = front["bundleId"].as_str().unwrap_or("").to_lowercase();
    state.settings.read().denylist.iter().any(|d| {
        let d = d.trim().to_lowercase();
        !d.is_empty() && (name == d || bundle == d || name.contains(&d))
    })
}

/// Ctrl+Option: the screen under the pointer becomes a canvas to circle things on.
async fn start_lasso(app: AppHandle) {
    let state = app.state::<AppState>();
    if !state.settings.read().lasso || state.capturing.load(Ordering::SeqCst) {
        return;
    }
    // Pressed again while Maven is listening or waiting for a circle: cancel.
    if state.lasso.lock().is_some() || ASSIST_ACTIVE.load(Ordering::SeqCst) {
        if CUT_IN.load(Ordering::SeqCst) {
            // Cutting into a lesson: only the question is called off; the lesson carries on.
            cancel_cut_in(&app).await;
            return;
        }
        end_assist();
        let _ = app.emit_to("board", "board:esc", ());
        return;
    }
    let native = state.native();
    let front = native.call("frontmost", json!({}), 500).await.unwrap_or_default();
    if denied(&state, &front) {
        return;
    }
    let voice = state.settings.read().listen;
    // A lesson is on: Control + Option cuts in, like the hotkey. The lesson
    // pauses where it is (nothing is closed or cleared); what you circle and
    // say is answered on a board of its own, then the lesson carries on.
    let board_up = app.get_webview_window("board").map(|b| b.is_visible().unwrap_or(false)).unwrap_or(false);
    let cut_in = (board_up && LESSON_LIVE.load(Ordering::SeqCst)) || sheets::any_open();
    CUT_IN.store(cut_in, Ordering::SeqCst);
    if cut_in {
        let _ = app.emit_to("board", "board:hold-for-ask", ());
    }
    // Stop whatever Maven was doing *before* the circling layer goes up:
    // clearing old screen marks hides the overlay windows, so doing it after
    // showing the layer left it invisible (no pointer, clicks still caught).
    if voice && !cut_in {
        cancel_running(&state);
        tts::cancel();
        let _ = native.call("stopSpeech", json!({}), 300).await;
        stop_listening(&app);
        clear_annotations_inner(&app).await;
    } else if cut_in {
        stop_listening(&app);
    }
    let Ok(cur) = app.cursor_position() else {
        if cut_in {
            cancel_cut_in(&app).await;
        }
        return;
    };
    let monitors = app.available_monitors().unwrap_or_default();
    let idx = monitors
        .iter()
        .position(|m| {
            let (p, s) = (m.position(), m.size());
            cur.x >= p.x as f64 && cur.x < (p.x + s.width as i32) as f64 && cur.y >= p.y as f64 && cur.y < (p.y + s.height as i32) as f64
        })
        .unwrap_or(0);
    let label = format!("overlay-{idx}");
    let Some(w) = app.get_webview_window(&label) else { return };
    let m = &monitors[idx.min(monitors.len().saturating_sub(1))];
    lasso_trace(
        &format!(
            "start cursor=({:.0},{:.0}) monitor#{idx} pos={:?} size={:?} scale={} overlay outer={:?} size={:?} inner={:?} front={}",
            cur.x, cur.y, m.position(), m.size(), m.scale_factor(), w.outer_position().ok(), w.outer_size().ok(), w.inner_size().ok(), front["name"]
        ),
        true,
    );
    *state.lasso.lock() = Some((front.clone(), label));
    let _ = w.set_ignore_cursor_events(false);
    let _ = w.show();
    let _ = w.set_focus();
    let _ = w.emit("lasso:start", ());
    let trusted = native.call("lassoTrack", json!({"on": true}), 500).await;
    system_cursor(&app, true);
    lasso_trace(&format!("pointer tracking from macOS: {trusted:?}"), false);

    // Control + Option is also "Hey Maven": listen right away. Circle something,
    // just ask, or both; silence with no circle tells you so and closes.
    if voice && cut_in {
        start_assist(app.clone(), front);
    } else if voice {
        if let Some(board) = app.get_webview_window("board") {
            let from = show_board_stealth(&app, &board);
            let _ = app.global_shortcut().register(esc_shortcut());
            let _ = board.emit("board:open", json!({"phase": "assist", "app": front["name"], "from": from, "method": "lasso"}));
        }
        start_assist(app.clone(), front);
    }
}

/// Hide the system pointer while circling, so only Maven's coloured arrow
/// shows (macOS; see platform/macos.rs).
fn system_cursor(app: &AppHandle, hide: bool) {
    platform::Os::system_cursor(app, hide)
}

// ---------------------------------------------------------------- assistant (talk to Maven)

static ASSIST_GEN: AtomicU64 = AtomicU64::new(0);
static ASSIST_ACTIVE: AtomicBool = AtomicBool::new(false);
/// The mouse is down in the lasso: wait for the circle before deciding.
static ASSIST_DRAWING: AtomicBool = AtomicBool::new(false);
/// A circle was captured during this assistant session.
static ASSIST_CIRCLED: AtomicBool = AtomicBool::new(false);
/// Some words have been heard during this session.
static ASSIST_HEARD: AtomicBool = AtomicBool::new(false);

fn end_assist() {
    ASSIST_GEN.fetch_add(1, Ordering::SeqCst);
    ASSIST_ACTIVE.store(false, Ordering::SeqCst);
    ASSIST_DRAWING.store(false, Ordering::SeqCst);
}

fn start_assist(app: AppHandle, front: Value) {
    let gen = ASSIST_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    ASSIST_ACTIVE.store(true, Ordering::SeqCst);
    ASSIST_DRAWING.store(false, Ordering::SeqCst);
    ASSIST_CIRCLED.store(false, Ordering::SeqCst);
    ASSIST_HEARD.store(false, Ordering::SeqCst);
    // Read what they are looking at while they talk, so it is ready when they
    // stop. Not when cutting into a lesson: its marks belong to the page it read.
    let pid = front["pid"].as_i64().unwrap_or(0);
    if !CUT_IN.load(Ordering::SeqCst) && pid > 0 {
        app.state::<AppState>().screen.reset();
        *AHEAD.lock() = Some(Ahead { gen, front: front.clone(), task: None });
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = app2.state::<AppState>().native().call("clearOcr", json!({}), 300).await;
            read_ahead(&app2);
        });
    }
    tauri::async_runtime::spawn(assist_task(app, gen, front));
}

// ---------------------------------------------------------------- reading while they talk

/// The app a spoken question is about, read before the question is finished.
struct Ahead {
    /// The listening round it belongs to.
    gen: u64,
    front: Value,
    task: Option<(Instant, tauri::async_runtime::JoinHandle<lesson::ReadingCtx>)>,
}
static AHEAD: parking_lot::Mutex<Option<Ahead>> = parking_lot::Mutex::new(None);
/// Counts what has been heard, to notice a pause.
static HEARD_N: AtomicU64 = AtomicU64::new(0);
/// They stopped for this long: most likely done, so read the screen as it is now.
const PAUSE_READ_MS: u64 = 400;
/// Something read longer ago than this is read again: they may have scrolled.
const AHEAD_FRESH: Duration = Duration::from_secs(8);

/// Read the app they are in, beside the listening. Called when the key is
/// pressed, and again whenever they pause or let go of the key, so the answer
/// starts from what is on screen when they finish, not when they began.
fn read_ahead(app: &AppHandle) {
    let mut slot = AHEAD.lock();
    let Some(ahead) = slot.as_mut() else { return };
    // Over, or they are circling something: that is read on its own.
    if ASSIST_GEN.load(Ordering::SeqCst) != ahead.gen
        || !ASSIST_ACTIVE.load(Ordering::SeqCst)
        || ASSIST_DRAWING.load(Ordering::SeqCst)
        || ASSIST_CIRCLED.load(Ordering::SeqCst)
        || app.state::<AppState>().capturing.load(Ordering::SeqCst)
    {
        return;
    }
    // The last read is still going: it is recent enough.
    if ahead.task.as_ref().is_some_and(|(_, t)| !t.inner().is_finished()) {
        return;
    }
    let (app2, front) = (app.clone(), ahead.front.clone());
    ahead.task = Some((Instant::now(), tauri::async_runtime::spawn(async move { read_app(&app2, &front).await })));
}

/// What was read while they talked, if it is about this app and still current.
async fn take_ahead(front: &Value) -> Option<lesson::ReadingCtx> {
    let ahead = AHEAD.lock().take()?;
    let (at, task) = ahead.task?;
    if ahead.front["pid"] != front["pid"] || at.elapsed() > AHEAD_FRESH {
        return None;
    }
    task.await.ok()
}

/// Words arrived for a listening round: if none follow for a moment, read the screen.
fn read_at_pause(app: &AppHandle) {
    let n = HEARD_N.fetch_add(1, Ordering::SeqCst) + 1;
    if AHEAD.lock().is_none() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(PAUSE_READ_MS)).await;
        if HEARD_N.load(Ordering::SeqCst) == n {
            read_ahead(&app);
        }
    });
}

/// Read an app's window (Apple Vision, local) in the background, for the marks
/// and for what the lesson knows of the screen.
fn read_screen(app: &AppHandle, pid: i64) {
    let state = app.state::<AppState>();
    if !state.settings.read().annotations || pid <= 0 {
        return;
    }
    let id = state.screen.begin(pid);
    let (native, app2) = (state.native(), app.clone());
    tauri::async_runtime::spawn(async move {
        let r = native.call("ocr", json!({"pid": pid}), 6000).await;
        let r = r.map(|v| v["text"].as_str().unwrap_or("").to_string()).map_err(|e| e.to_string());
        if let Err(e) = &r {
            eprintln!("[maven] couldn't read the screen: {e}");
        }
        app2.state::<AppState>().screen.end(id, r);
    });
}

/// Maven can't see the screen, and why, in words for the learner: only when
/// there is something they can do about it.
pub(crate) async fn blind_note(state: &AppState) -> Option<String> {
    if state.screen.state() != screenread::Read::Failed {
        return None;
    }
    let perms = state.native().call("permissions", json!({"prompt": false}), 500).await.ok()?;
    (perms["screenRecording"] == false).then(|| {
        "Maven can't see your screen. Allow Screen Recording for Maven in Settings > Setup, then quit and reopen Maven.".to_string()
    })
}

/// Listen for the learner, then act on what happened: a circle (teach it,
/// focused on what they said), only words (answer the question, using the
/// screen when it helps), or nothing (close quietly).
async fn assist_task(app: AppHandle, gen: u64, front: Value) {
    let state = app.state::<AppState>();
    // Held: as long as the key is down. A tap: 5 s to start talking (then Maven
    // asks what you'd like to know and listens again), and a short pause ends the question.
    let first = assist_listen(&app, &format!("assist-{gen}"), (5.0, PAUSE_S)).await;
    let quiet_start = matches!(&first, Ok((t, r)) if r == "quiet" && t.trim().is_empty());
    let listening = if quiet_start
        && ASSIST_GEN.load(Ordering::SeqCst) == gen
        && !ASSIST_CIRCLED.load(Ordering::SeqCst)
        && !ASSIST_DRAWING.load(Ordering::SeqCst)
        && !state.capturing.load(Ordering::SeqCst)
        && !state.settings.read().quiet
    {
        greet(&app, gen).await;
        if ASSIST_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        assist_listen(&app, &format!("assist-{gen}b"), (8.0, PAUSE_S)).await
    } else {
        first
    };
    let (text, reason) = match listening {
        Ok(r) => r,
        Err(e) => {
            let _ = app.emit_to("board", "board:listen", json!({"state": "unavailable", "error": e}));
            notice(&app, &format!("Voice is off ({e}). You can still circle something."));
            // No voice: the circle still works. Wait for one (or for Esc).
            for _ in 0..600 {
                if ASSIST_GEN.load(Ordering::SeqCst) != gen || ASSIST_CIRCLED.load(Ordering::SeqCst) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            (String::new(), "unavailable".to_string())
        }
    };
    if ASSIST_GEN.load(Ordering::SeqCst) != gen {
        return; // closed, or a newer Control + Option took over
    }
    let said = if reason == "skip" || reason == "cancel" || reason == "replaced" { String::new() } else { text.trim().to_string() };
    // Background noise, a cough, "um…": not a question.
    let said = if is_filler(&said) { String::new() } else { said };
    let _ = app.emit_to("board", "board:listen", json!({"state": "done", "text": said}));

    // If they are still circling (or the circle is being read), wait for it.
    for _ in 0..250 {
        if !ASSIST_DRAWING.load(Ordering::SeqCst) && !state.capturing.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    if ASSIST_GEN.load(Ordering::SeqCst) != gen {
        return;
    }
    ASSIST_ACTIVE.store(false, Ordering::SeqCst);

    if CUT_IN.swap(false, Ordering::SeqCst) {
        // Cut into a lesson: the board answers beside it (or carries on, if nothing was asked).
        hide_lasso(&app).await;
        give_focus_back(&app, &front).await;
        let circled = ASSIST_CIRCLED.load(Ordering::SeqCst);
        let selected = if circled { state.session.lock().as_ref().map(|s| s.selection.clone()) } else { None };
        let _ = app.emit_to("board", "board:lasso-ask", json!({"said": said, "circled": circled, "selected": selected}));
        return;
    }

    if ASSIST_CIRCLED.load(Ordering::SeqCst) && state.session.lock().is_some() {
        let mode = if visualize_request(&said).is_some() { "visualize" } else { "quick" };
        let focus = if said.is_empty() { None } else { Some(said) };
        start_lesson_inner(&app, LessonArgs { mode: mode.into(), focus, ..Default::default() });
    } else if !said.is_empty() {
        hide_lasso(&app).await;
        give_focus_back(&app, &front).await;
        ask_flow(&app, said, front).await;
    } else {
        // Nothing circled, nothing said: never guess. Say so, then put everything away.
        hide_lasso(&app).await;
        give_focus_back(&app, &front).await;
        notice(&app, "I didn't catch anything. Press Control + Option and ask whenever you like.");
        tokio::time::sleep(Duration::from_millis(2600)).await;
        if ASSIST_GEN.load(Ordering::SeqCst) == gen {
            let _ = app.emit_to("board", "board:esc", ());
        }
    }
}

/// One listening round of the Control + Option assistant: what was said, and why it ended.
async fn assist_listen(app: &AppHandle, sid: &str, free: (f64, f64)) -> Result<(String, String), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    LISTEN_GEN.fetch_add(1, Ordering::SeqCst);
    *LISTEN_SID.lock() = sid.to_string();
    *LISTEN_TX.lock() = Some(tx);
    if let Err(e) = listen_session(app, sid, free).await {
        LISTEN_TX.lock().take();
        return Err(e);
    }
    let r = tokio::time::timeout(Duration::from_secs(130), rx).await.ok().and_then(|r| r.ok()).unwrap_or_default();
    LISTEN_LIVE.store(false, Ordering::SeqCst);
    Ok(r)
}

/// Ways Maven asks what you'd like to know when you haven't said anything yet.
const GREETINGS: &[&str] = &[
    "Hey, what do you want to know?",
    "What are you curious about?",
    "Hi! What can I help you learn?",
    "I'm listening. What's on your mind?",
    "What would you like to explore?",
    "Go ahead, ask me anything.",
    "What shall we figure out together?",
    "Hey there. What would you like to learn?",
];
static LAST_GREETING: AtomicU32 = AtomicU32::new(u32::MAX);
/// The uid of the last line Maven finished saying (set from the helper's speech_end).
static SPEECH_DONE: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());

/// Say a greeting (a different one each time) and wait until it has been said.
/// The microphone is off meanwhile, so Maven never hears itself.
async fn greet(app: &AppHandle, gen: u64) {
    let state = app.state::<AppState>();
    let n = GREETINGS.len() as u32;
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    let mut pick = seed % n;
    if pick == LAST_GREETING.load(Ordering::SeqCst) {
        pick = (pick + 1 + seed / 7 % (n - 1)) % n;
    }
    LAST_GREETING.store(pick, Ordering::SeqCst);
    let text = GREETINGS[pick as usize].to_string();
    let uid = format!("greet:{gen}");
    SPEECH_DONE.lock().clear();
    let (voice, rate) = {
        let s = state.settings.read();
        (s.voice.clone(), s.speed)
    };
    if let Some(v) = tts::resolve(&voice) {
        tts::speak(&state.native(), uid.clone(), text, v, rate, "friendly".into());
    } else {
        let voice = if voice.is_empty() || voice.starts_with(tts::PREFIX) { Value::Null } else { json!(voice) };
        if state.native().call("speak", json!({"uid": uid, "text": text, "rate": rate, "voice": voice}), 5000).await.is_err() {
            return;
        }
    }
    // Wait for it to be said (or for the session to end), at most 10 s.
    for _ in 0..100 {
        if *SPEECH_DONE.lock() == uid || ASSIST_GEN.load(Ordering::SeqCst) != gen {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    // A breath before the microphone opens again.
    tokio::time::sleep(Duration::from_millis(200)).await;
}

/// A short message for the notch (the board may be hidden).
fn notice(app: &AppHandle, text: &str) {
    let _ = app.emit_to("board", "board:notice", json!({"text": text}));
}

/// The circling layer took keyboard focus; hand it back to the app you were in.
async fn give_focus_back(app: &AppHandle, front: &Value) {
    let pid = front["pid"].as_i64().unwrap_or(0);
    if pid > 0 && pid != std::process::id() as i64 {
        let _ = app.state::<AppState>().native().call("activate", json!({"pid": pid}), 500).await;
    }
}

/// "Visualize …" (also "visualise", "draw …", "show me …"): the learner wants a
/// rich, interactive picture rather than a talk. Returns what to visualize
/// (may be empty when they only said the command, e.g. while circling).
fn visualize_request(said: &str) -> Option<String> {
    let t = said.trim().trim_start_matches(|c: char| !c.is_alphanumeric());
    let lower = t.to_lowercase();
    for cmd in ["visualize", "visualise", "visualization of", "draw me", "draw", "show me", "sketch"] {
        if let Some(rest) = lower.strip_prefix(cmd) {
            if rest.is_empty() || rest.starts_with(|c: char| !c.is_alphanumeric()) {
                let topic = t[cmd.len()..].trim_start_matches(|c: char| !c.is_alphanumeric()).trim().to_string();
                return Some(topic);
            }
        }
    }
    None
}

/// Words the recogniser hears in noise or hesitation, which are not a request.
fn is_filler(said: &str) -> bool {
    const FILLER: &[&str] = &[
        "um", "uh", "umm", "uhh", "hmm", "hm", "mm", "mhm", "ah", "oh", "eh", "er", "erm", "huh", "okay", "ok", "so", "and", "the", "a",
        "yeah", "yes", "no", "hey", "hi", "hello", "thanks", "thank", "you", "maven", "bye", "well", "like", "wait", "nothing", "never", "mind",
    ];
    let words: Vec<String> = said
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
        .filter(|w| !w.is_empty())
        .collect();
    words.is_empty() || words.iter().all(|w| FILLER.contains(&w.as_str()))
}

/// Take the circling layer down without ending the assistant.
async fn hide_lasso(app: &AppHandle) {
    let state = app.state::<AppState>();
    let taken = state.lasso.lock().take();
    let _ = state.native().call("lassoTrack", json!({"on": false}), 500).await;
    system_cursor(app, false);
    if let Some((_, label)) = taken {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_ignore_cursor_events(true);
            let _ = w.emit("lasso:cancel", ());
        }
    }
}

/// A spoken question with nothing circled: answer it like an assistant. The
/// app you were in is read as context, and its window is OCR'd so the answer
/// can point at things on your screen when that helps.
async fn ask_flow(app: &AppHandle, said: String, front: Value) {
    *ASKED_FROM.lock() = front.clone();
    // Small talk skips the screen reading and the teaching prompt: a small fast
    // model answers, and hands it back here (read_context, then a lesson) if
    // it needs teaching after all.
    if visualize_request(&said).is_none() && harness::lane(&said) != harness::Lane::Teach {
        let _ = app.emit_to(
            "board",
            "board:open",
            json!({"phase": "context", "selection": "", "app": front["name"], "method": "voice", "question": said}),
        );
        start_lesson_inner(app, LessonArgs { mode: "chat".into(), focus: Some(said), front: Some(front), ..Default::default() });
        return;
    }
    let selection = read_context(app, &front).await;
    let _ = app.emit_to(
        "board",
        "board:open",
        json!({"phase": "context", "selection": selection, "app": front["name"], "method": "voice", "question": said}),
    );
    let mode = if visualize_request(&said).is_some() { "visualize" } else { "ask" };
    start_lesson_inner(app, LessonArgs { mode: mode.into(), focus: Some(said), ..Default::default() });
}

/// The app the last spoken question was asked from.
static ASKED_FROM: parking_lot::Mutex<Value> = parking_lot::Mutex::new(Value::Null);

/// The app a question on the board is asked from: the one in front, or, when
/// that is Maven itself, the one they were in. Nothing for apps Maven must not read.
pub(crate) async fn asking_app(app: &AppHandle) -> Value {
    let state = app.state::<AppState>();
    let mut front = state.native().call("frontmost", json!({}), 500).await.unwrap_or_default();
    let pid = front["pid"].as_i64().unwrap_or(0);
    if pid <= 0 || pid == std::process::id() as i64 {
        front = ASKED_FROM.lock().clone();
    }
    if !front.is_object() || denied(&state, &front) {
        front = json!({});
    }
    front
}

/// A question asked when there is no lesson it could belong to (the exchange so
/// far was small talk): answered like a first one.
#[tauri::command]
async fn ask_anew(app: AppHandle, question: String) {
    let front = asking_app(&app).await;
    ask_flow(&app, question, front).await;
}

/// Read the app they were in for a spoken question: its text becomes the
/// lesson's session, and its window is OCR'd in the background so the answer
/// can point at things on screen. Returns the selected text.
pub(crate) async fn read_context(app: &AppHandle, front: &Value) -> String {
    let state = app.state::<AppState>();
    let ctx = match take_ahead(front).await {
        Some(ctx) => ctx, // read while they were talking
        None => {
            state.screen.reset();
            let _ = state.native().call("clearOcr", json!({}), 300).await;
            read_app(app, front).await
        }
    };
    voicewords::push(&state, &format!("{} {} {} {}", ctx.title, ctx.before, ctx.selection, ctx.after));
    let selection = ctx.selection.clone();
    *state.session.lock() = Some(Arc::new(ctx));
    selection
}

/// One read of the app they are in: its text and selection, and (in the
/// background) what its window shows.
async fn read_app(app: &AppHandle, front: &Value) -> lesson::ReadingCtx {
    let state = app.state::<AppState>();
    let native = state.native();
    let pid = front["pid"].as_i64().unwrap_or(0);
    read_screen(app, pid);
    let mut cap = if pid > 0 {
        native.call("capture", json!({"clipboard": false, "pid": pid}), 2000).await.unwrap_or_default()
    } else {
        Value::Null
    };
    if !cap.is_object() {
        cap = json!({});
    }
    cap["app"] = front.clone();
    lesson::build_context(&state, &cap).await
}

#[derive(serde::Deserialize)]
struct Area {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[tauri::command]
fn lasso_cancel(app: AppHandle) {
    if CUT_IN.load(Ordering::SeqCst) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { cancel_cut_in(&app).await });
        return;
    }
    if ASSIST_ACTIVE.load(Ordering::SeqCst) {
        end_assist();
        let _ = app.emit_to("board", "board:esc", ());
    }
    let taken = app.state::<AppState>().lasso.lock().take();
    let n = app.state::<AppState>().native();
    tauri::async_runtime::spawn(async move {
        let _ = n.call("lassoTrack", json!({"on": false}), 500).await;
    });
    system_cursor(&app, false);
    if let Some((_, label)) = taken {
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.set_ignore_cursor_events(true);
            let _ = w.emit("lasso:cancel", ());
        }
    }
}

/// The learner finished circling: capture that region, read it, and teach it.
#[tauri::command]
async fn lasso_done(app: AppHandle, rect: Area, points: Vec<[f64; 2]>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let Some((front, label)) = state.lasso.lock().take() else { return Ok(()) };
    let _ = state.native().call("lassoTrack", json!({"on": false}), 500).await;
    system_cursor(&app, false);
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.set_ignore_cursor_events(true);
    }
    give_focus_back(&app, &front).await;
    if state.capturing.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let _guard = scopeguard(|| app.state::<AppState>().capturing.store(false, Ordering::SeqCst));
    let native = state.native();
    let Some(board) = app.get_webview_window("board") else { return Ok(()) };

    let assisting = ASSIST_ACTIVE.load(Ordering::SeqCst);
    let gen = ASSIST_GEN.load(Ordering::SeqCst);
    // Circling to ask something in the middle of a lesson: the boards stay as they are.
    let cut_in = CUT_IN.load(Ordering::SeqCst);
    if !assisting && !cut_in {
        cancel_running(&state);
        tts::cancel();
        let _ = native.call("stopSpeech", json!({}), 300).await;
        let from = show_board_stealth(&app, &board);
        let _ = app.global_shortcut().register(esc_shortcut());
        let _ = board.emit("board:open", json!({"phase": "capturing", "app": front["name"], "method": "lasso", "from": from}));
    }

    let cur = app.cursor_position().ok().map(|c| (c.x, c.y));
    lasso_trace(&format!("done rect=({:.0},{:.0},{:.0},{:.0}) points={} cursor_px={:?}", rect.x, rect.y, rect.w, rect.h, points.len(), cur), false);
    let snap = match native.call("snap", json!({"x": rect.x, "y": rect.y, "w": rect.w, "h": rect.h, "poly": points}), 9000).await {
        Ok(v) => {
            lasso_trace(&format!("snap lines={} text={:?}", v["lines"], v["text"].as_str().unwrap_or("").chars().take(240).collect::<String>()), false);
            if let Some(b) = v["image"].as_str() {
                use base64::Engine;
                if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b) {
                    let _ = std::fs::write(store::root().join("logs/last-lasso.jpg"), bytes);
                }
            }
            v
        }
        Err(e) => {
            lasso_trace(&format!("snap error: {e}"), false);
            let msg = format!(
                "Maven couldn't capture what you circled ({e}). Allow Screen Recording for Maven in Settings > Setup, then quit and reopen Maven."
            );
            if cut_in {
                notice(&app, &msg);
            } else {
                let _ = board.emit("board:open", json!({"phase": "error", "error": msg}));
            }
            if assisting {
                ASSIST_DRAWING.store(false, Ordering::SeqCst);
            } else if CUT_IN.swap(false, Ordering::SeqCst) {
                let _ = app.emit_to("board", "board:lasso-ask", json!({"said": "", "circled": false}));
            }
            return Ok(());
        }
    };
    let text = snap["text"].as_str().unwrap_or("").trim().to_string();
    let selection = if text.is_empty() { "(the part of the screen the learner circled; see the image)".to_string() } else { text };
    if !cut_in {
        let _ = board.emit("board:open", json!({"phase": "context", "selection": selection, "app": front["name"], "method": "lasso"}));
    }

    let cap = json!({"selection": selection, "app": front, "windowTitle": ""});
    let mut ctx = lesson::build_context(&state, &cap).await;
    voicewords::push(&state, &format!("{} {} {} {}", ctx.title, ctx.before, ctx.selection, ctx.after));
    if ctx.selection.trim().is_empty() {
        ctx.selection = selection;
    }
    if let Some(img) = snap["image"].as_str().filter(|s| !s.is_empty()) {
        ctx.image = Some((snap["mime"].as_str().unwrap_or("image/jpeg").to_string(), img.to_string()));
    }
    *state.session.lock() = Some(Arc::new(ctx));
    // The circled part has been read (the helper reads the window around it on its own).
    let read = state.screen.begin(front["pid"].as_i64().unwrap_or(0));
    state.screen.end(read, Ok(snap["text"].as_str().unwrap_or("").to_string()));
    if assisting && ASSIST_GEN.load(Ordering::SeqCst) == gen {
        // Still listening: if they haven't said anything 2.5 s after circling,
        // stop waiting and explain the whole circle.
        ASSIST_CIRCLED.store(true, Ordering::SeqCst);
        ASSIST_DRAWING.store(false, Ordering::SeqCst);
        let n = state.native();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(2500)).await;
            if ASSIST_GEN.load(Ordering::SeqCst) == gen && !ASSIST_HEARD.load(Ordering::SeqCst) && !KEY_HELD.load(Ordering::SeqCst) {
                let _ = n.call("stopListen", json!({"reason": "done", "sid": format!("assist-{gen}")}), 500).await;
            }
        });
        return Ok(());
    }
    if CUT_IN.swap(false, Ordering::SeqCst) {
        // Voice is off: what was circled is the question.
        let sel = state.session.lock().as_ref().map(|s| s.selection.clone());
        let _ = app.emit_to("board", "board:lasso-ask", json!({"said": "", "circled": true, "selected": sel}));
        return Ok(());
    }
    tauri::async_runtime::spawn(listen_then_start(app.clone(), LessonArgs { mode: "quick".into(), ..Default::default() }));
    Ok(())
}

/// Control + Option was pressed during a lesson (it cuts in instead of starting over).
static CUT_IN: AtomicBool = AtomicBool::new(false);

/// Call off a cut-in (Esc, or Control + Option again): the circling layer goes,
/// and the lesson carries on where it paused. No board is closed.
async fn cancel_cut_in(app: &AppHandle) {
    end_assist();
    stop_listening(app);
    hide_lasso(app).await;
    if CUT_IN.swap(false, Ordering::SeqCst) {
        let _ = app.emit_to("board", "board:lasso-ask", json!({"said": "", "circled": false}));
    }
}

// ---------------------------------------------------------------- listen after selecting

static LISTEN_TX: parking_lot::Mutex<Option<tokio::sync::oneshot::Sender<(String, String)>>> = parking_lot::Mutex::new(None);
/// The listening session Rust is waiting on; events from any other session are ignored.
static LISTEN_SID: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());
static LISTEN_GEN: AtomicU64 = AtomicU64::new(0);

// ---------------------------------------------------------------- hold to talk

/// The hotkey (or Control + Option) is down right now: Maven listens until it is let go.
static KEY_HELD: AtomicBool = AtomicBool::new(false);
static KEY_DOWN_AT: parking_lot::Mutex<Option<Instant>> = parking_lot::Mutex::new(None);
/// How long the key was held when it was last let go (ms).
static KEY_HELD_MS: AtomicU64 = AtomicU64::new(0);
/// What Rust's own listening session has heard so far.
static LISTEN_TEXT: parking_lot::Mutex<String> = parking_lot::Mutex::new(String::new());
/// Rust's listening session is running in the helper (it can be switched or stopped).
static LISTEN_LIVE: AtomicBool = AtomicBool::new(false);
/// After a tap, how the current session goes on hands-free: (seconds to start talking, pause that ends it).
static LISTEN_FREE: parking_lot::Mutex<(f64, f64)> = parking_lot::Mutex::new((3.0, PAUSE_S));
/// A pause this long ends what they are saying (hands-free). The helper waits
/// longer by itself when the words so far sound unfinished ("what is the…").
/// Keep in step with PAUSE_S in src/lib/dictation.ts.
const PAUSE_S: f64 = 1.2;
/// Let go sooner than this with nothing said: a tap, so keep listening hands-free.
const TAP_MS: u64 = 450;

fn key_down(early_ms: u64) {
    *KEY_DOWN_AT.lock() = Instant::now().checked_sub(Duration::from_millis(early_ms)).or_else(|| Some(Instant::now()));
    KEY_HELD.store(true, Ordering::SeqCst);
}

fn key_up(app: &AppHandle) {
    if !KEY_HELD.swap(false, Ordering::SeqCst) {
        return;
    }
    let held = KEY_DOWN_AT.lock().map(|t| t.elapsed().as_millis() as u64).unwrap_or(0);
    KEY_HELD_MS.store(held, Ordering::SeqCst);
    // The board's own voice box (a follow-up asked while the board is in front).
    let _ = app.emit_to("board", "board:key_up", json!({"held_ms": held}));
    if LISTEN_TX.lock().is_some() && LISTEN_LIVE.load(Ordering::SeqCst) {
        let sid = LISTEN_SID.lock().clone();
        apply_release(app, sid, held);
    }
    // Not listening yet: the session sees the key is up when it starts.
}

/// The key was let go during a listening session: a quick tap with nothing said
/// carries on hands-free; otherwise they're done talking. While the circling
/// layer waits for a circle, letting go in silence never ends it: they may
/// circle next.
fn apply_release(app: &AppHandle, sid: String, held_ms: u64) {
    let st = app.state::<AppState>();
    let Some(n) = st.native.get().cloned() else { return };
    let circling = st.lasso.lock().is_some() || ASSIST_DRAWING.load(Ordering::SeqCst);
    let said = LISTEN_TEXT.lock().clone();
    let tap = is_tap(held_ms, &said) || (circling && is_filler(&said));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if tap {
            let (quiet, pause) = *LISTEN_FREE.lock();
            let _ = n.call("listenUpdate", json!({"sid": sid, "hold": false, "quiet": quiet, "pause": pause}), 500).await;
            let _ = app.emit_to("board", "board:listen", json!({"state": "mode", "hold": false}));
        } else {
            // They are done: what is on screen now is what they asked about.
            read_ahead(&app);
            // A moment more for the last word, then recognise what was said.
            tokio::time::sleep(Duration::from_millis(250)).await;
            if *LISTEN_SID.lock() == sid {
                let _ = n.call("stopListen", json!({"reason": "release", "sid": sid}), 500).await;
            }
        }
    });
}

/// A quick press with nothing said yet: the learner tapped the key (listen
/// hands-free) rather than holding it to talk (let go = done).
fn is_tap(held_ms: u64, heard: &str) -> bool {
    held_ms < TAP_MS && is_filler(heard)
}

/// Start Rust's own listening session: push to talk while the key is held,
/// hands-free otherwise. `free` = (seconds to start talking, pause that ends it).
async fn listen_session(app: &AppHandle, sid: &str, free: (f64, f64)) -> Result<(), String> {
    let hold = KEY_HELD.load(Ordering::SeqCst);
    *LISTEN_FREE.lock() = free;
    LISTEN_TEXT.lock().clear();
    LISTEN_LIVE.store(false, Ordering::SeqCst);
    let _ = app.emit_to("board", "board:listen", json!({"state": "start", "hold": hold}));
    let params = json!({"quiet": free.0, "pause": free.1, "max": if hold { 120 } else { 60 }, "hold": hold, "sid": sid});
    app.state::<AppState>().native().call("listen", params, 10000).await.map_err(|e| e.to_string())?;
    if *LISTEN_SID.lock() == sid {
        LISTEN_LIVE.store(true, Ordering::SeqCst);
        // Let go while the microphone was starting up.
        if hold && !KEY_HELD.load(Ordering::SeqCst) {
            apply_release(app, sid.to_string(), KEY_HELD_MS.load(Ordering::SeqCst));
        }
    }
    Ok(())
}

/// After a selection or a circle: listen for a moment so the learner can say
/// which part they want ("just the second line", "why the cookie is sent").
/// Silence means: explain the whole thing. Holding the key: as long as it's held.
async fn listen_then_start(app: AppHandle, mut args: LessonArgs) {
    let state = app.state::<AppState>();
    let gen = LISTEN_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    if !state.settings.read().listen {
        start_lesson_inner(&app, args);
        return;
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sid = format!("sel-{gen}");
    *LISTEN_SID.lock() = sid.clone();
    *LISTEN_TX.lock() = Some(tx);
    // A tap: 3 s to start saying which part, and a short pause ends it.
    if let Err(e) = listen_session(&app, &sid, (3.0, PAUSE_S)).await {
        LISTEN_TX.lock().take();
        let _ = app.emit_to("board", "board:listen", json!({"state": "unavailable", "error": e}));
        if LISTEN_GEN.load(Ordering::SeqCst) == gen {
            start_lesson_inner(&app, args);
        }
        return;
    }
    let (text, reason) = tokio::time::timeout(Duration::from_secs(130), rx).await.ok().and_then(|r| r.ok()).unwrap_or_default();
    LISTEN_LIVE.store(false, Ordering::SeqCst);
    if LISTEN_GEN.load(Ordering::SeqCst) != gen {
        return; // closed, or a new selection replaced this one
    }
    let said = if reason == "skip" || reason == "replaced" { String::new() } else { text.trim().to_string() };
    let said = if is_filler(&said) { String::new() } else { said };
    let _ = app.emit_to("board", "board:listen", json!({"state": "done", "text": said}));
    if !said.is_empty() {
        if visualize_request(&said).is_some() {
            args.mode = "visualize".into();
        }
        args.focus = Some(said);
    }
    start_lesson_inner(&app, args);
}

fn stop_listening(app: &AppHandle) {
    LISTEN_GEN.fetch_add(1, Ordering::SeqCst);
    LISTEN_LIVE.store(false, Ordering::SeqCst);
    if LISTEN_TX.lock().take().is_some() {
        if let Some(n) = app.state::<AppState>().native.get() {
            let n = n.clone();
            let sid = LISTEN_SID.lock().clone();
            tauri::async_runtime::spawn(async move {
                let _ = n.call("stopListen", json!({"reason": "cancel", "sid": sid}), 500).await;
            });
        }
    }
}

struct Guard<F: FnMut()>(F);
impl<F: FnMut()> Drop for Guard<F> {
    fn drop(&mut self) {
        (self.0)()
    }
}
fn scopeguard<F: FnMut()>(f: F) -> Guard<F> {
    Guard(f)
}

fn cancel_running(state: &AppState) {
    if let Some(h) = state.lesson_task.lock().take() {
        h.abort();
    }
    if let Some(h) = state.aside_task.lock().take() {
        h.abort();
    }
}

fn start_lesson_inner(app: &AppHandle, args: LessonArgs) -> String {
    let state = app.state::<AppState>();
    let aside = args.aside;
    // A question cut in mid-lesson runs beside the lesson (which keeps arriving);
    // anything else replaces whatever was running.
    if aside {
        if let Some(h) = state.aside_task.lock().take() {
            h.abort();
        }
    } else {
        cancel_running(&state);
    }
    let id = format!("{}{}", if aside { "A" } else { "L" }, chrono::Utc::now().timestamp_millis());
    turns::start(&id);
    let h = tauri::async_runtime::spawn(lesson::run_lesson(app.clone(), id.clone(), args));
    *if aside { &state.aside_task } else { &state.lesson_task }.lock() = Some(h);
    id
}

// ---------------------------------------------------------------- annotations

pub(crate) async fn clear_annotations_inner(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.annot_gen.fetch_add(1, Ordering::SeqCst);
    MARKS_DRAWN.store(0, Ordering::SeqCst);
    let _ = app.emit("overlay:clear", ());
    let circling = state.lasso.lock().as_ref().map(|(_, l)| l.clone());
    let wires = sheets::has_wires(); // wires between boards live on the overlay too
    for (label, w) in app.webview_windows() {
        if label.starts_with("overlay-") && circling.as_deref() != Some(label.as_str()) && !wires {
            let _ = w.hide();
        }
    }
    if state.ext.connected() {
        let _ = state.ext.request("clear", json!({}), 300).await;
    }
    if let Some(n) = state.native.get() {
        let _ = n.call("track", json!({"on": false}), 300).await;
    }
}

// ---------------------------------------------------------------- commands

#[tauri::command]
fn start_lesson(app: AppHandle, args: LessonArgs) -> String {
    start_lesson_inner(&app, args)
}

#[tauri::command]
fn cancel_lesson(state: tauri::State<AppState>) {
    cancel_running(&state);
}

#[tauri::command]
async fn close_board(app: AppHandle, keep_marks: Option<bool>) {
    let state = app.state::<AppState>();
    end_assist();
    stop_listening(&app);
    hide_lasso(&app).await;
    cancel_running(&state);
    // A spoken answer that ended on its own leaves its screen marks up a while
    // longer (they clear themselves); Esc or closing the board clears them now.
    let keep = keep_marks.unwrap_or(false);
    if let Some(n) = state.native.get() {
        tts::cancel();
        let _ = n.call("stopSpeech", json!({}), 300).await;
        if !keep {
            let _ = n.call("clearOcr", json!({}), 300).await;
        }
    }
    if !keep {
        clear_annotations_inner(&app).await;
    } else {
        // They stay pinned to the page a while longer, then clear themselves
        // (unless a new lesson has drawn its own by then).
        let gen = state.annot_gen.load(Ordering::SeqCst);
        let app2 = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(MARKS_LINGER_S)).await;
            let st = app2.state::<AppState>();
            if st.annot_gen.load(Ordering::SeqCst) == gen && st.session.lock().is_none() {
                clear_annotations_inner(&app2).await;
                if let Some(n) = st.native.get() {
                    let _ = n.call("clearOcr", json!({}), 300).await;
                }
            }
        });
    }
    let _ = app.global_shortcut().unregister(esc_shortcut());
    sheets::BOARD_SHOWN.store(false, Ordering::SeqCst);
    LESSON_LIVE.store(false, Ordering::SeqCst);
    sheets::close_all(&app);
    if let Some(b) = app.get_webview_window("board") {
        let _ = b.hide();
    }
    // Ephemeral by default: the lesson is forgotten with the board.
    *state.session.lock() = None;
}

#[tauri::command]
fn focus_board(app: AppHandle) {
    if let Some(b) = app.get_webview_window("board") {
        let _ = b.set_focus();
    }
}

#[tauri::command]
fn start_interview(app: AppHandle) {
    if let Some(b) = app.get_webview_window("board") {
        let _ = place_board(&app, &b);
        order_front(&b);
        let _ = b.set_focus();
        let _ = app.global_shortcut().register(esc_shortcut());
        let _ = b.emit("board:interview", ());
    }
}

#[tauri::command]
async fn native_call(state: tauri::State<'_, AppState>, cmd: String, mut args: Value) -> Result<Value, String> {
    const ALLOWED: &[&str] = &["speak", "stopSpeech", "pauseSpeech", "resumeSpeech", "voices", "permissions", "stopListen", "listen", "outputRoute"];
    if !ALLOWED.contains(&cmd.as_str()) {
        return Err("not allowed".into());
    }
    match cmd.as_str() {
        "speak" => {
            let voice = args["voice"].as_str().map(String::from).unwrap_or_else(|| state.settings.read().voice.clone());
            if let Some(v) = tts::resolve(&voice) {
                let uid = args["uid"].as_str().unwrap_or("").to_string();
                let text = args["text"].as_str().unwrap_or("").to_string();
                let rate = args["rate"].as_f64().unwrap_or(1.0);
                let tone = args["tone"].as_str().unwrap_or("").to_string();
                tts::speak(&state.native(), uid, text, v, rate, tone);
                return Ok(json!(true));
            }
            if voice.starts_with(tts::PREFIX) {
                args["voice"] = Value::Null; // natural voice not installed: best built-in voice
            }
        }
        "stopSpeech" => tts::cancel(),
        "voices" => {
            let mut list = tts::voice_list();
            if let Ok(Value::Array(apple)) = state.native().call("voices", args, 5000).await {
                list.extend(apple);
            }
            return Ok(Value::Array(list));
        }
        _ => {}
    }
    state.native().call(&cmd, args, 5000).await.map_err(|e| e.to_string())
}

/// How long marks stay on the page after a lesson that ended on its own closes its board.
const MARKS_LINGER_S: u64 = 90;
/// A teacher marks a few things, not the whole page: at most this many marks
/// in one step, and on the page at once (until a new lesson or "clear").
const MARKS_PER_STEP: usize = 3;
const MARKS_PER_LESSON: usize = 9;
static MARKS_DRAWN: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// The marks the screen layer draws, by the names the model may use for them.
fn mark_kind(t: &str) -> &'static str {
    match t.trim().to_lowercase().replace(['-', '_'], " ").as_str() {
        "highlight" | "highlighter" | "marker" => "highlight",
        "underline" | "double underline" => "underline",
        "circle" | "ring" | "ellipse" | "loop" => "circle",
        "box" | "rect" | "rectangle" | "frame" => "box",
        "strike" | "strikethrough" | "strike through" | "cross out" | "crossout" => "strike",
        "bracket" | "brace" | "margin" => "bracket",
        "arrow" | "point" | "pointer" => "arrow",
        "note" | "margin note" | "comment" => "note",
        "sticky" | "sticky note" | "postit" | "post it" => "sticky",
        "write" | "handwrite" | "handwriting" | "text" | "annotate" => "write",
        "tick" | "check" | "checkmark" | "correct" | "right" => "tick",
        "cross" | "x" | "wrong" => "cross",
        "number" | "step" | "badge" => "number",
        "clear" => "clear",
        _ => "underline",
    }
}

/// What a mark points at (or, with `to` = "to_", where its arrow goes), for the helper's locate2.
fn mark_anchor(a: &Value, to: &str) -> Value {
    let get = |k: &str| a.get(format!("{to}{k}")).cloned().unwrap_or(Value::Null);
    let (line, lines, text, figure) = (get("line"), get("lines"), get("text"), get("figure"));
    if line.is_null() && lines.is_null() && figure.is_null() && text.as_str().map_or(true, |t| t.trim().is_empty()) {
        return Value::Null;
    }
    json!({"line": line, "lines": lines, "text": text, "figure": figure})
}

#[tauri::command]
async fn annotate(app: AppHandle, actions: Vec<Value>) -> Result<Value, String> {
    let state = app.state::<AppState>();
    if !state.settings.read().annotations || actions.is_empty() {
        return Ok(json!({"drawn": 0}));
    }
    let Some(_session) = state.session.lock().clone() else { return Ok(json!({"drawn": 0})) };
    let mut actions: Vec<Value> = actions
        .into_iter()
        .filter(|a| a.is_object())
        .take(8)
        .map(|mut a| {
            a["type"] = json!(mark_kind(a["type"].as_str().unwrap_or("")));
            a
        })
        .collect();
    if actions.iter().any(|a| a["type"] == "clear") {
        clear_annotations_inner(&app).await;
    }
    actions.retain(|a| a["type"] != "clear");
    let room = MARKS_PER_LESSON.saturating_sub(MARKS_DRAWN.load(Ordering::SeqCst));
    actions.truncate(MARKS_PER_STEP.min(room));
    if actions.is_empty() {
        return Ok(json!({"drawn": 0}));
    }
    let gen = state.annot_gen.fetch_add(1, Ordering::SeqCst) + 1;

    // Wait briefly for the background screen read if it is still running.
    state.screen.settled(Duration::from_secs(3)).await;
    // Two anchors a mark: what it marks, and where its arrow points (or null).
    let mut anchors = vec![];
    for a in &actions {
        anchors.push(mark_anchor(a, ""));
        anchors.push(mark_anchor(a, "to_"));
    }
    let asks: Vec<Value> = anchors.iter().map(|a| if a.is_null() { json!({}) } else { a.clone() }).collect();
    let found = state.native().call("locate2", json!({"anchors": asks}), 3000).await.unwrap_or(Value::Null);
    let results = found["results"].as_array().cloned().unwrap_or_default();
    let result = |i: usize| if anchors[i].is_null() { Value::Null } else { results.get(i).cloned().unwrap_or(Value::Null) };

    let mut shapes = vec![];
    let mut pins = vec![];
    let mut missed = 0;
    for (i, a) in actions.iter().enumerate() {
        let from = result(i * 2);
        let to = result(i * 2 + 1);
        // A sticky note may stand on its own; everything else marks something
        // that is really there, or isn't drawn at all (no guessing).
        if from.is_null() && a["type"] != "sticky" {
            missed += 1;
            continue;
        }
        let id = format!("m{gen}-{i}");
        shapes.push(json!({
            "id": id, "type": a["type"], "label": a["label"], "color": a["color"], "at": a["at"], "size": a["size"], "n": a["n"],
            "rects": from["rects"], "lineRects": from["lineRects"], "figure": from["figure"],
            "to": to["rects"], "toLines": to["lineRects"],
        }));
        for (pin, r) in [(id.clone(), &from), (format!("{id}:to"), &to)] {
            if !r.is_null() {
                pins.push(json!({"id": pin, "text": r["quote"], "rects": r["rects"], "figure": r["how"] == "figure"}));
            }
        }
    }
    let drawn = shapes.len() as u64;
    MARKS_DRAWN.fetch_add(shapes.len(), Ordering::SeqCst);
    if drawn > 0 {
        for (label, w) in app.webview_windows() {
            if label.starts_with("overlay-") {
                order_front(&w);
            }
        }
        let _ = app.emit(
            "overlay:draw",
            json!({"gen": gen, "shapes": shapes, "obstacles": found["obstacles"], "figures": found["figures"],
                   "area": found["area"], "delta": found["delta"], "background": found["background"]}),
        );
        // Pinned to the page: they ride along when it scrolls, and stay until
        // the lesson ends or Maven clears them.
        let _ = state.native().call("track", json!({"on": true, "anchors": pins}), 600).await;
    }
    Ok(json!({"drawn": drawn, "missed": missed}))
}

#[tauri::command]
async fn clear_annotations(app: AppHandle) {
    clear_annotations_inner(&app).await;
}

#[derive(Deserialize)]
struct KeepArgs {
    term: String,
    transcript: Vec<String>,
    script: String,
    png: Option<String>,
    as_example: bool,
    /// A board kept at the end of a lesson: its picture also goes to ~/Downloads
    /// (the path returned is that picture's), named after the board's number.
    #[serde(default)]
    downloads: Option<String>,
}

#[tauri::command]
async fn keep(state: tauri::State<'_, AppState>, args: KeepArgs) -> Result<String, String> {
    use base64::Engine;
    let session = state.session.lock().clone();
    let (title, location) = session.as_ref().map(|s| (s.title.clone(), s.location.clone())).unwrap_or_default();
    let spoken = args.transcript.join("\n\n");

    let meta = lesson::utility(
        &state,
        "utility",
        "Return ONLY JSON: {\"summary\": \"one line, under 20 words\", \"tags\": [\"2-4 lowercase topic tags\"]}",
        &format!("TERM: {}\nDOCUMENT: {}\nLESSON:\n{}", args.term, title, spoken),
    )
    .await
    .ok()
    .and_then(|t| lesson::first_json(&t));
    let summary = meta
        .as_ref()
        .and_then(|m| m["summary"].as_str().map(String::from))
        .unwrap_or_else(|| args.transcript.first().cloned().unwrap_or_default());
    let tags: Vec<String> = meta
        .as_ref()
        .and_then(|m| m["tags"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|t| t.as_str().map(String::from))
        .collect();

    let settings = state.settings.read().clone();
    let dir = store::notes_dir(&settings);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // A term with no letters or digits (empty, or only symbols) still gets a readable name.
    let term = if args.term.trim().is_empty() { "Kept note".to_string() } else { args.term.trim().to_string() };
    let topic = match store::slug(&term) {
        s if s.is_empty() => "note".to_string(),
        s => s,
    };
    let mut base = format!("{}-{}", store::today(), topic);
    let mut n = 2;
    while dir.join(format!("{base}.md")).exists() {
        base = format!("{}-{}-{n}", store::today(), topic);
        n += 1;
    }
    let mut md = format!("# {}\n\n", term);
    md.push_str(&format!("*Kept {}*", store::today()));
    if !title.is_empty() {
        md.push_str(&format!(" · from **{}**", title));
    }
    if !location.is_empty() {
        md.push_str(&format!(" · {}", location));
    }
    md.push_str(&format!("\n\n> {}\n\n", summary));
    if !tags.is_empty() {
        md.push_str(&format!("Tags: {}\n\n", tags.iter().map(|t| format!("#{}", t.replace(' ', "-"))).collect::<Vec<_>>().join(" ")));
    }
    let mut in_downloads: Option<std::path::PathBuf> = None;
    if let Some(png) = args.png.as_ref().and_then(|p| p.split(',').nth(1).map(String::from)) {
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(png) {
            let name = format!("{base}-board.png");
            if std::fs::write(dir.join(&name), &bytes).is_ok() {
                md.push_str(&format!("![board]({name})\n\n"));
            }
            if let (Some(which), Some(dl)) = (args.downloads.as_deref(), dirs::download_dir().or_else(|| dirs::home_dir().map(|h| h.join("Downloads")))) {
                let _ = std::fs::create_dir_all(&dl);
                let stem = format!("Maven {} - {}", topic, which.trim());
                let mut file = dl.join(format!("{stem}.png"));
                let mut k = 2;
                while file.exists() {
                    file = dl.join(format!("{stem} ({k}).png"));
                    k += 1;
                }
                if std::fs::write(&file, &bytes).is_ok() {
                    in_downloads = Some(file);
                }
            }
        }
    }
    md.push_str("## Transcript\n\n");
    md.push_str(&spoken);
    md.push_str("\n\n<details><summary>Lesson script</summary>\n\n```json\n");
    md.push_str(args.script.trim());
    md.push_str("\n```\n</details>\n");
    let path = dir.join(format!("{base}.md"));
    std::fs::write(&path, md).map_err(|e| e.to_string())?;

    store::add_knowledge(&store::KnownTerm { term: args.term.clone(), date: store::today(), summary, tags })
        .map_err(|e| e.to_string())?;

    if args.as_example {
        // Keep at most 3 examples: a new favourite replaces the oldest.
        let current = store::read("examples.md");
        let mut parts: Vec<String> = current.split("\n## Example").map(String::from).collect();
        let header = parts.remove(0);
        parts.push(format!(": \"{}\" ({})\n{}\n", args.term, if title.is_empty() { "kept lesson" } else { &title }, args.script.trim()));
        while parts.len() > 3 {
            parts.remove(0);
        }
        let body = format!("{}{}", header.trim_end(), parts.iter().map(|p| format!("\n\n## Example{}", p.trim_end())).collect::<String>());
        std::fs::write(store::path("examples.md"), body + "\n").map_err(|e| e.to_string())?;
    }
    Ok(in_downloads.unwrap_or(path).to_string_lossy().into())
}

#[tauri::command]
fn get_settings(state: tauri::State<AppState>) -> store::Settings {
    state.settings.read().clone()
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: store::Settings) -> Result<(), String> {
    let state = app.state::<AppState>();
    let old = state.settings.read().clone();
    if old.hotkey != settings.hotkey {
        register_hotkey(&app, &settings.hotkey)?;
    }
    if old.launch_at_login != settings.launch_at_login {
        let al = app.autolaunch();
        let _ = if settings.launch_at_login { al.enable() } else { al.disable() };
    }
    store::save_settings(&settings).map_err(|e| e.to_string())?;
    *state.settings.write() = settings.clone();
    voicewords::push(&state, ""); // pronunciations are vocabulary too
    let _ = app.emit("settings:changed", settings);
    Ok(())
}

#[tauri::command]
fn get_models() -> store::ModelsConfig {
    store::load_models()
}

#[tauri::command]
fn key_status(state: tauri::State<AppState>) -> HashMap<String, bool> {
    store::PROVIDERS.iter().map(|p| (p.to_string(), state.key(p).is_some())).collect()
}

#[tauri::command]
fn set_key(state: tauri::State<AppState>, provider: String, key: String) -> Result<String, String> {
    // A key pasted into the wrong row is saved where it belongs (sk-or-… is OpenRouter, etc.).
    let provider = store::provider_for_key(&key).map(String::from).unwrap_or(provider);
    store::set_key(&provider, &key).map_err(|e| e.to_string())?;
    state.keys.lock().remove(&provider);
    Ok(provider)
}

/// One tiny real call with the saved key, so a bad key shows up here and not mid-lesson.
#[tauri::command]
async fn test_key(state: tauri::State<'_, AppState>, provider: String) -> Result<String, String> {
    let Some(api_key) = state.key(&provider) else { return Err("No key saved.".into()) };
    let cfg = store::load_models();
    let quick = state.settings.read().routing.quick.clone();
    let mut models: Vec<(&String, &store::ModelDef)> = cfg.models.iter().filter(|(_, m)| m.provider == provider).collect();
    models.sort_by(|a, b| (a.1.input + a.1.output).partial_cmp(&(b.1.input + b.1.output)).unwrap());
    let Some((_, model)) = models
        .iter()
        .find(|(k, m)| **k == quick || m.same_as.as_deref() == Some(quick.as_str()))
        .or(models.first())
        .copied()
    else {
        return Err("No models for this provider in models.json.".into());
    };
    let req = llm::Req {
        system: vec![llm::part("Reply with the single word: ready", false)],
        messages: vec![llm::Msg { role: "user", parts: vec![llm::part("Ping", false)] }],
        max_tokens: 16,
        web: false,
    };
    let t0 = Instant::now();
    let mut reply = String::new();
    llm::stream(&cfg, model, &api_key, &req, |t| reply.push_str(t)).await.map_err(|e| e.to_string())?;
    Ok(format!("Works: {} answered in {} ms.", model.label, t0.elapsed().as_millis()))
}

#[tauri::command]
fn spend_status(state: tauri::State<AppState>) -> Value {
    let cap = state.settings.read().monthly_cap;
    let spend = store::month_spend();
    json!({"spend": spend, "cap": cap, "downgrade": cap > 0.0 && spend >= 0.9 * cap, "stopped": cap > 0.0 && spend >= cap})
}

/// The board asks for more room instead of zooming its drawing out.
#[tauri::command]
fn grow_board(app: AppHandle, width: f64, height: f64) {
    if let Some(b) = app.get_webview_window("board") {
        island::grow_window(&b, width, height);
    }
}

#[tauri::command]
fn island_panel(width: f64, height: f64) {
    island::set_panel(width, height);
}

#[tauri::command]
fn island_closed(width: f64) {
    island::set_closed_width(width);
}

/// The cue when the listening globe appears: one short, soft, rising tone
/// (a quiet "blip", not a bell), made once and kept in the temp folder.
#[tauri::command]
fn orb_sound(state: tauri::State<'_, AppState>) {
    if state.settings.read().quiet {
        return;
    }
    let path = std::env::temp_dir().join("maven-orb-v2.wav");
    if !path.exists() {
        let _ = std::fs::write(&path, orb_wav());
    }
    platform::Os::play_cue(&path, 0.35);
}

fn orb_wav() -> Vec<u8> {
    use std::f64::consts::PI;
    const SR: u32 = 44_100;
    let n = (SR as f64 * 0.32) as usize;
    let mut buf = vec![0f64; n];
    let mut phase = 0f64;
    for (i, v) in buf.iter_mut().enumerate() {
        let t = i as f64 / SR as f64;
        // the pitch glides up a fifth in the first 70 ms, then holds
        let f = 520.0 * (1.5f64).powf((t / 0.07).min(1.0));
        phase += 2.0 * PI * f / SR as f64;
        let env = (t / 0.006).min(1.0) * (-t / 0.075).exp();
        *v = env * (phase.sin() + 0.12 * (2.0 * phase).sin());
        // a soft low body under it
        *v += 0.25 * (t / 0.004).min(1.0) * (-t / 0.03).exp() * (2.0 * PI * 260.0 * t).sin();
    }
    let peak = buf.iter().fold(0f64, |m, v| m.max(v.abs())).max(1e-6);
    let mut out = Vec::with_capacity(44 + n * 2);
    let data_len = (n * 2) as u32;
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_len).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes()); // PCM
    out.extend_from_slice(&1u16.to_le_bytes()); // mono
    out.extend_from_slice(&SR.to_le_bytes());
    out.extend_from_slice(&(SR * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_len.to_le_bytes());
    for v in buf {
        let x = (v / peak * 0.5 * i16::MAX as f64) as i16;
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

#[tauri::command]
fn island_info() -> island::Notch {
    island::info()
}

#[tauri::command]
fn island_collapse(app: AppHandle) {
    island::collapse(&app);
}

#[tauri::command]
fn usage_rows() -> Vec<store::UsageRow> {
    store::usage_rows()
}

#[tauri::command]
async fn benchmark(state: tauri::State<'_, AppState>) -> Result<Vec<Value>, String> {
    let cfg = store::load_models();
    let mut out = vec![];
    for (key_name, model) in cfg.models.iter() {
        let Some(api_key) = state.key(&model.provider) else { continue };
        let mut ttfts = vec![];
        let mut totals = vec![];
        let mut err = None;
        for _ in 0..3 {
            let t0 = Instant::now();
            let mut first: Option<u128> = None;
            let req = llm::Req {
                system: vec![llm::part("You are a tutor. Reply with one short spoken sentence.", false)],
                messages: vec![llm::Msg { role: "user", parts: vec![llm::part("Explain what a TCP handshake is.", false)] }],
                max_tokens: 60,
                web: false,
            };
            match llm::stream(&cfg, model, &api_key, &req, |_| {
                if first.is_none() {
                    first = Some(t0.elapsed().as_millis());
                }
            })
            .await
            {
                Ok(u) => {
                    ttfts.push(first.unwrap_or(0) as u64);
                    totals.push(t0.elapsed().as_millis() as u64);
                    store::log_usage(&store::UsageRow {
                        ts: chrono::Utc::now().to_rfc3339(),
                        mode: "benchmark".into(),
                        model: key_name.clone(),
                        input: u.input,
                        output: u.output,
                        cache_read: u.cache_read,
                        cache_write: u.cache_write,
                        cost: llm::cost(model, &u, false),
                        ttft_ms: first.unwrap_or(0) as u64,
                        total_ms: t0.elapsed().as_millis() as u64,
                        ..Default::default()
                    });
                }
                Err(e) => {
                    err = Some(e.to_string());
                    break;
                }
            }
        }
        let med = |v: &mut Vec<u64>| {
            v.sort();
            v.get(v.len() / 2).copied()
        };
        out.push(json!({"key": key_name, "label": model.label, "ttft_ms": med(&mut ttfts), "total_ms": med(&mut totals), "error": err}));
    }
    Ok(out)
}

/// Your own scene objects (~/Maven/objects/*.json) for the board to add to its library.
#[tauri::command]
fn list_objects() -> std::collections::BTreeMap<String, String> {
    store::objects()
}

#[tauri::command]
fn read_file(name: String) -> Result<String, String> {
    if !["me.md", "examples.md", "knowledge.jsonl"].contains(&name.as_str()) {
        return Err("not allowed".into());
    }
    Ok(store::read(&name))
}

#[tauri::command]
fn write_file(name: String, body: String) -> Result<(), String> {
    if !["me.md", "examples.md"].contains(&name.as_str()) {
        return Err("not allowed".into());
    }
    std::fs::write(store::path(&name), body).map_err(|e| e.to_string())
}

#[tauri::command]
fn open_path(which: String, state: tauri::State<AppState>) {
    let p = match which.as_str() {
        "notes" => store::notes_dir(&state.settings.read()),
        "models" => store::path("models.json"),
        "prompts" => store::path("prompts"),
        "extension" => store::path("extension"),
        "extension-firefox" => store::path("extension-firefox"),
        "voice-words" => store::path("voice-words.txt"),
        _ => store::root(),
    };
    platform::open(p);
}

#[tauri::command]
fn open_url(url: String) {
    if url.starts_with("https://") || url.starts_with("x-apple.systempreferences:") {
        platform::open(url);
    }
}

/// A real picture (Wikipedia / Wikimedia Commons) for a board "image" item.
#[tauri::command]
async fn find_picture(query: String) -> Option<pictures::Picture> {
    pictures::find(&query).await
}

#[tauri::command]
fn open_settings_cmd(app: AppHandle, tab: Option<String>) {
    open_settings(&app, tab.as_deref());
}

// ---------------------------------------------------------------- notes library

fn notes_root(state: &AppState) -> std::path::PathBuf {
    store::notes_dir(&state.settings.read())
}

/// The notes library window (one), opened on a page when `path` is given.
fn open_notes(app: &AppHandle, path: Option<&str>) {
    if let Some(w) = app.get_webview_window("notes") {
        if let Some(p) = path {
            let _ = w.emit("notes:open", json!({"path": p}));
        }
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let hash = path.map(|p| format!("#{}", p.replace('%', "%25").replace(' ', "%20").replace('#', "%23"))).unwrap_or_default();
    let mut b = WebviewWindowBuilder::new(app, "notes", WebviewUrl::App(format!("notes.html{hash}").into()))
        .title("Maven Notes")
        .inner_size(1180.0, 780.0)
        .min_inner_size(760.0, 520.0)
        // Pages and folders are dragged with HTML5 drag and drop, which the native file-drop handler would swallow on Windows.
        .disable_drag_drop_handler();
    #[cfg(target_os = "macos")]
    {
        b = b.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
    }
    if let Ok(w) = b.build() {
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn notes_open(app: AppHandle, path: Option<String>) {
    open_notes(&app, path.as_deref());
}

#[tauri::command]
fn notes_list(state: tauri::State<AppState>) -> Value {
    notes::list(&notes_root(&state))
}

#[tauri::command]
fn notes_read(state: tauri::State<AppState>, path: String) -> Result<String, String> {
    std::fs::read_to_string(notes::inside(&notes_root(&state), &path)?).map_err(|e| e.to_string())
}

/// A picture in the library (a board thumbnail, an image a page shows) as a data URL.
#[tauri::command]
fn notes_image(state: tauri::State<AppState>, path: String) -> Result<String, String> {
    use base64::Engine;
    let p = notes::inside(&notes_root(&state), &path)?;
    let mime = match p.extension().map(|e| e.to_string_lossy().to_lowercase()).as_deref() {
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("gif") => "image/gif",
        Some("webp") => "image/webp",
        Some("svg") => "image/svg+xml",
        _ => "image/png",
    };
    let bytes = std::fs::read(p).map_err(|e| e.to_string())?;
    Ok(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(bytes)))
}

#[tauri::command]
fn notes_write(app: AppHandle, state: tauri::State<AppState>, path: String, content: String) -> Result<(), String> {
    notes::write_atomic(&notes::inside(&notes_root(&state), &path)?, content.as_bytes())?;
    let _ = app.emit_to("board", "notes:changed", json!({"path": path}));
    Ok(())
}

/// A lesson as it was taught, saved as a revision page (no model is called).
#[tauri::command]
fn notes_save_lesson(app: AppHandle, state: tauri::State<AppState>, page: Value, at: Option<String>, png: Option<String>) -> Result<String, String> {
    use base64::Engine;
    let bytes = png.as_deref().and_then(|p| p.split(',').nth(1)).and_then(|b| base64::engine::general_purpose::STANDARD.decode(b).ok());
    let path = notes::save_lesson(&notes_root(&state), &page, at.as_deref(), bytes.as_deref())?;
    let _ = app.emit_to("notes", "notes:changed", json!({"path": path}));
    Ok(path)
}

#[tauri::command]
fn notes_rename(app: AppHandle, state: tauri::State<AppState>, from: String, to: String) -> Result<String, String> {
    let r = notes::rename(&notes_root(&state), &from, &to)?;
    let _ = app.emit("notes:moved", json!({"from": from, "to": r}));
    Ok(r)
}

#[tauri::command]
fn notes_trash(state: tauri::State<AppState>, path: String) -> Result<(), String> {
    notes::trash(&notes_root(&state), &path)
}

#[tauri::command]
fn notes_new_folder(state: tauri::State<AppState>, parent: String, name: String) -> Result<String, String> {
    notes::new_folder(&notes_root(&state), &parent, &name)
}

#[tauri::command]
fn notes_new_page(state: tauri::State<AppState>, parent: String, title: String) -> Result<String, String> {
    notes::new_page(&notes_root(&state), &parent, &title)
}

/// Show a page or folder in Finder.
#[tauri::command]
fn notes_reveal(state: tauri::State<AppState>, path: String) -> Result<(), String> {
    let p = notes::inside(&notes_root(&state), &path)?;
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(&p).spawn();
    #[cfg(not(target_os = "macos"))]
    let _ = std::process::Command::new(if cfg!(windows) { "explorer" } else { "xdg-open" }).arg(p.parent().unwrap_or(&p)).spawn();
    Ok(())
}

#[tauri::command]
fn ext_status(state: tauri::State<AppState>) -> bool {
    state.ext.connected()
}

#[derive(Deserialize)]
struct Qa {
    q: String,
    a: String,
}

#[tauri::command]
async fn interview_draft(state: tauri::State<'_, AppState>, answers: Vec<Qa>) -> Result<Vec<Value>, String> {
    let transcript = answers.iter().map(|x| format!("Q: {}\nA: {}", x.q, x.a)).collect::<Vec<_>>().join("\n\n");
    let out = lesson::utility(
        &state,
        "utility",
        "You draft a learner profile file (me.md) for a voice tutor, using ONLY what the learner said in the interview. \
         Never add facts they didn't state. Write short bullet-style lines like 'CSE student at RUET (Bangladesh).' or \
         'Start with the plain meaning in one sentence.' Return ONLY JSON: \
         {\"lines\": [{\"section\": \"About me\" | \"How to explain things to me\", \"text\": \"...\"}]} with 6-14 lines.",
        &transcript,
    )
    .await
    .map_err(|e| e.to_string())?;
    let v = lesson::first_json(&out).ok_or("The model did not return a profile draft. Try again.")?;
    Ok(v["lines"].as_array().cloned().unwrap_or_default())
}

#[derive(Deserialize)]
struct ProfileLine {
    section: String,
    text: String,
}

#[tauri::command]
fn save_profile(app: AppHandle, lines: Vec<ProfileLine>) -> Result<(), String> {
    let mut about = vec![];
    let mut how = vec![];
    for l in lines {
        if l.text.trim().is_empty() {
            continue;
        }
        if l.section.to_lowercase().contains("explain") {
            how.push(format!("- {}", l.text.trim()));
        } else {
            about.push(format!("- {}", l.text.trim()));
        }
    }
    let body = format!("# About me\n{}\n\n# How to explain things to me\n{}\n", about.join("\n"), how.join("\n"));
    std::fs::write(store::path("me.md"), body).map_err(|e| e.to_string())?;
    let state = app.state::<AppState>();
    let mut s = state.settings.read().clone();
    s.onboarded = true;
    save_settings(app.clone(), s)
}

#[tauri::command]
fn use_sample_profile(app: AppHandle) -> Result<(), String> {
    if store::read("me.md").trim().is_empty() {
        std::fs::write(store::path("me.md"), store::sample_profile()).map_err(|e| e.to_string())?;
    }
    let state = app.state::<AppState>();
    let mut s = state.settings.read().clone();
    s.onboarded = true;
    save_settings(app.clone(), s)
}

#[tauri::command]
async fn learning_check(app: AppHandle) -> Result<Option<String>, String> {
    let state = app.state::<AppState>();
    let today = store::today();
    if state.settings.read().last_learning_question == today || state.lessons_today.load(Ordering::Relaxed) < 3 {
        return Ok(None);
    }
    let mut s = state.settings.read().clone();
    s.last_learning_question = today;
    save_settings(app.clone(), s)?;
    let recent: Vec<String> = state.session_terms.lock().iter().rev().take(12).cloned().collect();
    let kept: Vec<String> = store::knowledge().iter().rev().take(10).map(|k| k.term.clone()).collect();
    let out = lesson::utility(
        &state,
        "utility",
        "You help a voice tutor personalise itself. From the topics a learner looked up, ask ONE short question \
         (max 20 words) whose answer would improve future explanations, e.g. \"You've looked up five networking terms \
         this week. Are you taking a networks course?\" Don't ask about anything the profile already answers. \
         Return ONLY JSON {\"question\": \"...\"}, or {\"question\": null} if nothing is worth asking.",
        &format!("PROFILE:\n{}\n\nLOOKED UP TODAY: {}\nKEPT RECENTLY: {}", store::read("me.md"), recent.join("; "), kept.join("; ")),
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(lesson::first_json(&out).and_then(|v| v["question"].as_str().map(String::from)))
}

#[tauri::command]
async fn propose_line(state: tauri::State<'_, AppState>, question: String, answer: String) -> Result<Value, String> {
    let out = lesson::utility(
        &state,
        "utility",
        "Turn the learner's answer into ONE short profile line for their me.md, using only what they said. \
         Return ONLY JSON {\"section\": \"About me\" | \"How to explain things to me\", \"text\": \"...\"}.",
        &format!("Q: {question}\nA: {answer}"),
    )
    .await
    .map_err(|e| e.to_string())?;
    lesson::first_json(&out).ok_or_else(|| "no line proposed".into())
}

#[tauri::command]
fn append_profile_line(section: String, text: String) -> Result<(), String> {
    let mut body = store::read("me.md");
    if body.trim().is_empty() {
        body = "# About me\n\n# How to explain things to me\n".into();
    }
    let line = format!("- {} (added {})", text.trim(), store::today());
    let heading = if section.to_lowercase().contains("explain") { "# How to explain things to me" } else { "# About me" };
    let new = if let Some(pos) = body.find(heading) {
        let after = pos + heading.len();
        let rest = &body[after..];
        let end = rest.find("\n# ").map(|i| after + i).unwrap_or(body.len());
        let (a, b) = body.split_at(end);
        format!("{}\n{}{}", a.trim_end(), line, if b.is_empty() { "\n".to_string() } else { format!("\n{b}") })
    } else {
        format!("{}\n\n{}\n{}\n", body.trim_end(), heading, line)
    };
    std::fs::write(store::path("me.md"), new).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- app

pub fn run() {
    // `Maven --live-test [report.json]`: a few real lessons, no windows, then exit.
    let args: Vec<String> = std::env::args().collect();
    if let Some(i) = args.iter().position(|a| a == "--live-test") {
        let out = args.get(i + 1).cloned().unwrap_or_else(|| store::path("logs/live-test.json").to_string_lossy().into_owned());
        std::process::exit(selftest::run(&out));
    }
    // `Maven --chat-test [report.json]`: how fast small talk is answered.
    if let Some(i) = args.iter().position(|a| a == "--chat-test") {
        let out = args.get(i + 1).cloned().unwrap_or_else(|| store::path("logs/chat-test.json").to_string_lossy().into_owned());
        std::process::exit(selftest::chat_run(&out));
    }
    // `Maven --eval <questions.json> [out-dir]`: the lesson eval (see evals.rs).
    if let Some(i) = args.iter().position(|a| a == "--eval") {
        let questions = args.get(i + 1).cloned().unwrap_or_default();
        let out = args.get(i + 2).cloned().unwrap_or_else(|| store::path("evals/latest").to_string_lossy().into_owned());
        std::process::exit(evals::run(&questions, &out));
    }
    store::ensure().expect("cannot create ~/Maven");
    let settings = store::load_settings();

    tauri::Builder::default()
        // Wires between boards follow the windows when they move or grow.
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_)) {
                let l = window.label();
                if l == "board" || l.starts_with("sheet-") {
                    sheets::on_moved(window.app_handle());
                }
            }
        })
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if *shortcut == esc_shortcut() {
                        if event.state == ShortcutState::Pressed {
                            if CUT_IN.load(Ordering::SeqCst) {
                                // Esc while cutting into a lesson calls off the question, not the lesson.
                                let app = app.clone();
                                tauri::async_runtime::spawn(async move { cancel_cut_in(&app).await });
                            } else {
                                let _ = app.emit_to("board", "board:esc", ());
                            }
                        }
                        return;
                    }
                    #[cfg(not(target_os = "macos"))]
                    if *shortcut == chord_shortcut() {
                        if event.state == ShortcutState::Released {
                            key_up(app);
                        } else {
                            on_chord(app, 0);
                        }
                        return;
                    }
                    // Hold the hotkey to talk for as long as it's down; let go to send.
                    if event.state == ShortcutState::Released {
                        key_up(app);
                        return;
                    }
                    key_down(0);
                    let app = app.clone();
                    tauri::async_runtime::spawn(on_hotkey(app));
                })
                .build(),
        )
        .manage(AppState {
            native: Default::default(),
            ext: Arc::new(ext::Ext::default()),
            session: Default::default(),
            buffer: Default::default(),
            settings: parking_lot::RwLock::new(settings.clone()),
            keys: Default::default(),
            lesson_task: Default::default(),
            aside_task: Default::default(),
            capturing: AtomicBool::new(false),
            screen: Default::default(),
            annot_gen: AtomicU64::new(0),
            lessons_today: AtomicU32::new(0),
            session_terms: Default::default(),
            hotkey: Default::default(),
            lasso: Default::default(),
        })
        .invoke_handler(tauri::generate_handler![
            start_lesson, ask_anew, cancel_lesson, close_board, focus_board, reveal_board, open_sheet, grow_sheet, close_sheet, close_sheet_label, lesson_live, close_sheets, set_wires, hide_main_board, native_call, annotate,
            clear_annotations, keep, get_settings, save_settings, get_models, key_status, set_key,
            spend_status, usage_rows, benchmark, read_file, write_file, list_objects, open_path, open_url, find_picture,
            open_settings_cmd, ext_status, interview_draft, save_profile, use_sample_profile,
            learning_check, propose_line, append_profile_line, start_interview, test_key,
            grow_board, notes_open, notes_list, notes_read, notes_image, notes_write, notes_save_lesson, notes_rename, notes_trash, notes_new_folder, notes_new_page, notes_reveal, island_panel, island_closed, island_collapse, island_info, orb_sound, lasso_done, lasso_cancel, lasso_log
        ])
        .setup(move |app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory); // menu-bar app, no Dock icon

            eprintln!("[maven] starting on {}", platform::Os::NAME);
            let handle = app.handle().clone();
            let h2 = handle.clone();
            let native = tauri::async_runtime::block_on(async move {
                Native::spawn(move |ev| {
                    turns::on_native(&ev);
                    if ev["event"] == "lasso_ptr" {
                        match ev["kind"].as_str() {
                            Some("down") => ASSIST_DRAWING.store(true, Ordering::SeqCst),
                            Some("cancel") => ASSIST_DRAWING.store(false, Ordering::SeqCst),
                            Some("up") => {
                                // A real circle calls lasso_done right away (which marks
                                // "capturing"); a tap doesn't, so stop waiting for one.
                                let h4 = h2.clone();
                                tauri::async_runtime::spawn(async move {
                                    tokio::time::sleep(Duration::from_millis(700)).await;
                                    if !h4.state::<AppState>().capturing.load(Ordering::SeqCst) {
                                        ASSIST_DRAWING.store(false, Ordering::SeqCst);
                                    }
                                });
                            }
                            _ => {}
                        }
                        let st = h2.state::<AppState>();
                        let label = st.lasso.lock().as_ref().map(|(_, l)| l.clone());
                        if let Some(l) = label {
                            let _ = h2.emit_to(l.as_str(), "lasso:ptr", ev);
                        }
                    } else if ev["event"] == "chord_up" {
                        key_up(&h2);
                    } else if ev["event"] == "chord" {
                        // The helper reports it after a quarter second held; held, it is also push to talk.
                        on_chord(&h2, 250);
                    } else if ev["event"] == "listen_partial" {
                        let mine = ev["sid"].as_str() == Some(LISTEN_SID.lock().as_str());
                        if mine {
                            *LISTEN_TEXT.lock() = ev["text"].as_str().unwrap_or("").to_string();
                            read_at_pause(&h2);
                        }
                        if mine && ev["text"].as_str().is_some_and(|t| !is_filler(t)) {
                            ASSIST_HEARD.store(true, Ordering::SeqCst);
                        }
                        let _ = h2.emit("native", ev);
                    } else if ev["event"] == "listen_end" {
                        let mine = ev["sid"].as_str() == Some(LISTEN_SID.lock().as_str());
                        if let Some(tx) = if mine { LISTEN_TX.lock().take() } else { None } {
                            let _ = tx.send((ev["text"].as_str().unwrap_or("").to_string(), ev["reason"].as_str().unwrap_or("").to_string()));
                        }
                        let _ = h2.emit("native", ev);
                    } else if ev["event"] == "track" {
                        // Where the page is now: marks move with it (or hide while it can't be followed).
                        let _ = h2.emit("overlay:track", ev);
                    } else if ev["event"] == "trackMarks" {
                        // A read after scrolling found marks moved, gone or back.
                        let _ = h2.emit("overlay:marks", ev);
                    } else if ev["event"] == "scroll" || ev["event"] == "pageReset" {
                        // Scrolled where the page can't be followed, or another page was
                        // read: marks would point at the wrong thing now.
                        let h3 = h2.clone();
                        tauri::async_runtime::spawn(async move { clear_annotations_inner(&h3).await });
                    } else {
                        if ev["event"] == "speech_end" {
                            *SPEECH_DONE.lock() = ev["uid"].as_str().unwrap_or("").to_string();
                        }
                        let _ = h2.emit("native", ev);
                    }
                })
            })?;
            let state = handle.state::<AppState>();
            let _ = state.native.set(native.clone());
            voicewords::push(&state, "");
            // Load the natural voice in the background so the first lesson doesn't wait for it.
            if tts::resolve(&state.settings.read().voice).is_some() {
                tts::warm(&native);
            }
            let ext = state.ext.clone();
            tauri::async_runtime::block_on(async move { ext.start() });

            create_windows(&handle)?;
            if let Err(e) = island::create(&handle) {
                eprintln!("[maven] notch island unavailable: {e}");
            }

            if let Err(e) = register_hotkey(&handle, &settings.hotkey) {
                eprintln!("[maven] {e}; falling back to Ctrl+Alt+Space");
                let _ = register_hotkey(&handle, "Control+Alt+Space");
            }
            #[cfg(not(target_os = "macos"))]
            if let Err(e) = handle.global_shortcut().register(chord_shortcut()) {
                eprintln!("[maven] chord shortcut unavailable: {e}");
            }

            // Tray / menu bar.
            #[cfg(target_os = "macos")]
            let hk = settings.hotkey.replace("Alt", "⌥").replace("Control", "⌃").replace("Shift", "⇧").replace("Super", "⌘").replace("+", "");
            #[cfg(not(target_os = "macos"))]
            let hk = settings.hotkey.replace("Control", "Ctrl").replace("+", " + ");
            let explain = MenuItem::with_id(app, "about", format!("Maven: {} to circle, {hk} for selected text", platform::Os::CHORD_LABEL), false, None::<&str>)?;
            let spend = MenuItem::with_id(app, "spend", format!("This month: ${:.2} of ${:.2}", store::month_spend(), settings.monthly_cap), false, None::<&str>)?;
            let settings_i = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
            let interview = MenuItem::with_id(app, "interview", "Run onboarding interview", true, None::<&str>)?;
            let notes_i = MenuItem::with_id(app, "notes", "Notes library…", true, Some("CmdOrCtrl+Shift+N"))?;
            let folder = MenuItem::with_id(app, "folder", "Open ~/Maven folder", true, None::<&str>)?;
            let perms = MenuItem::with_id(app, "perms", "Check permissions…", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Maven", true, Some("CmdOrCtrl+Q"))?;
            let sep = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let menu = Menu::with_items(app, &[&explain, &spend, &sep, &notes_i, &settings_i, &interview, &perms, &folder, &sep2, &quit])?;
            let spend_item = spend.clone();
            TrayIconBuilder::with_id("maven")
                .icon(tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?)
                .icon_as_template(true)
                .tooltip("Maven")
                .menu(&menu)
                .on_menu_event(move |app, ev| match ev.id().as_ref() {
                    "settings" => open_settings(app, None),
                    "notes" => open_notes(app, None),
                    "perms" => open_settings(app, Some("setup")),
                    "interview" => start_interview(app.clone()),
                    "folder" => {
                        platform::open(store::root());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // Background chores: keep the provider connection warm, refresh the
            // spend line, forget reading buffers after 30 minutes away.
            let h = handle.clone();
            tauri::async_runtime::spawn(async move {
                let mut tick: u64 = 0;
                loop {
                    let state = h.state::<AppState>();
                    lesson::prune_buffer(&state);
                    let cap = state.settings.read().monthly_cap;
                    let _ = spend_item.set_text(format!("This month: ${:.2} of ${:.2}", store::month_spend(), cap));
                    if tick % 4 == 0 {
                        let cfg = store::load_models();
                        let quick = state.settings.read().routing.quick.clone();
                        if let Some(m) = cfg.models.get(&quick) {
                            if let Some(k) = state.key(&m.provider) {
                                llm::warm(&cfg, &m.provider, &k).await;
                            }
                        }
                    }
                    tick += 1;
                    tokio::time::sleep(Duration::from_secs(60)).await;
                }
            });

            // First launch: open setup (keys, permissions) and the interview.
            if !settings.onboarded {
                open_settings(&handle, Some("setup"));
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Maven")
        .run(|_app, event| {
            // Menu-bar app: closing Settings must not quit MAVEN.
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                if code.is_none() {
                    api.prevent_exit();
                }
            }
        });
}

#[cfg(test)]
mod hold_tests {
    use super::*;

    #[test]
    fn tap_or_hold() {
        // a quick tap, nothing said: keep listening hands-free
        assert!(is_tap(0, ""));
        assert!(is_tap(200, "um"));
        assert!(is_tap(TAP_MS - 1, "  "));
        // held long enough, or already talking: letting go sends it
        assert!(!is_tap(TAP_MS, ""));
        assert!(!is_tap(3000, ""));
        assert!(!is_tap(200, "just the second line"));
        assert!(!is_tap(5000, "why is the cookie sent"));
    }

    #[test]
    fn key_state_round_trip() {
        key_down(0);
        assert!(KEY_HELD.load(Ordering::SeqCst));
        assert!(KEY_DOWN_AT.lock().is_some());
        key_down(250); // the chord is reported a quarter second late
        let held = KEY_DOWN_AT.lock().unwrap().elapsed().as_millis();
        assert!(held >= 250, "{held}");
        KEY_HELD.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod assist_tests {
    use super::is_filler;

    #[test]
    fn filler_is_not_a_question() {
        for f in ["", "um", "Uh...", "hmm okay", "Thank you.", "hey Maven", "never mind"] {
            assert!(is_filler(f), "{f:?} should be ignored");
        }
        for q in ["photosynthesis?", "what is CSRF", "explain this", "how does HTTPS work"] {
            assert!(!is_filler(q), "{q:?} is a real question");
        }
    }
}

#[cfg(test)]
mod visualize_tests {
    use super::visualize_request;

    #[test]
    fn spots_visualize_requests() {
        assert_eq!(visualize_request("Visualize how TLS works").as_deref(), Some("how TLS works"));
        assert_eq!(visualize_request("visualise the OSI model").as_deref(), Some("the OSI model"));
        assert_eq!(visualize_request("draw a CSRF attack").as_deref(), Some("a CSRF attack"));
        assert_eq!(visualize_request("Show me this.").as_deref(), Some("this."));
        assert_eq!(visualize_request("visualize").as_deref(), Some(""));
        assert_eq!(visualize_request("what is drawing in CSS"), None);
        assert_eq!(visualize_request("drawbacks of JWT"), None);
    }
}
