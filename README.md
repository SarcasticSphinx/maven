# Maven

**Multimodal Assistant for Voice-Explained Notions** — a macOS menu-bar tutor for all of computer science and mathematics, built from the *Select-to-Learn Overlay* build spec.

Select text in any app, press **⌥Space**, and MAVEN explains it **out loud**, in the context of what you're reading, while it sketches key terms, formulas and arrows on a small hand-drawn board and points at things on your screen. Ask follow-ups by voice (Granola, hold Fn) or by typing. Nothing is saved unless you press **Keep**.

---

## Install / run

The built app is at `/Applications/Maven.app` (menu-bar only, no Dock icon; look for the **M** in the menu bar).

First launch opens **Settings → Setup**:

1. **Accessibility**: lets MAVEN read your selection and the text around it.
2. **Screen Recording**: used only locally (Apple Vision OCR) for apps with no selectable text and to find where to draw on screen. macOS may ask you to relaunch MAVEN.
3. **API key**: OpenRouter or Anthropic (Claude Haiku 5.5 teaches; Expert and Visualize use it too, with thinking on). With only an OpenRouter key, MAVEN reaches the same Claude model through OpenRouter, with prompt caching. Optional: Groq, Gemini. Keys go into the macOS Keychain.
4. **Onboarding interview**: 8 spoken questions → a draft `me.md` you approve line by line (or use the sample profile from the spec).
5. **Chrome extension** (recommended): `chrome://extensions` → Developer mode → *Load unpacked* → `~/Maven/extension`.

**Natural voice** (installed): Kokoro-82M runs locally on the GPU through Apple's MLX, about 5× faster than real time on an M4, free and offline. Settings → Voice lists the Natural voices first; "Automatic" uses *Heart*. Reinstall with `scripts/install-voice.sh`. If it ever fails, MAVEN falls back to the built-in macOS voice.

> The app is ad-hoc signed (no Apple Developer ID), so after each rebuild macOS may ask for Accessibility/Screen Recording again.

## Using it

| Action | How |
|---|---|
| Circle anything | **Control + Option**, then draw around it (a glowing dot follows the pointer; Esc or right-click cancels). Maven captures that region, reads it, and sends the picture with the lesson |
| Explain selection | Select text → **⌥Space** (change in Settings → General) |
| Talk to Maven | **Hold** ⌥Space (or Control + Option) and talk for as long as you like; let go to send. A quick tap listens hands-free instead (a pause of about a second ends it; mid-sentence it waits longer). With the board in front, the hotkey asks a follow-up by voice |
| When Maven isn't sure | It asks first ("Did you mean SSR or SSRF?") with options: tap one, press 1–4, say it, or type it |
| Pause / resume | **Space** (board focused) or ❚❚; the drawing waits while paused |
| Replay last step | **←** or ↺ |
| Speed | The speed key: click for faster, Shift-click for slower (0.8–1.5×) |
| Quiet mode | 🔇: captions on the board instead of audio |
| Transcript | ☰ (hidden by default) |
| Ask about a part | Click any part of a drawing or a 3D scene: a little chat bubble opens there. Tap *Explain this*, *How it connects* or *Show an example*, or ask anything (type or 🎤). The part pulses and the bubble says Maven is thinking until the answer starts on its own board. **Esc** closes the bubble |
| Look closer at a scene | Pinch or ⌘-scroll to zoom, drag to pan when zoomed (turn when not), −/+ keys; the ⤢ key shows the whole picture again. Scenes never crop: a focus only dims the rest |
| A picture instead | Say or type "visualize …" (or "draw …", "show me …") |
| Follow-up | Question box: talk (it listens after each answer), hold the hotkey, or type |
| Drill-down | Select a word on the board/transcript → **⌥Space** again; breadcrumb steps back |
| Keep | Saves `~/Maven/notes/YYYY-MM-DD-term.md` + board PNG, adds the term to `knowledge.jsonl`; “Keep as example” also updates `examples.md` |
| Close | **Esc** (works even when the board isn't focused). The lesson is forgotten. |

## Files (`~/Maven`)

| File | What |
|---|---|
| `me.md` | Your profile (interview-drafted, you approve every line) |
| `examples.md` | 2–3 lessons you loved (few-shot) |
| `knowledge.jsonl` | One line per kept term; up to 5 related terms are sent with each lookup |
| `models.json` | **The single config file for model names + prices** |
| `prompts/` | `core.txt`, `block_a.txt`, `block_b.txt`, editable without rebuilding |
| `usage.jsonl` | time, model, tokens, cost, latency. **No text.** Rolling 90 days |
| `turns.jsonl` | how long each answer kept you waiting, stage by stage, from your last word to the first sound. **No text.** |
| `notes/` | Kept lessons (point Settings → Notes folder at an Obsidian vault if you like) |
| `extension/` | The Chrome extension, unpacked by the app |

## Architecture

```
 ⌥Space ─► Rust core (Tauri 2) ──► maven-native (Swift helper, JSON Lines over stdio)
             │  hotkey, routing,        Accessibility selection + clipboard fallback/restore,
             │  budget guard,           PDFKit, ScreenCaptureKit + Vision OCR, AVSpeechSynthesizer,
             │  Keychain, prompts       scroll watch
             │
             ├─► LLM adapters (reqwest, HTTP/2 kept warm, SSE streaming):
             │     Anthropic Messages (prompt caching) · OpenAI-compatible (OpenRouter with cache_control, Groq, Gemini, OpenAI)
             ├─► ws://127.0.0.1:47823 ◄── Chrome extension (Readability, in-page highlights)
             │
             ├─► Board window (React + rough.js + Caveat/Kalam + KaTeX), pre-created & hidden
             │     lesson player: each step's AUDIO START triggers its drawing + screen marks
             └─► Overlay windows (one per display, transparent, click-through)
```

* **Why a Swift helper?** Accessibility, NSPasteboard, ScreenCaptureKit, Vision, PDFKit and AVSpeech are native Swift APIs; FFI from Rust would be brittle. The helper stays alive, so a call costs microseconds.
* **Why the board never steals focus:** it is shown with `orderFrontRegardless` (not `makeKeyAndOrderFront`), on every Space and over full-screen apps (`canJoinAllSpaces | fullScreenAuxiliary`). It takes focus only when the lesson ends, so the question box can receive Granola's paste.
* **Notch island:** a transparent window over the camera notch (above the menu bar, click-through while closed). A light cursor poll opens it when the pointer touches the notch; it springs open Dynamic Island style with segments for the live lesson, voice, speed, quick model, budget and toggles. While a lesson plays, the closed island shows a live indicator beside the notch (`src/island`, `src-tauri/src/island.rs`).
* **Lasso:** the Swift helper watches for Control + Option on its own (global key monitors, needs Accessibility). The overlay on that display takes the mouse, shows the dot and fading trail, and sends the outline; the helper captures that region with ScreenCaptureKit (Maven's own windows excluded), reads it with Vision, and the image goes to the model alongside the text. Needs Screen Recording.
* **Live drawing:** one pen timeline (`src/board/pen.ts`, its own frame loop so it works the same in Safari's engine) draws everything in order, with a pen tip riding on the stroke: outlines drawn then filled, words wiped in at reading pace, arrows line then head then label. It speeds up if it falls behind the voice. Shapes are clean cached paths (`src/board/shapes.ts`): rect, ellipse, diamond, triangle, hexagon, parallelogram, cylinder, cloud, document, person, note; plus groups, highlights, ticks and crosses. (The screen overlay keeps the hand-written pen.)
* **Teaching pace:** a scene is built while Maven talks. Each step carries its words, speed and start time; every new part appears when the speech names it (`iso/pace.ts`), parts of a step that ended early catch up before the next step's, and the camera frames only what has appeared.
* **Harness** (`src-tauri/src/harness.rs`): the model's private plan line says how much to draw (`"draw": "none" | "light" | "rich"`), and the app holds the lesson to it (no board for a fact, a small picture for one relationship). If the model isn't sure what you meant it asks instead (`"ask"` + `"options"`): the stream stops there, the question is spoken and shown, and your answer restarts the lesson aimed at it. Before the model runs, a term you said that is one letter off an acronym on screen (SSRF said, SSR shown) is flagged, so the model asks rather than guessing.
* **Cozy 3D scenes** (`src/board/iso/`): the board's main way to explain things. A lesson sends a `scene` item that only *names* objects and how they link (`{"id":"db","obj":"database","label":"orders"}`); no coordinates, no geometry. An SVG isometric engine lays it out from the links, routes links along the floor grid, places every label clear of everything (checked from all four corners), and draws ~150 built-in objects (`library.ts`) in one warm, outlined style, with packets flowing along links, meters, metric chips and an info card. The learner can drag to turn it (it settles on the nearest corner), pinch or ⌘-scroll to zoom (drag pans then), and click any part to ask about it in a chat bubble. `focus3d` dims everything but the named parts; the camera always keeps the whole picture in view, so nothing is cut at the card's edge. Your own objects go in `~/Maven/objects/*.json` (see the README there); they're read at start and before each lesson, validated, and their names are added to the prompt.
* **CS and maths widgets** (`src/board/widgets/`): beyond scenes, the board draws exact teaching widgets that animate themselves and move smoothly when a lesson sends the same id again. `structure` (arrays with pointers, stacks, queues, linked lists, hash tables, trees, graphs and automata, DP grids; states like active/done/found; optional `frames` give ▶ play / step controls to replay a whole run), `derive` (KaTeX lines revealed step by step with the reason beside each, the result boxed), `geometry` (ruler-and-compass constructions from real coordinates: segments, circles, angle marks, axes, curves), `transform` (a 2x2 matrix morphing the plane, with basis vectors, eigenvectors and the determinant as area) and `plot3d` (surfaces z = f(x, y), parametric curves, vectors and vector fields, drag to turn). `graph`, `geometry` and `plot3d` take `sliders` so the learner can drag a parameter and watch the picture follow. Formulas use the same safe parser as `plot.ts`. Preview: `pnpm dev` then `/math-preview.html` (`?w=structure|bst|graph|dfa|grid|derive|geometry|transform|plot3d|graph2d`). Tests: `esbuild src/dev/widgets.test.ts --bundle --platform=node --format=esm --outfile=/tmp/widgets-test.mjs && node /tmp/widgets-test.mjs 3000`.
* **Length:** the plan line picks a `size` (short 1-3 steps, standard 6-9, deep 10-14); the harness stops a lesson past 4 / 11 / 16 steps, still letting the closing recap through.
* **Board size:** the drawing stays at 100%; when it outgrows the board, the window grows (native animated resize), up to the screen, and past that the board zooms out (to 60% at most) so nothing is cut off. Items placed earlier that later grow (a scene gaining nodes) push whatever was placed after them down, so nothing overlaps.
* **Labels in scenes:** an object's name is a bold, ink-outlined tag with its icon; what travels on a link is a flat chip edged in the link's flow colour, led by a dot like its packets, so the two never look alike in a busy scene.
* **Board:** a cozy, minimal board in the scenes' style: warm paper with no grid, pastel cards with an ink outline and a small shadow, pill labels on smooth arrows, and the scene library's own 3D objects as icons (`iso/still.ts`). Nodes are placed in 2D like a diagram: an arrow's target goes right of / below its source, siblings stack, fan-ins sit under their sources, loose items flow in rows; placed nodes never move. Drag or scroll to pan, pinch to zoom, the % button fits. The view follows new drawing until you move it.
* **Fonts** (bundled, offline): **Nunito** for what you read (captions, transcript, notes, questions), **Fredoka** for names, titles, labels and keys, and **Recursive Mono Casual** for code and for what travels on wires and arrows (so an object's name never looks like the data moving between objects). Tokens `--font-text`, `--font-ui`, `--font-code` in `board.css`.
* **Voice:** each step is split into sentences and synthesized in order by a warm Kokoro process (`~/Maven/voice/maven_tts.py`); the Swift helper plays the WAVs and emits the same start/end events as the system voice, so drawing stays in sync with speech.
* **Streaming:** the model writes JSON Lines; a brace-matching scanner emits each step the moment it closes, so step 1 is spoken while later steps are still being generated.
* **Caching:** system prompt + `me.md` + `examples.md`, then *Block A* (the document text, fixed per document in an in-memory reading buffer) are byte-identical across lookups in the same document → cache hits. *Block B* (mode, board, question, related terms, the local spot around the selection, selection) comes last.
  *Deviation from the spec:* the spec puts “text before/after the selection” in Block A, which would change on every lookup and defeat caching; MAVEN keeps the whole document (≤6,000 words) in Block A and the selection's local spot in Block B.
* **Budget guard:** month-to-date spend from `usage.jsonl`; ≥90% of the cap → cheapest keyed model for everything (a routed model that costs about the same stays); ≥100% → stops and says so.

## Build-phase status

| Phase | Status |
|---|---|
| 1 Skeleton (menu bar, hotkey, AX + clipboard capture/restore, pre-created board, Esc) | ✅ |
| 2 Lesson scripts (adapter interface, Anthropic, JSONL stream parser, me/examples, Keychain) | ✅ |
| 3 Voice + board (AVSpeech, audio-driven drawing, controls, Quiet, pronunciation dict) | ✅ (Kokoro “Natural voice” not built; optional in the spec) |
| 4 Reading context (Chrome extension + Readability, PDFKit, AX text, OCR fallback, buffer, earlier-pages summary) | ✅ (Chrome/Arc/Brave/Edge; Safari uses AX/OCR) |
| 5 Questions, routing, speed (Groq/Gemini adapters, Deeper/Expert, warm connections, caching, usage log, benchmark) | ✅ |
| 6 Memory + interview (interview, approve lines, daily learning question, Keep, knowledge, drill-down) | ✅ |
| 7 Screen annotations (per-display click-through overlay, ext DOM → OCR location, auto-clear on Esc/scroll/20 s) | ✅ |
| 8 Budget + settings | ✅ |
| 9 Polish (launch at login, dark/light board, voice preview) | ✅. Developer-ID signing/notarization needs an Apple Developer account |

**Verified here:** Rust core, Swift helper and frontend build cleanly; unit tests pass (stream parser, cost math, live Anthropic auth round-trip); the app launches, spawns the helper, seeds `~/Maven`, and the extension bridge accepts extensions and rejects web pages; board rendering checked in light and dark.
**Needs you:** grant permissions, add an API key, then run the spec's “Done when” checks on your Mac (latency targets, specific apps).

## Develop

```sh
pnpm install
pnpm tauri dev                  # run with hot reload
pnpm dev  # then open http://localhost:1420/desk.html (board + notch island on a fake desktop), preview.html or settings-preview.html
pnpm tauri build --bundles app  # → src-tauri/target/release/bundle/macos/MAVEN.app
pnpm app                        # the same, signed with the local "Maven Local Signing" identity

# 3D scenes
pnpm dev  # then /iso-preview.html (?mode=demo&s=request, ?mode=catalog&yaw=90, ?mode=domtest&n=300) and /scene-preview.html (a whole lesson on the board)
./node_modules/.bin/esbuild src/dev/iso.test.ts --bundle --platform=node --format=esm --outfile=/tmp/iso-test.mjs && node /tmp/iso-test.mjs 2000
./node_modules/.bin/esbuild src/dev/board.test.ts --bundle --platform=node --format=esm --outfile=/tmp/board-test.mjs && node /tmp/board-test.mjs 5000
# /scene-preview.html?l=flat (2D board), ?l=edge (hostile items), ?l=guard (a busy scene: name tags vs wire labels), ?clarify=1 (the ask-first card)
# Three real lessons through the real prompt, routing and harness (a misheard term, a plain fact,
# a "how it works"), no windows; spends up to ~$0.20 of your budget (less while the teaching prompt is cached) and logs it as "selftest":
/Applications/Maven.app/Contents/MacOS/maven --live-test /tmp/maven-live-test.json
MAVEN_ASK="teach me periodic motion" /Applications/Maven.app/Contents/MacOS/maven --live-test /tmp/ask.json  # one question of your own
cd src-tauri && cargo test --lib
```

Requires Rust (rustup), Node + pnpm, Xcode Command Line Tools (for `swiftc`).
