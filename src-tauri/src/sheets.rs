//! Extra boards ("sheets"): when a lesson splits its picture into panels, each
//! panel gets its own small board window instead of crowding one board.
//!
//! Four sheet windows are created hidden at startup (like the main board), so
//! opening one is just placing and showing it. They are laid out in a row
//! beside the main board (or where it would be), wrapping to a new row when the
//! screen runs out. Wires between boards are drawn on the screen overlay and
//! follow the windows when they move or grow.

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const COUNT: usize = 6;
const SHEET_W: f64 = 440.0;
const SHEET_H: f64 = 400.0;

/// The main board is showing (not just placed invisibly).
pub static BOARD_SHOWN: AtomicBool = AtomicBool::new(false);
static OPEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
static WIRES: Mutex<Vec<Wire>> = Mutex::new(Vec::new());
static REFRESH_PENDING: AtomicBool = AtomicBool::new(false);

#[derive(Deserialize, Clone, Debug)]
pub struct Wire {
    pub from: String, // window label: "board" or "sheet-N"
    pub to: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub color: String,
}

pub fn create(app: &AppHandle, make_floating: fn(&WebviewWindow, isize)) -> tauri::Result<()> {
    for i in 0..COUNT {
        let w = WebviewWindowBuilder::new(app, format!("sheet-{i}"), WebviewUrl::App("sheet.html".into()))
            .title("Maven board")
            .inner_size(SHEET_W, SHEET_H)
            .min_inner_size(300.0, 240.0)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(true)
            .shadow(false)
            .focused(false)
            .visible(false)
            .build()?;
        make_floating(&w, 25);
    }
    Ok(())
}

/// Logical frame (x, y, w, h) of a window in global points.
fn frame(w: &WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let s = w.scale_factor().ok()?;
    let p = w.outer_position().ok()?;
    let z = w.outer_size().ok()?;
    Some((p.x as f64 / s, p.y as f64 / s, z.width as f64 / s, z.height as f64 / s))
}

/// Visible area of the monitor a window is on, in logical points.
fn screen_of(w: &WebviewWindow) -> Option<(f64, f64, f64, f64)> {
    let m = w.current_monitor().ok().flatten().or_else(|| w.primary_monitor().ok().flatten())?;
    let s = m.scale_factor();
    let (p, z) = (m.position(), m.size());
    // Leave the menu bar alone.
    Some((p.x as f64 / s, p.y as f64 / s + 34.0, z.width as f64 / s, z.height as f64 / s - 34.0))
}

/// One board is placed at a time: two boards opened in the same step used to
/// read the open list before either had joined it, and landed on top of each other.
static PLACING: Mutex<()> = Mutex::new(());

/// Show sheet `index` in a free spot. The screen is divided into a grid of
/// slots (3 across, 2 down); boards take free slots in reading order, so the
/// story flows left to right, top to bottom, spread over the whole screen and
/// clear of the main board and of each other.
pub fn open(app: &AppHandle, index: usize) {
    let _one_at_a_time = PLACING.lock();
    let label = format!("sheet-{index}");
    let Some(w) = app.get_webview_window(&label) else { return };
    let Some(board) = app.get_webview_window("board") else { return };
    let (sx, sy, sw, sh) = screen_of(&board).unwrap_or((0.0, 34.0, 1440.0, 860.0));

    let mut taken: Vec<(f64, f64, f64, f64)> = OPEN
        .lock()
        .iter()
        .filter(|l| **l != label)
        .filter_map(|l| app.get_webview_window(l))
        .filter_map(|x| frame(&x))
        .collect();
    if BOARD_SHOWN.load(Ordering::SeqCst) {
        if let Some(b) = frame(&board) {
            taken.push(b);
        }
    }
    let hits = |r: (f64, f64, f64, f64)| {
        taken.iter().any(|t| r.0 < t.0 + t.2 + 24.0 && r.0 + r.2 + 24.0 > t.0 && r.1 < t.1 + t.3 + 24.0 && r.1 + r.3 + 24.0 > t.1)
    };

    let (cols, rows) = (3usize, 2usize);
    let (cw, ch) = (sw / cols as f64, sh / rows as f64);
    let (bw, bh) = (SHEET_W.min(cw - 30.0).max(320.0), SHEET_H.min(ch - 24.0).max(260.0));
    let slot = |c: usize, r: usize| (sx + c as f64 * cw + (cw - bw) / 2.0, sy + r as f64 * ch + (ch - bh) / 2.0, bw, bh);
    let mut pick = None;
    'search: for r in 0..rows {
        for c in 0..cols {
            let cand = slot(c, r);
            if !hits(cand) {
                pick = Some(cand);
                break 'search;
            }
        }
    }
    // Everything taken (a crowded screen): cascade from the last free-ish slot.
    let (x, y, bw, bh) = pick.unwrap_or_else(|| {
        let k = OPEN.lock().len() as f64;
        (sx + 40.0 + k * 36.0, sy + 30.0 + k * 30.0, bw, bh)
    });

    let _ = w.set_size(LogicalSize::new(bw, bh));
    let _ = w.set_position(LogicalPosition::new(x, y));
    let _ = w.set_shadow(false);
    let _ = w.set_ignore_cursor_events(false);
    let _ = w.show();
    crate::order_front(&w);
    {
        let mut o = OPEN.lock();
        if !o.contains(&label) {
            o.push(label);
        }
    }
    let w2 = w.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(520)).await;
        let _ = w2.set_shadow(true);
    });
}

/// Hide only the main board (its ✕ while other boards are open); the lesson and
/// the other boards carry on.
pub fn hide_main(app: &AppHandle) {
    BOARD_SHOWN.store(false, Ordering::SeqCst);
    if let Some(b) = app.get_webview_window("board") {
        let _ = b.set_ignore_cursor_events(true);
        let _ = b.hide();
    }
    WIRES.lock().retain(|w| w.from != "board" && w.to != "board");
    refresh_wires(app, false);
}

pub fn any_open() -> bool {
    !OPEN.lock().is_empty()
}

pub fn close_one(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
        let _ = w.emit_to(label, "sheet:close", json!({"to": label}));
        let _ = w.hide();
    }
    // The main board forgets what was on it, so its window can be used again.
    let _ = app.emit_to("board", "board:sheet-closed", json!({"label": label}));
    OPEN.lock().retain(|l| l != label);
    WIRES.lock().retain(|w| w.from != label && w.to != label);
    refresh_wires(app, false);
    // Last board closed and the main board isn't showing: end the session.
    if OPEN.lock().is_empty() && !BOARD_SHOWN.load(Ordering::SeqCst) {
        let _ = app.emit_to("board", "board:esc", ());
    }
}

pub fn close_all(app: &AppHandle) {
    for i in 0..COUNT {
        let label = format!("sheet-{i}");
        if let Some(w) = app.get_webview_window(&label) {
            let _ = w.emit_to(label.as_str(), "sheet:close", json!({"to": label}));
            let _ = w.hide();
        }
    }
    OPEN.lock().clear();
    WIRES.lock().clear();
    refresh_wires(app, false);
}

pub fn set_wires(app: &AppHandle, wires: Vec<Wire>) {
    *WIRES.lock() = wires;
    refresh_wires(app, true);
}

pub fn has_wires() -> bool {
    !WIRES.lock().is_empty()
}

/// Send every wire's two window frames to the screen overlays to draw.
pub fn refresh_wires(app: &AppHandle, animate: bool) {
    let wires = WIRES.lock().clone();
    let mut out = vec![];
    for w in &wires {
        let visible = |l: &str| {
            app.get_webview_window(l)
                .filter(|x| x.is_visible().unwrap_or(false) && (l != "board" || BOARD_SHOWN.load(Ordering::SeqCst)))
                .and_then(|x| frame(&x))
        };
        let (Some(a), Some(b)) = (visible(&w.from), visible(&w.to)) else { continue };
        out.push(json!({
            "key": format!("{}>{}", w.from, w.to),
            "a": {"x": a.0, "y": a.1, "w": a.2, "h": a.3},
            "b": {"x": b.0, "y": b.1, "w": b.2, "h": b.3},
            "text": w.text, "color": w.color,
        }));
    }
    for (label, win) in app.webview_windows() {
        if label.starts_with("overlay-") {
            if !out.is_empty() {
                let _ = win.set_ignore_cursor_events(true);
                let _ = win.show();
            }
            let _ = win.emit_to(label.as_str(), "overlay:wires", json!({"wires": out, "animate": animate}));
        }
    }
}

/// A board moved or resized: redraw the wires, at most ~30 times a second
/// (also while dragging, so the wire follows the window).
pub fn on_moved(app: &AppHandle) {
    if !has_wires() || REFRESH_PENDING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(33)).await;
        REFRESH_PENDING.store(false, Ordering::SeqCst);
        refresh_wires(&app, false);
    });
}
