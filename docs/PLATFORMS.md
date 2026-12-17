# Maven on Windows and mobile

macOS is the full product. This file tracks what the other platforms have,
and what is still missing. The code that differs per platform is in
`src-tauri/src/platform/`.

## How it is split

| Piece | macOS | Windows (today) |
|---|---|---|
| Floating boards and sheets | AppKit window levels, every Space | Always on top, every virtual desktop, no taskbar entry |
| Show without stealing focus | `orderFrontRegardless` | `ShowWindow(SW_SHOWNOACTIVATE)` |
| Quick-settings island | In the camera notch | Slim pill at the top centre of the main screen, opens on hover |
| Board growing with the drawing | Cocoa frames, animated | Tauri position and size, animated (same rules, tested) |
| Helper for the OS | Swift sidecar `maven-native` | In-process stand-in (`platform/helper.rs`), same commands and events |
| Natural voice | Kokoro on the GPU (MLX), Voxi converted to MLX | Kokoro on the CPU (ONNX), Voxi exported to ONNX |
| Built-in voice (fallback) | AVSpeechSynthesizer | Windows speech (System.Speech) |
| Voice playback | AVAudioPlayer | `PlaySound`, same speech_start / speech_end / speech_cancel events |
| Selected text | Accessibility API, clipboard fallback | Ctrl+C, then the clipboard is put back |
| App in front | NSWorkspace | Foreground window, its exe name and title |
| Explain hotkey | Alt+Space (held = push to talk) | Ctrl+Alt+Space (Alt+Space is the Windows window menu) |
| Circle or explain chord | Control + Option (from the helper) | Ctrl+Alt+C (always explains the selection for now) |
| Open files and links | `open` | `cmd /C start` |
| API keys | Keychain | Windows Credential Manager |

`platform::Desktop` is the trait every platform implements, so a missing piece
is a compile error. The Windows helper answers commands it can't do yet with an
error or an empty result, which Maven already treats as "nothing there".

## Voice on Windows

Run `scripts/install-voice.ps1` (needs `uv`). It installs `kokoro-onnx` into
`~\Maven\voice\.venv` and downloads the CPU model. `-Voxi` also exports Voxi to
ONNX (`maven_tts.py --install-voxi-onnx`): PyTorch is installed for the export
and removed afterwards.

Measured in the cloud (4 CPU cores, Linux): stock Kokoro ONNX peaks at about
0.6 GB and speaks about 4x faster than real time. The Voxi export was tested end
to end with random weights in Voxi's checkpoint format (the real download was not
reachable from the cloud): with Kokoro's random noise switched off, the exported
graph matches PyTorch (same length, loudness envelope correlation 0.9996), and it
loads and speaks through `kokoro-onnx` with the tone mixes. Real Voxi quality and
memory still need a check on a real machine.

To hear the Windows voice on a Mac: `MAVEN_TTS_ENGINE=onnx`.

## Still missing on Windows

1. **Listening** (talk to Maven, push to talk). Options: Windows.Media.SpeechRecognition
   (free, online for good quality), or whisper.cpp / Moonshine on the CPU (offline).
2. **Screen text and OCR** for lessons about what is on screen: Windows.Media.Ocr
   plus Windows.Graphics.Capture.
3. **Circling (lasso)**: needs a region screenshot (`snap`) and pointer tracking
   while the overlay is up. Until then the chord explains the selection.
4. **Selection without the clipboard**: UI Automation `TextPattern` would read the
   selection directly, like the Accessibility API does on a Mac.
5. **PDF context**: `pdf` (page text around the selection).
6. **Installer and signing**: `tauri build` makes an NSIS installer
   (`tauri.windows.conf.json`); it needs a code-signing certificate to avoid
   SmartScreen warnings, and the voice installer folded into it.
7. **A real Windows test pass**: CI builds and unit-tests it on `windows-latest`,
   but nobody has used it on a Windows machine yet.

The cleanest way to add 1 to 5 is a small native helper (Rust with the `windows`
crate, or C#) that speaks the same JSON-lines protocol as the Swift one and ships
as `maven-native.exe`: `Native::spawn` already prefers a sidecar when one exists.

## Mobile (iOS, Android)

Not started in code. What the split above means for it:

- The board, lessons, harness, LLM routing and the voice protocol are already
  platform-free. The front end runs in Tauri's mobile web view as is.
- Tauri 2 mobile needs `#[cfg_attr(mobile, tauri::mobile_entry_point)]` on `run()`,
  and the desktop-only parts behind `#[cfg(desktop)]`: the tray, global shortcuts,
  autostart, floating windows and the island. A mobile `Desktop`-like trait would
  have a single full-screen board instead.
- "Explain what I'm reading" has no equivalent on phones (apps can't read other
  apps). The mobile entry points are a share sheet ("Share to Maven" with text, a
  link or a screenshot), the camera (photo of a textbook page), and typed or
  spoken questions.
- Voice: Kokoro ONNX runs on phones through onnxruntime-mobile, but Python does
  not. The text clean-up (`speakable`) and phonemes (espeak-ng) would move to Rust
  or the native side; the cloud TTS fallback may be the first step.
- Listening: the system speech recognisers (SFSpeechRecognizer, Android
  SpeechRecognizer) through a Tauri plugin.
