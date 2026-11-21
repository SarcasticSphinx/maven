//! The notch island: MAVEN's quick settings live in the MacBook camera notch.
//!
//! A transparent, borderless window sits over the notch at all times, above the
//! menu bar. While collapsed it ignores the mouse (clicks reach the menu bar
//! underneath). A light poll of the cursor position notices when the pointer
//! touches the notch; the window then starts taking the mouse and the web view
//! springs open, Dynamic Island style. Leaving the panel collapses it again.
//!
//! Also: native window geometry helpers (frames in Cocoa coordinates), used to
//! grow the board window smoothly instead of zooming its drawing out.

use objc2::encode::{Encode, Encoding};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::msg_send;
use parking_lot::Mutex;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Size {
    pub w: f64,
    pub h: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Rect {
    pub o: Point,
    pub s: Size,
}
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
struct Insets {
    top: f64,
    left: f64,
    bottom: f64,
    right: f64,
}
unsafe impl Encode for Point {
    const ENCODING: Encoding = Encoding::Struct("CGPoint", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for Size {
    const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
}
unsafe impl Encode for Rect {
    const ENCODING: Encoding = Encoding::Struct("CGRect", &[Point::ENCODING, Size::ENCODING]);
}
unsafe impl Encode for Insets {
    const ENCODING: Encoding = Encoding::Struct("NSEdgeInsets", &[f64::ENCODING, f64::ENCODING, f64::ENCODING, f64::ENCODING]);
}

/// Island window size (points). The panel inside grows up to this.
pub const WIN_W: f64 = 760.0;
pub const WIN_H: f64 = 380.0;

#[derive(Serialize, Clone, Copy, Debug, Default)]
pub struct Notch {
    pub has_notch: bool,
    pub width: f64,
    pub height: f64,
    #[serde(skip)]
    pub screen: Rect,
}

/// The screen with a camera notch (or the main screen) and the notch size. Main thread only.
pub fn notch() -> Notch {
    unsafe {
        let Some(cls) = AnyClass::get(c"NSScreen") else { return Notch::default() };
        let screens: *mut AnyObject = msg_send![cls, screens];
        if screens.is_null() {
            return Notch::default();
        }
        let n: usize = msg_send![&*screens, count];
        let mut fallback = None;
        for i in 0..n {
            let s: *mut AnyObject = msg_send![&*screens, objectAtIndex: i];
            let frame: Rect = msg_send![&*s, frame];
            if i == 0 {
                fallback = Some(frame);
            }
            let ins: Insets = msg_send![&*s, safeAreaInsets];
            if ins.top > 0.0 {
                let left: Rect = msg_send![&*s, auxiliaryTopLeftArea];
                let right: Rect = msg_send![&*s, auxiliaryTopRightArea];
                let width = (right.o.x - (left.o.x + left.s.w)).max(120.0);
                return Notch { has_notch: true, width, height: ins.top, screen: frame };
            }
        }
        // No notch: a slim pill in the middle of the menu bar.
        Notch { has_notch: false, width: 180.0, height: 30.0, screen: fallback.unwrap_or_default() }
    }
}

fn ns(win: &WebviewWindow) -> Option<&'static AnyObject> {
    win.ns_window().ok().map(|p| unsafe { &*(p as *mut AnyObject) })
}

pub fn set_frame(win: &WebviewWindow, r: Rect, animate: bool) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(obj) = ns(&w) {
            let _: () = msg_send![obj, setFrame: r, display: true, animate: animate];
        }
    });
}

static GROW_GEN: AtomicU64 = AtomicU64::new(0);

/// Grow (never shrink) the board window to the given size in points, keeping
/// its top-left corner where it is unless that would push it off the screen.
///
/// The growth is animated frame by frame (about 60 fps, ease-out) rather than
/// with AppKit's `animate:` flag: that one resizes the web view in a few big
/// jumps, so the board looked like it snapped to a new size. A newer request
/// cancels the running animation and continues from wherever it got to.
pub fn grow_window(win: &WebviewWindow, width: f64, height: f64) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        let Some(obj) = ns(&w) else { return };
        let cur: Rect = msg_send![obj, frame];
        let screen: *mut AnyObject = msg_send![obj, screen];
        if screen.is_null() {
            return;
        }
        let vis: Rect = msg_send![&*screen, visibleFrame];
        let pad = 12.0;
        let nw = width.max(cur.s.w).min(vis.s.w - 2.0 * pad);
        let nh = height.max(cur.s.h).min(vis.s.h - 2.0 * pad);
        if nw <= cur.s.w + 1.0 && nh <= cur.s.h + 1.0 {
            return;
        }
        let top = cur.o.y + cur.s.h;
        let mut x = cur.o.x;
        let mut y = top - nh;
        let (min_x, max_x) = (vis.o.x + pad, vis.o.x + vis.s.w - pad);
        let (min_y, max_y) = (vis.o.y + pad, vis.o.y + vis.s.h);
        if x + nw > max_x {
            x = max_x - nw;
        }
        x = x.max(min_x);
        if y < min_y {
            y = min_y;
        }
        if y + nh > max_y {
            y = max_y - nh;
        }
        let to = Rect { o: Point { x, y }, s: Size { w: nw, h: nh } };
        animate_frame(&w, cur, to, 460);
    });
}

/// Tween a window's frame from `from` to `to` over `ms` milliseconds.
fn animate_frame(win: &WebviewWindow, from: Rect, to: Rect, ms: u64) {
    let gen = GROW_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let w = win.clone();
    std::thread::spawn(move || {
        let t0 = std::time::Instant::now();
        loop {
            if GROW_GEN.load(Ordering::SeqCst) != gen {
                return; // a newer growth took over
            }
            let t = (t0.elapsed().as_secs_f64() * 1000.0 / ms as f64).min(1.0);
            // easeOutCubic: quick start, soft landing.
            let k = 1.0 - (1.0 - t).powi(3);
            let lerp = |a: f64, b: f64| a + (b - a) * k;
            let r = Rect {
                o: Point { x: lerp(from.o.x, to.o.x), y: lerp(from.o.y, to.o.y) },
                s: Size { w: lerp(from.s.w, to.s.w), h: lerp(from.s.h, to.s.h) },
            };
            let w2 = w.clone();
            let _ = w.run_on_main_thread(move || unsafe {
                if GROW_GEN.load(Ordering::SeqCst) == gen {
                    if let Some(obj) = ns(&w2) {
                        let _: () = msg_send![obj, setFrame: r, display: true, animate: false];
                    }
                }
            });
            if t >= 1.0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

// ---------------------------------------------------------------- hover tracking

static EXPANDED: AtomicBool = AtomicBool::new(false);
static NOTCH: Mutex<Option<Notch>> = Mutex::new(None);

pub fn info() -> Notch {
    NOTCH.lock().unwrap_or(Notch { has_notch: true, width: 200.0, height: 32.0, screen: Rect::default() })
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

/// Any mouse button down right now (dragging a tab or a window near the top).
fn mouse_held() -> bool {
    unsafe {
        let Some(cls) = AnyClass::get(c"NSEvent") else { return false };
        let buttons: usize = msg_send![cls, pressedMouseButtons];
        buttons != 0
    }
}

pub fn create(app: &AppHandle, make_floating: fn(&WebviewWindow, isize)) -> tauri::Result<()> {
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
    make_floating(&win, 27); // above the menu bar (24) and the board (25)

    let notch = notch();
    *NOTCH.lock() = Some(notch);
    *CLOSED_W.lock() = notch.width;
    let frame = Rect {
        o: Point { x: notch.screen.o.x + notch.screen.s.w / 2.0 - WIN_W / 2.0, y: notch.screen.o.y + notch.screen.s.h - WIN_H },
        s: Size { w: WIN_W, h: WIN_H },
    };
    set_frame(&win, frame, false);
    let _ = win.show();
    let w2 = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Some(obj) = ns(&w2) {
            let _: () = msg_send![obj, orderFrontRegardless];
        }
    });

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
                let hot = x >= cx - half && x <= cx + half && (0.0..=notch.height).contains(&y) && !mouse_held();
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
