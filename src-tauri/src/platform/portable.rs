//! Windows (and Linux, for building and tests): the same behaviour as macOS
//! where Tauri offers it, simple stand-ins where it doesn't.
//!
//! - Floating windows: always on top, on every virtual desktop, no taskbar entry.
//! - The island: no camera notch, so a slim pill at the top centre of the
//!   primary screen that opens on hover, exactly like a Mac without a notch.
//! - Window geometry is in Tauri's logical pixels, origin top left.

use super::{Desktop, Notch, Point, Rect, Size};
use std::ffi::OsStr;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{AppHandle, LogicalPosition, LogicalSize, WebviewWindow};

pub struct Portable;

impl Desktop for Portable {
    #[cfg(windows)]
    const NAME: &'static str = "Windows";
    #[cfg(not(windows))]
    const NAME: &'static str = "Linux";
    const HAS_LASSO: bool = false;
    const CHORD_LABEL: &'static str = "Ctrl + Alt + C";

    fn make_floating(win: &WebviewWindow, _level: isize) {
        let _ = win.set_always_on_top(true);
        let _ = win.set_visible_on_all_workspaces(true);
        let _ = win.set_skip_taskbar(true);
    }

    fn order_front(win: &WebviewWindow) {
        #[cfg(windows)]
        if let Ok(hwnd) = win.hwnd() {
            // SW_SHOWNOACTIVATE: up front, but the app you're reading keeps focus.
            unsafe {
                windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(hwnd.0 as _, windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE);
            }
            return;
        }
        let _ = win.show();
    }

    fn system_cursor(_app: &AppHandle, _hide: bool) {}

    fn open(target: &OsStr) {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            // `start` handles files, folders and URLs; the empty title stops it
            // from taking a quoted path as the window title.
            let _ = std::process::Command::new("cmd").args(["/C", "start", ""]).arg(target).creation_flags(CREATE_NO_WINDOW).spawn();
        }
        #[cfg(not(windows))]
        {
            let _ = std::process::Command::new("xdg-open").arg(target).spawn();
        }
    }

    fn play_cue(path: &Path, _volume: f32) {
        // Cues are generated at the volume they should play at.
        super::helper::play_async(path);
    }

    fn mouse_held() -> bool {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON, VK_RBUTTON};
            return (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 || (GetAsyncKeyState(VK_RBUTTON as i32) as u16 & 0x8000) != 0;
        }
        #[cfg(not(windows))]
        false
    }

    fn notch() -> Notch {
        // A slim pill in the middle of the top edge (as on a Mac with no notch).
        Notch { has_notch: false, width: 180.0, height: 30.0, screen: Rect::default() }
    }

    fn place_island(win: &WebviewWindow, _notch: &Notch, w: f64, h: f64) {
        if let Ok(Some(mon)) = win.primary_monitor() {
            let s = mon.scale_factor();
            let (mx, my) = (mon.position().x as f64 / s, mon.position().y as f64 / s);
            let mw = mon.size().width as f64 / s;
            let _ = win.set_size(LogicalSize::new(w, h));
            let _ = win.set_position(LogicalPosition::new(mx + (mw - w) / 2.0, my));
        }
        Self::order_front(win);
    }

    fn grow_window(win: &WebviewWindow, width: f64, height: f64) {
        let (Ok(pos), Ok(size), Ok(scale)) = (win.outer_position(), win.outer_size(), win.scale_factor()) else { return };
        let Ok(Some(mon)) = win.current_monitor() else { return };
        let cur = Rect {
            o: Point { x: pos.x as f64 / scale, y: pos.y as f64 / scale },
            s: Size { w: size.width as f64 / scale, h: size.height as f64 / scale },
        };
        let wa = mon.work_area();
        let s = mon.scale_factor();
        let vis = Rect {
            o: Point { x: wa.position.x as f64 / s, y: wa.position.y as f64 / s },
            s: Size { w: wa.size.width as f64 / s, h: wa.size.height as f64 / s },
        };
        if let Some(to) = grown(cur, vis, width, height) {
            animate(win, cur, to, 460);
        }
    }
}

/// Where a window ends up when grown to `width` x `height` (top-left origin):
/// never smaller than now, never bigger than the visible screen, top-left
/// corner kept unless that would push it off screen. None when nothing changes.
pub(crate) fn grown(cur: Rect, vis: Rect, width: f64, height: f64) -> Option<Rect> {
    let pad = 12.0;
    let nw = width.max(cur.s.w).min(vis.s.w - 2.0 * pad);
    let nh = height.max(cur.s.h).min(vis.s.h - 2.0 * pad);
    if nw <= cur.s.w + 1.0 && nh <= cur.s.h + 1.0 {
        return None;
    }
    let (min_x, max_x) = (vis.o.x + pad, vis.o.x + vis.s.w - pad);
    let (min_y, max_y) = (vis.o.y + pad, vis.o.y + vis.s.h - pad);
    let x = if cur.o.x + nw > max_x { max_x - nw } else { cur.o.x }.max(min_x);
    let y = if cur.o.y + nh > max_y { max_y - nh } else { cur.o.y }.max(min_y);
    Some(Rect { o: Point { x, y }, s: Size { w: nw, h: nh } })
}

static GROW_GEN: AtomicU64 = AtomicU64::new(0);

/// Tween position and size over `ms` (ease-out); a newer growth takes over.
fn animate(win: &WebviewWindow, from: Rect, to: Rect, ms: u64) {
    let gen = GROW_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let w = win.clone();
    std::thread::spawn(move || {
        let t0 = std::time::Instant::now();
        loop {
            if GROW_GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let t = (t0.elapsed().as_secs_f64() * 1000.0 / ms as f64).min(1.0);
            let k = 1.0 - (1.0 - t).powi(3);
            let lerp = |a: f64, b: f64| a + (b - a) * k;
            let _ = w.set_position(LogicalPosition::new(lerp(from.o.x, to.o.x), lerp(from.o.y, to.o.y)));
            let _ = w.set_size(LogicalSize::new(lerp(from.s.w, to.s.w), lerp(from.s.h, to.s.h)));
            if t >= 1.0 {
                return;
            }
            std::thread::sleep(Duration::from_millis(16));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { o: Point { x, y }, s: Size { w, h } }
    }

    #[test]
    fn grows_down_and_right_from_the_top_left() {
        let to = grown(r(100.0, 100.0, 600.0, 400.0), r(0.0, 0.0, 1920.0, 1040.0), 900.0, 700.0).unwrap();
        assert_eq!((to.o.x, to.o.y, to.s.w, to.s.h), (100.0, 100.0, 900.0, 700.0));
    }

    #[test]
    fn never_shrinks_and_stays_on_screen() {
        assert!(grown(r(0.0, 0.0, 600.0, 400.0), r(0.0, 0.0, 1920.0, 1040.0), 500.0, 300.0).is_none());
        let to = grown(r(1500.0, 800.0, 400.0, 200.0), r(0.0, 0.0, 1920.0, 1040.0), 800.0, 600.0).unwrap();
        assert!(to.o.x + to.s.w <= 1908.0 && to.o.y + to.s.h <= 1028.0, "{to:?}");
        let huge = grown(r(0.0, 0.0, 400.0, 200.0), r(0.0, 0.0, 1280.0, 720.0), 5000.0, 5000.0).unwrap();
        assert_eq!((huge.s.w, huge.s.h), (1256.0, 696.0));
    }
}
