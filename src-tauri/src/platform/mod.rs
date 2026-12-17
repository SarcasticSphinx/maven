//! Everything that differs between operating systems lives behind [`Desktop`].
//!
//! macOS is the full product: AppKit window levels, the camera-notch island,
//! and the Swift helper (`maven-native`) for selection, screen text, the
//! built-in voice, listening and the Control + Option chord.
//!
//! Elsewhere (Windows today, Linux only so the code can be built and tested in
//! CI) the same calls go to portable stand-ins: Tauri window APIs, a top-centre
//! island instead of the notch, and an in-process helper ([`helper`]) that
//! speaks the same JSON protocol as the Swift one, so the rest of Maven does
//! not need to know which one it is talking to.
//!
//! Mobile (iOS / Android) is not wired yet: see docs/PLATFORMS.md.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, WebviewWindow};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::Mac as Os;

#[cfg(not(target_os = "macos"))]
mod portable;
#[cfg(not(target_os = "macos"))]
pub use portable::Portable as Os;

#[cfg(not(target_os = "macos"))]
pub mod helper;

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
/// A screen rectangle in points. On macOS it is in Cocoa coordinates (origin
/// at the bottom left of the main screen); elsewhere the origin is top left.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default)]
pub struct Rect {
    pub o: Point,
    pub s: Size,
}

/// The camera notch, or where the island sits on a screen without one.
#[derive(serde::Serialize, Clone, Copy, Debug, Default)]
pub struct Notch {
    pub has_notch: bool,
    pub width: f64,
    pub height: f64,
    #[serde(skip)]
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub screen: Rect,
}

/// What every desktop platform has to provide. Each one is a unit struct
/// ([`Os`] is the one for this build), so a missing piece is a compile error.
pub trait Desktop {
    /// Short name for logs and the tray ("macOS", "Windows", ...).
    const NAME: &'static str;
    /// Whether circling part of the screen (lasso + screenshot) works yet.
    const HAS_LASSO: bool;
    /// How the "circle or explain" chord is written in the tray menu.
    const CHORD_LABEL: &'static str;

    /// Float above every app, on every desktop, and stay up when Maven isn't
    /// the active app. `level` is an AppKit window level (24 = menu bar).
    fn make_floating(win: &WebviewWindow, level: isize);
    /// Show a window without taking keyboard focus from the app in front.
    fn order_front(win: &WebviewWindow);
    /// Hide or show the system pointer while circling (no-op where not needed).
    fn system_cursor(app: &AppHandle, hide: bool);
    /// Open a file, folder or URL with the system's default handler.
    fn open(target: &OsStr);
    /// Play a short WAV cue without blocking. `volume` is 0..1.
    fn play_cue(path: &Path, volume: f32);
    /// Any mouse button held down right now.
    fn mouse_held() -> bool;
    /// The notch (or island spot) on the screen Maven's island lives on.
    /// macOS: main thread only.
    fn notch() -> Notch;
    /// Put the island window, `w` x `h` points, centred at the top of `notch.screen`.
    fn place_island(win: &WebviewWindow, notch: &Notch, w: f64, h: f64);
    /// Grow (never shrink) a window to `w` x `h` points, keeping its top-left
    /// corner unless that would push it off screen, animated.
    fn grow_window(win: &WebviewWindow, w: f64, h: f64);
}

// Free functions so call sites (and fn-pointer parameters) stay short.
pub fn make_floating(win: &WebviewWindow, level: isize) {
    Os::make_floating(win, level)
}
pub fn order_front(win: &WebviewWindow) {
    Os::order_front(win)
}
pub fn open(target: impl AsRef<OsStr>) {
    Os::open(target.as_ref())
}

/// The Swift helper (or a future native helper for another OS), shipped as a
/// Tauri sidecar next to the main executable, both in dev (target/debug) and
/// in the bundle (Contents/MacOS on macOS).
pub fn helper_path() -> PathBuf {
    let exe = std::env::current_exe().expect("current exe");
    exe.parent().unwrap().join(format!("maven-native{}", std::env::consts::EXE_SUFFIX))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn helper_is_a_sidecar_next_to_the_exe() {
        let p = helper_path();
        assert!(p.file_name().unwrap().to_string_lossy().starts_with("maven-native"));
        assert_eq!(p.parent(), std::env::current_exe().unwrap().parent());
    }
}
