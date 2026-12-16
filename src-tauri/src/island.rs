//! The notch island: MAVEN's quick settings live in the MacBook camera notch.
//!
//! A transparent, borderless window sits over the notch at all times, above the
//! menu bar. While collapsed it ignores the mouse (clicks reach the menu bar
//! underneath). A light poll of the cursor position notices when the pointer
//! touches the notch; the window then starts taking the mouse and the web view
//! springs open, Dynamic Island style. Leaving the panel collapses it again.
//!
//! Without a notch (an external screen, or Windows) the island is a slim pill
//! at the top centre of the screen that opens the same way.
//!
//! The platform pieces (finding the notch, placing and growing windows) are in
//! platform/: Cocoa on macOS, Tauri window calls elsewhere.

use crate::platform::{self, Desktop, Os};
pub use crate::platform::Notch;
use parking_lot::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Island window size (points). The panel inside grows up to this.
pub const WIN_W: f64 = 760.0;
pub const WIN_H: f64 = 380.0;

/// Grow (never shrink) the board window to the given size in points, keeping
/// its top-left corner where it is unless that would push it off the screen.
/// Animated frame by frame, so the board doesn't snap to a new size.
pub fn grow_window(win: &WebviewWindow, width: f64, height: f64) {
    Os::grow_window(win, width, height)
}

// ---------------------------------------------------------------- hover tracking

static EXPANDED: AtomicBool = AtomicBool::new(false);
static NOTCH: Mutex<Option<Notch>> = Mutex::new(None);

pub fn info() -> Notch {
    NOTCH.lock().unwrap_or(Notch { has_notch: true, width: 200.0, height: 32.0, screen: Default::default() })
}
static GEN: AtomicU64 = AtomicU64::new(0);
/// Size of the open panel (points), reported by the web view.
static PANEL: Mutex<(f64, f64)> = Mutex::new((640.0, 300.0));
/// Width of the closed island (wider than the notch while a lesson is live).
static CLOSED_W: Mutex<f64> = Mutex::new(0.0);

pub fn set_panel(w: f64, h: f64) {
    *PANEL.lock() = (w, h);
}
pub fn set_closed_width(w: f64) {
    *CLOSED_W.lock() = w;
}

fn set_expanded(app: &AppHandle, win: &WebviewWindow, on: bool) {
    if EXPANDED.swap(on, Ordering::SeqCst) == on {
        return;
    }
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let _ = app.emit_to("island", "island:hover", on);
    if on {
        let _ = win.set_ignore_cursor_events(false);
    } else {
        // Let the collapse animation finish before clicks pass through again.
        let w = win.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(520)).await;
            if GEN.load(Ordering::SeqCst) == gen {
                let _ = w.set_ignore_cursor_events(true);
            }
        });
    }
}

pub fn collapse(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("island") {
        set_expanded(app, &w, false);
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let win = WebviewWindowBuilder::new(app, "island", WebviewUrl::App("island.html".into()))
        .title("Maven island")
        .inner_size(WIN_W, WIN_H)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .focused(false)
        .accept_first_mouse(true)
        .visible(false)
        .build()?;
    let _ = win.set_ignore_cursor_events(true);
    platform::make_floating(&win, 27); // above the menu bar (24) and the board (25)

    let notch = Os::notch();
    *NOTCH.lock() = Some(notch);
    *CLOSED_W.lock() = notch.width;
    Os::place_island(&win, &notch, WIN_W, WIN_H);

    // Poll the pointer ~30 times a second: cheap, and needs no extra permission.
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(600)).await;
        let _ = app2.emit_to("island", "island:notch", notch);
        let mut inside_ticks = 0u32;
        let mut outside_ticks = 0u32;
        loop {
            tokio::time::sleep(Duration::from_millis(33)).await;
            let Some(win) = app2.get_webview_window("island") else { break };
            let (Ok(cur), Ok(pos), Ok(scale)) = (app2.cursor_position(), win.outer_position(), win.scale_factor()) else { continue };
            // Window-relative point in points.
            let x = (cur.x - pos.x as f64) / scale;
            let y = (cur.y - pos.y as f64) / scale;
            let cx = WIN_W / 2.0;
            if !EXPANDED.load(Ordering::SeqCst) {
                // Only the notch itself opens the panel (not the area around or
                // below it, nor a wider live activity), only after the pointer
                // rests there about a quarter second, and never mid-drag. A pointer
                // passing on its way to a tab or the menu bar doesn't count.
                let half = notch.width / 2.0 - 2.0;
                let hot = x >= cx - half && x <= cx + half && (0.0..=notch.height).contains(&y) && !Os::mouse_held();
                inside_ticks = if hot { inside_ticks + 1 } else { 0 };
                if inside_ticks >= 8 {
                    inside_ticks = 0;
                    outside_ticks = 0;
                    set_expanded(&app2, &win, true);
                }
            } else {
                let (pw, ph) = *PANEL.lock();
                let m = 14.0;
                let inside = x >= cx - pw / 2.0 - m && x <= cx + pw / 2.0 + m && y >= -4.0 && y <= ph + m;
                outside_ticks = if inside { 0 } else { outside_ticks + 1 };
                if outside_ticks >= 9 {
                    outside_ticks = 0;
                    set_expanded(&app2, &win, false);
                }
            }
        }
    });
    Ok(())
}
