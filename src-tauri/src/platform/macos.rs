//! macOS: AppKit through objc2. Window levels and Spaces, the camera notch,
//! Cocoa window frames (origin bottom left), and the system pointer.
//! Selection, screen text, voice and listening go through the Swift helper.

use super::{Desktop, Notch, Point, Rect, Size};
use objc2::encode::{Encode, Encoding};
use objc2::msg_send;
use objc2::runtime::{AnyClass, AnyObject};
use std::ffi::OsStr;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, WebviewWindow};

pub struct Mac;

impl Desktop for Mac {
    const NAME: &'static str = "macOS";
    const HAS_LASSO: bool = true;
    const CHORD_LABEL: &'static str = "Control + Option";

    fn make_floating(win: &WebviewWindow, level: isize) {
        make_floating(win, level)
    }
    fn order_front(win: &WebviewWindow) {
        order_front(win)
    }
    fn system_cursor(app: &AppHandle, hide: bool) {
        system_cursor(app, hide)
    }
    fn open(target: &OsStr) {
        let _ = std::process::Command::new("open").arg(target).spawn();
    }
    fn play_cue(path: &Path, volume: f32) {
        let _ = std::process::Command::new("/usr/bin/afplay").arg("-v").arg(format!("{volume}")).arg(path).spawn();
    }
    fn mouse_held() -> bool {
        mouse_held()
    }
    fn notch() -> Notch {
        notch()
    }
    fn place_island(win: &WebviewWindow, notch: &Notch, w: f64, h: f64) {
        let frame = Rect {
            o: Point { x: notch.screen.o.x + notch.screen.s.w / 2.0 - w / 2.0, y: notch.screen.o.y + notch.screen.s.h - h },
            s: Size { w, h },
        };
        set_frame(win, frame, false);
        let _ = win.show();
        order_front(win);
    }
    fn grow_window(win: &WebviewWindow, w: f64, h: f64) {
        grow_window(win, w, h)
    }
}

// ---------------------------------------------------------------- Cocoa geometry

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


// ---------------------------------------------------------------- windows

/// Float above everything, on every Space, including over full-screen apps,
/// and don't hide when another app is active.
fn make_floating(win: &WebviewWindow, level: isize) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Ok(ptr) = w.ns_window() {
            let obj: &objc2::runtime::AnyObject = &*(ptr as *mut objc2::runtime::AnyObject);
            // canJoinAllSpaces | stationary | ignoresCycle | fullScreenAuxiliary
            let behavior: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 8);
            let _: () = objc2::msg_send![obj, setCollectionBehavior: behavior];
            let _: () = objc2::msg_send![obj, setLevel: level];
            let _: () = objc2::msg_send![obj, setHidesOnDeactivate: false];
        }
    });
}

/// Show a window WITHOUT activating MAVEN, so the app you're reading keeps
/// keyboard focus (orderFrontRegardless instead of makeKeyAndOrderFront).
fn order_front(win: &WebviewWindow) {
    let w = win.clone();
    let _ = win.run_on_main_thread(move || unsafe {
        if let Ok(ptr) = w.ns_window() {
            let obj: &objc2::runtime::AnyObject = &*(ptr as *mut objc2::runtime::AnyObject);
            let _: () = objc2::msg_send![obj, orderFrontRegardless];
        }
    });
}

/// The screen with a camera notch (or the main screen) and the notch size. Main thread only.
fn notch() -> Notch {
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

fn set_frame(win: &WebviewWindow, r: Rect, animate: bool) {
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
fn grow_window(win: &WebviewWindow, width: f64, height: f64) {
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

/// Any mouse button down right now (dragging a tab or a window near the top).
fn mouse_held() -> bool {
    unsafe {
        let Some(cls) = AnyClass::get(c"NSEvent") else { return false };
        let buttons: usize = msg_send![cls, pressedMouseButtons];
        buttons != 0
    }
}


// ---------------------------------------------------------------- pointer

/// Hide the Mac's own pointer while circling, so only Maven's coloured arrow
/// shows. Done from Maven itself (the active app while the circling layer has
/// focus). The window server only lets an app hide the pointer while it is in
/// the background after "SetsCursorInBackground" is set on its connection, the
/// same switch screen-annotation apps use. Hide and show stay balanced, and
/// macOS shows the pointer again if Maven quits.
fn system_cursor(app: &AppHandle, hide: bool) {
    static HIDDEN: AtomicBool = AtomicBool::new(false);
    if HIDDEN.swap(hide, Ordering::SeqCst) == hide {
        return;
    }
    let _ = app.run_on_main_thread(move || unsafe {
        use std::ffi::c_void;
        #[link(name = "CoreGraphics", kind = "framework")]
        extern "C" {
            fn CGMainDisplayID() -> u32;
            fn CGDisplayHideCursor(display: u32) -> i32;
            fn CGDisplayShowCursor(display: u32) -> i32;
        }
        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {
            static kCFBooleanTrue: *const c_void;
        }
        extern "C" {
            fn dlsym(handle: *mut c_void, symbol: *const std::ffi::c_char) -> *mut c_void;
        }
        if hide {
            const RTLD_DEFAULT: *mut c_void = -2isize as *mut c_void;
            let conn = dlsym(RTLD_DEFAULT, c"_CGSDefaultConnection".as_ptr());
            let set = dlsym(RTLD_DEFAULT, c"CGSSetConnectionProperty".as_ptr());
            if !conn.is_null() && !set.is_null() {
                let conn: extern "C" fn() -> i32 = std::mem::transmute(conn);
                let set: extern "C" fn(i32, i32, *const c_void, *const c_void) -> i32 = std::mem::transmute(set);
                if let Some(cls) = objc2::runtime::AnyClass::get(c"NSString") {
                    let key: *mut objc2::runtime::AnyObject = objc2::msg_send![cls, stringWithUTF8String: c"SetsCursorInBackground".as_ptr()];
                    let cid = conn();
                    set(cid, cid, key as *const c_void, kCFBooleanTrue);
                }
            }
            CGDisplayHideCursor(CGMainDisplayID());
        } else {
            CGDisplayShowCursor(CGMainDisplayID());
        }
    });
}

