// maven-native — MAVEN's macOS helper process.
//
// WHY a separate Swift process: the macOS APIs MAVEN depends on (Accessibility,
// NSPasteboard, ScreenCaptureKit, Vision OCR, PDFKit, AVSpeechSynthesizer) are
// first-class in Swift and painful through Rust FFI. The Rust core keeps this
// helper running for the whole session and talks to it over stdin/stdout using
// JSON Lines, so each call costs microseconds instead of a process launch.
//
// Protocol: request  {"id": 1, "cmd": "capture", ...}
//           response {"id": 1, "ok": true, "result": {...}}  or {"id":1,"ok":false,"error":"..."}
//           event    {"event": "speech_start", "uid": "..."}

import AppKit
import ApplicationServices
import AVFoundation
import CoreAudio
import Foundation
import PDFKit
import ScreenCaptureKit
import Speech
import Vision

// MARK: - Output

let outQueue = DispatchQueue(label: "maven.out")

func emit(_ obj: [String: Any]) {
    outQueue.async {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { return }
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    }
}

func reply(_ id: Any, _ result: Any) { emit(["id": id, "ok": true, "result": result]) }
func fail(_ id: Any, _ error: String) { emit(["id": id, "ok": false, "error": error]) }

// MARK: - Accessibility helpers

func axAttr(_ el: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    let err = AXUIElementCopyAttributeValue(el, name as CFString, &value)
    return err == .success ? value : nil
}

func axString(_ el: AXUIElement, _ name: String) -> String? {
    axAttr(el, name) as? String
}

func frontmostApp() -> NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

func appInfo(_ app: NSRunningApplication?) -> [String: Any] {
    [
        "name": app?.localizedName ?? "",
        "bundleId": app?.bundleIdentifier ?? "",
        "pid": Int(app?.processIdentifier ?? 0),
    ]
}

/// Electron and Chromium apps only build their accessibility tree when asked.
func wakeAccessibility(_ appEl: AXUIElement) {
    AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    AXUIElementSetAttributeValue(appEl, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
}

// MARK: - Clipboard fallback (save every type, ⌘C, read, restore exactly)

func copyViaClipboard() -> String? {
    let pb = NSPasteboard.general
    let saved: [[(NSPasteboard.PasteboardType, Data)]] = (pb.pasteboardItems ?? []).map { item in
        item.types.compactMap { t in item.data(forType: t).map { (t, $0) } }
    }
    let before = pb.changeCount

    let src = CGEventSource(stateID: .combinedSessionState)
    // Virtual key 0x08 = "c". Flags set explicitly so a still-held ⌥ doesn't leak in.
    if let down = CGEvent(keyboardEventSource: src, virtualKey: 0x08, keyDown: true),
       let up = CGEvent(keyboardEventSource: src, virtualKey: 0x08, keyDown: false) {
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }

    let deadline = Date().addingTimeInterval(0.35)
    while pb.changeCount == before && Date() < deadline {
        usleep(10_000)
    }
    guard pb.changeCount != before else { return nil } // nothing was copied; clipboard untouched

    let text = pb.string(forType: .string)

    pb.clearContents()
    let items: [NSPasteboardItem] = saved.map { pairs in
        let it = NSPasteboardItem()
        for (t, d) in pairs { it.setData(d, forType: t) }
        return it
    }
    if !items.isEmpty { pb.writeObjects(items) }
    return text
}

// MARK: - capture

/// Read the selection and surrounding text of an app: the frontmost one, or the
/// given pid (the app you were in before Maven's circling layer took focus).
func capture(allowClipboard: Bool, pid: pid_t? = nil) -> [String: Any] {
    let app = pid.flatMap { NSRunningApplication(processIdentifier: $0) } ?? frontmostApp()
    var result: [String: Any] = ["app": appInfo(app)]
    guard let app else { return result }

    let appEl = AXUIElementCreateApplication(app.processIdentifier)
    wakeAccessibility(appEl)

    if let win = axAttr(appEl, kAXFocusedWindowAttribute) {
        let w = win as! AXUIElement
        result["windowTitle"] = axString(w, kAXTitleAttribute) ?? ""
        if let doc = axString(w, kAXDocumentAttribute) { result["document"] = doc }
    }

    var selection: String? = nil
    var method = "none"

    // With an explicit pid, ask that app for its focused element (the system-wide
    // focus would be Maven's own window by now).
    let focusSource = pid != nil ? appEl : AXUIElementCreateSystemWide()
    if let focused = axAttr(focusSource, kAXFocusedUIElementAttribute) {
        let f = focused as! AXUIElement
        if let s = axString(f, kAXSelectedTextAttribute), !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            selection = s
            method = "accessibility"
        }
        // Full text of the focused element (Notes, Mail, TextEdit, Word…), for reading context.
        if let value = axString(f, kAXValueAttribute), value.count > 20, value.count < 400_000 {
            result["fullText"] = value
            if let rangeVal = axAttr(f, kAXSelectedTextRangeAttribute) {
                var r = CFRange()
                if AXValueGetValue(rangeVal as! AXValue, .cfRange, &r) {
                    result["selStart"] = r.location
                    result["selLength"] = r.length
                }
            }
        }
        if let role = axString(f, kAXRoleAttribute) { result["role"] = role }
    }

    if selection == nil && allowClipboard {
        if let s = copyViaClipboard(), !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            selection = s
            method = "clipboard"
        }
    }

    result["selection"] = selection ?? ""
    result["method"] = method
    return result
}

// MARK: - OCR (ScreenCaptureKit + Vision), kept in memory only

struct OcrLine {
    let observation: VNRecognizedText
    let text: String
    let frame: CGRect // window frame in global points (top-left origin)
    let box: CGRect   // normalized Vision box (bottom-left origin)
}

var lastOcr: [OcrLine] = []
let ocrLock = NSLock()

func frontWindowId(pid: pid_t) -> CGWindowID? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard let owner = w[kCGWindowOwnerPID as String] as? Int, owner == Int(pid),
              let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
              let num = w[kCGWindowNumber as String] as? Int else { continue }
        return CGWindowID(num)
    }
    return nil
}

func runOcr(pid: pid_t) async throws -> [String: Any] {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let wanted = frontWindowId(pid: pid)
    let candidates = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
    guard let win = candidates.first(where: { $0.windowID == wanted }) ?? candidates.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else {
        throw NSError(domain: "maven", code: 1, userInfo: [NSLocalizedDescriptionKey: "no window to capture"])
    }
    let filter = SCContentFilter(desktopIndependentWindow: win)
    let cfg = SCStreamConfiguration()
    let scale = CGFloat(filter.pointPixelScale)
    cfg.width = Int(win.frame.width * scale)
    cfg.height = Int(win.frame.height * scale)
    cfg.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)

    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    try handler.perform([request])

    let frame = win.frame
    var lines: [OcrLine] = []
    for obs in request.results ?? [] {
        guard let top = obs.topCandidates(1).first else { continue }
        lines.append(OcrLine(observation: top, text: top.string, frame: frame, box: obs.boundingBox))
    }
    // Reading order: top to bottom, then left to right.
    lines.sort { a, b in
        if abs(a.box.maxY - b.box.maxY) > 0.008 { return a.box.maxY > b.box.maxY }
        return a.box.minX < b.box.minX
    }
    ocrLock.withLock { lastOcr = lines }
    return ["text": lines.map { $0.text }.joined(separator: "\n"), "lines": lines.count,
            "window": ["x": frame.minX, "y": frame.minY, "w": frame.width, "h": frame.height]]
}

func toGlobal(_ bb: CGRect, _ frame: CGRect) -> [String: Double] {
    let x = frame.minX + bb.minX * frame.width
    let y = frame.minY + (1 - bb.maxY) * frame.height
    return ["x": Double(x), "y": Double(y), "w": Double(bb.width * frame.width), "h": Double(bb.height * frame.height)]
}

func normalize(_ s: String) -> String {
    // Lowercase, plain quotes and dashes, single spaces: OCR and the model
    // differ in these, never in the words themselves.
    let plain = s.lowercased()
        .replacingOccurrences(of: "\u{2019}", with: "'").replacingOccurrences(of: "\u{2018}", with: "'")
        .replacingOccurrences(of: "\u{201C}", with: "\"").replacingOccurrences(of: "\u{201D}", with: "\"")
        .replacingOccurrences(of: "\u{2014}", with: "-").replacingOccurrences(of: "\u{2013}", with: "-")
    return plain.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
}

/// Find a quoted phrase in the last OCR result and return its on-screen rectangles.
/// Exact matches only (one line, or running across consecutive lines). Nothing
/// is marked when the words aren't really on screen: a loose "close enough"
/// match used to put marks on unrelated text.
func locate(_ quote: String) -> [[String: Double]] {
    ocrLock.lock(); let lines = lastOcr; ocrLock.unlock()
    let q = normalize(quote)
    // Too short to be unambiguous ("the", "it").
    guard q.count >= 4, !lines.isEmpty else { return [] }

    // 1) Inside a single line: precise sub-range box.
    for line in lines {
        let lower = normalize(line.text)
        guard lower.contains(q) else { continue }
        let raw = line.text.lowercased()
        if let r = raw.range(of: quote.lowercased()) {
            let start = line.text.index(line.text.startIndex, offsetBy: raw.distance(from: raw.startIndex, to: r.lowerBound))
            let end = line.text.index(start, offsetBy: raw.distance(from: r.lowerBound, to: r.upperBound))
            if let box = try? line.observation.boundingBox(for: start..<end) {
                return [toGlobal(box.boundingBox, line.frame)]
            }
        }
        return [toGlobal(line.box, line.frame)]
    }
    // 2) Running across consecutive lines (a phrase that wraps).
    let first = q.split(separator: " ").first.map(String.init) ?? ""
    for i in 0..<lines.count {
        guard normalize(lines[i].text).contains(first) else { continue }
        var joined = ""
        var span: [OcrLine] = []
        for j in i..<min(i + 4, lines.count) {
            joined = joined.isEmpty ? normalize(lines[j].text) : joined + " " + normalize(lines[j].text)
            span.append(lines[j])
            if joined.contains(q) { return span.map { toGlobal($0.box, $0.frame) } }
            if joined.count > q.count + 200 { break }
        }
    }
    return []
}

/// The text visible on screen right now (from the last OCR pass), for the
/// lesson prompt: the model quotes only from this when it marks the screen.
func screenText(limit: Int) -> String {
    ocrLock.lock(); let lines = lastOcr; ocrLock.unlock()
    var out = ""
    for l in lines {
        if out.count + l.text.count > limit { break }
        out += l.text + "\n"
    }
    return out
}

// MARK: - PDF context

func pdfContext(path: String, selection: String) -> [String: Any] {
    let url = path.hasPrefix("file://") ? URL(string: path)! : URL(fileURLWithPath: path)
    guard let doc = PDFDocument(url: url) else { return ["error": "cannot open pdf"] }
    let title = (doc.documentAttributes?[PDFDocumentAttribute.titleAttribute] as? String).flatMap { $0.isEmpty ? nil : $0 }
        ?? url.deletingPathExtension().lastPathComponent
    let pageTexts: [String] = (0..<doc.pageCount).map { doc.page(at: $0)?.string ?? "" }
    let needle = normalize(selection)
    var pageIndex = -1
    for (i, t) in pageTexts.enumerated() where !needle.isEmpty {
        if normalize(t).contains(needle) { pageIndex = i; break }
    }
    if pageIndex < 0 { pageIndex = 0 }
    let pageText = pageTexts[pageIndex]
    let flat = normalize(pageText)
    var before = flat
    var after = ""
    if let r = flat.range(of: needle) {
        before = String(flat[flat.startIndex..<r.lowerBound])
        after = String(flat[r.upperBound...])
    }
    // Prepend tail of previous page so short pages still give enough context.
    if pageIndex > 0 { before = normalize(pageTexts[pageIndex - 1]).suffix(4000) + " " + before }
    let earlier = pageTexts[0..<max(0, pageIndex - 1)].joined(separator: "\n")
    return [
        "title": title,
        "pages": doc.pageCount,
        "pageIndex": pageIndex,
        "before": before,
        "after": after,
        "earlier": String(earlier.prefix(60_000)),
    ]
}

// MARK: - Natural-voice playback (WAV files from Kokoro, played in order)

final class AudioQueue: NSObject, AVAudioPlayerDelegate {
    // A step arrives as one or more sentence files; only its first file
    // announces speech_start and only its last announces speech_end.
    var items: [(uid: String, url: URL?, first: Bool, last: Bool)] = []
    var player: AVAudioPlayer?
    var currentUid = ""
    var currentLast = true
    var paused = false

    func enqueue(uid: String, path: String, first: Bool, last: Bool) {
        items.append((uid, path.isEmpty ? nil : URL(fileURLWithPath: path), first, last))
        if player == nil && !paused { next() }
    }

    func next() {
        player = nil
        while !items.isEmpty {
            let item = items.removeFirst()
            guard let url = item.url, let p = try? AVAudioPlayer(contentsOf: url) else {
                if item.first { emit(["event": "speech_start", "uid": item.uid]) }
                if item.last { emit(["event": "speech_end", "uid": item.uid]) }
                continue
            }
            p.delegate = self
            currentUid = item.uid
            currentLast = item.last
            player = p
            p.prepareToPlay()
            p.play()
            if item.first { emit(["event": "speech_start", "uid": item.uid]) }
            return
        }
    }

    func audioPlayerDidFinishPlaying(_ p: AVAudioPlayer, successfully: Bool) {
        guard p === player else { return }
        if currentLast { emit(["event": "speech_end", "uid": currentUid]) }
        player = nil
        // A short breath between steps (as with the built-in voice), a shorter one between sentences.
        DispatchQueue.main.asyncAfter(deadline: .now() + (currentLast ? 0.12 : 0.04)) {
            if self.player == nil && !self.paused { self.next() }
        }
    }

    func stop() {
        items.removeAll()
        paused = false
        if let p = player {
            p.stop()
            emit(["event": "speech_cancel", "uid": currentUid])
        }
        player = nil
    }

    func pause() {
        paused = true
        player?.pause()
    }

    func resume() {
        paused = false
        if let p = player { p.play() } else { next() }
    }
}

let audio = AudioQueue()

// MARK: - Output route (speakers or headphones)

/// Where Maven's voice comes out. With speakers the microphone hears it, so
/// Maven must not listen for interruptions while it talks; with headphones it can.
func outputRoute() -> [String: Any] {
    var dev = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var addr = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultOutputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &dev) == noErr else { return ["headphones": false, "name": ""] }

    var name: CFString = "" as CFString
    size = UInt32(MemoryLayout<CFString>.size)
    addr.mSelector = kAudioObjectPropertyName
    _ = withUnsafeMutablePointer(to: &name) { AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, $0) }
    let label = (name as String)

    var transport = UInt32(0)
    size = UInt32(MemoryLayout<UInt32>.size)
    addr.mSelector = kAudioDevicePropertyTransportType
    _ = AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, &transport)

    var headphones = false
    if transport == kAudioDeviceTransportTypeBuiltIn {
        // The built-in output is either the speakers or the headphone jack.
        var source = UInt32(0)
        size = UInt32(MemoryLayout<UInt32>.size)
        addr.mSelector = kAudioDevicePropertyDataSource
        addr.mScope = kAudioDevicePropertyScopeOutput
        if AudioObjectGetPropertyData(dev, &addr, 0, nil, &size, &source) == noErr {
            headphones = source == 0x6864706E // 'hdpn'
        }
    } else if transport == kAudioDeviceTransportTypeBluetooth || transport == kAudioDeviceTransportTypeBluetoothLE {
        let l = label.lowercased()
        headphones = ["airpods", "headphone", "earbud", "buds", "beats", "earphone", "headset", "wh-", "wf-", "qc", "jabra", "pods"].contains { l.contains($0) }
    } else if transport == kAudioDeviceTransportTypeUSB {
        let l = label.lowercased()
        headphones = ["headphone", "headset", "earphone"].contains { l.contains($0) }
    }
    return ["headphones": headphones, "name": label]
}

// MARK: - Speech (AVSpeechSynthesizer)

final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    let synth = AVSpeechSynthesizer()
    var uids: [ObjectIdentifier: String] = [:]

    override init() {
        super.init()
        synth.delegate = self
    }

    func bestVoice(_ id: String?) -> AVSpeechSynthesisVoice? {
        if let id, !id.isEmpty, let v = AVSpeechSynthesisVoice(identifier: id) { return v }
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { $0.language.hasPrefix("en") }
        let ranked = voices.sorted { a, b in
            if a.quality.rawValue != b.quality.rawValue { return a.quality.rawValue > b.quality.rawValue }
            return (a.language == "en-US" ? 1 : 0) > (b.language == "en-US" ? 1 : 0)
        }
        return ranked.first ?? AVSpeechSynthesisVoice(language: "en-US")
    }

    func speak(uid: String, text: String, rate: Double, voice: String?) {
        let u = AVSpeechUtterance(string: text)
        u.voice = bestVoice(voice)
        // 0.8–1.5× of the default rate; AVSpeech's scale is 0…1 with 0.5 as normal.
        u.rate = min(AVSpeechUtteranceMaximumSpeechRate, max(AVSpeechUtteranceMinimumSpeechRate, Float(0.5 * rate)))
        u.postUtteranceDelay = 0.12
        uids[ObjectIdentifier(u)] = uid
        synth.speak(u)
    }

    func stop() {
        synth.stopSpeaking(at: .immediate)
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didStart u: AVSpeechUtterance) {
        emit(["event": "speech_start", "uid": uids[ObjectIdentifier(u)] ?? ""])
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        emit(["event": "speech_end", "uid": uids.removeValue(forKey: ObjectIdentifier(u)) ?? ""])
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, didCancel u: AVSpeechUtterance) {
        emit(["event": "speech_cancel", "uid": uids.removeValue(forKey: ObjectIdentifier(u)) ?? ""])
    }

    func speechSynthesizer(_ s: AVSpeechSynthesizer, willSpeakRangeOfSpeechString r: NSRange, utterance u: AVSpeechUtterance) {
        emit(["event": "speech_word", "uid": uids[ObjectIdentifier(u)] ?? "", "loc": r.location])
    }
}

let speaker = Speaker()

// MARK: - Scroll watch (clears annotations when the page moves)

var scrollMonitor: Any?
var lastScroll = Date.distantPast

func setScrollWatch(_ on: Bool) {
    if on, scrollMonitor == nil {
        scrollMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel]) { _ in
            if Date().timeIntervalSince(lastScroll) > 0.3 {
                lastScroll = Date()
                emit(["event": "scroll"])
            }
        }
    } else if !on, let m = scrollMonitor {
        NSEvent.removeMonitor(m)
        scrollMonitor = nil
    }
}

// MARK: - Ctrl+Option chord (start the lasso)

// Pressing Control+Option together, with no other key, starts MAVEN's lasso.
// Needs Accessibility (global key monitors); reinstalled once that is granted.
var chordMonitors: [Any] = []
var chordDown = false
var chordSpoiled = false
var chordTrusted = false
/// The chord woke Maven: letting go of the keys is reported too (hold to talk).
var chordFired = false

func handleFlags(_ flags: NSEvent.ModifierFlags) {
    let f = flags.intersection([.control, .option, .command, .shift])
    if f == [.control, .option] {
        if !chordDown {
            chordDown = true
            chordSpoiled = false
            // Held for a quarter second with no other key: a slower Ctrl+Option+key
            // shortcut shouldn't wake Maven.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                if chordDown && !chordSpoiled {
                    chordSpoiled = true
                    chordFired = true
                    let p = NSEvent.mouseLocation
                    emit(["event": "chord", "x": p.x, "y": p.y])
                }
            }
        }
    } else {
        if chordDown && !f.isEmpty { chordSpoiled = true }
        chordDown = false
        if chordFired {
            chordFired = false
            emit(["event": "chord_up"])
        }
    }
}

func installChord() {
    for m in chordMonitors { NSEvent.removeMonitor(m) }
    chordMonitors = []
    if let m = NSEvent.addGlobalMonitorForEvents(matching: .flagsChanged, handler: { handleFlags($0.modifierFlags) }) { chordMonitors.append(m) }
    if let m = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: { _ in if chordDown { chordSpoiled = true } }) { chordMonitors.append(m) }
    chordTrusted = AXIsProcessTrusted()
}

// MARK: - Listen: say which part you want (on-device speech recognition)

// After a selection or a circle, Maven listens briefly. Live text and the mic
// level stream out as events; it ends on its own after a short pause once you
// have spoken, or if you say nothing at all, or when told to stop.
// Your vocabulary: terms the recogniser should expect (IDOR, SameSite…) and
// corrections for what it still gets wrong ("i door" -> "IDOR"). Sent by the
// app from your glossary, profile, recent topics and the page you're on.
var voiceHints: [String] = []
var voiceFixes: [(NSRegularExpression, String)] = []

func applyFixes(_ text: String) -> String {
    var t = text
    for (re, to) in voiceFixes {
        t = re.stringByReplacingMatches(in: t, range: NSRange(t.startIndex..., in: t), withTemplate: to)
    }
    return t
}

func setVoiceWords(hints: [String], fixes: [[String]]) {
    voiceHints = Array(hints.prefix(100))
    voiceFixes = fixes.compactMap { pair in
        guard pair.count == 2, !pair[0].trimmingCharacters(in: .whitespaces).isEmpty else { return nil }
        let words = pair[0].split(whereSeparator: { $0 == " " }).map { NSRegularExpression.escapedPattern(for: String($0)) }
        // Whole words, any case, any spacing; a plural "s" carries over ("i doors" -> "IDORs").
        guard let re = try? NSRegularExpression(pattern: "\\b" + words.joined(separator: "[\\s-]+") + "(s?)\\b", options: [.caseInsensitive]) else { return nil }
        return (re, NSRegularExpression.escapedTemplate(for: pair[1]) + "$1")
    }
}

/// Did the recogniser start a new transcript (after a pause) instead of refining
/// the one it had? The new one is shorter and doesn't begin where the old one did.
func segmentRestarted(prev: String, next: String, quietFor: TimeInterval) -> Bool {
    let key = { (s: String) in s.lowercased().filter { $0.isLetter || $0.isNumber } }
    let first = key(prev.split(separator: " ").first.map(String.init) ?? "")
    return !prev.isEmpty && !next.isEmpty && quietFor >= 1.2 && next.count < prev.count && !first.isEmpty && !key(next).hasPrefix(first)
}

final class Listener {
    let engine = AVAudioEngine()
    var request: SFSpeechAudioBufferRecognitionRequest?
    /// The audio thread appends to whichever request is current (it changes on a restart).
    let requestLock = NSLock()
    var task: SFSpeechRecognitionTask?
    var recognizer: SFSpeechRecognizer?
    /// Everything heard so far: finished segments plus the one being recognised.
    var text = ""
    var committed = ""
    var segment = ""
    var lastChange = Date()
    var started = Date()
    var heard = false
    var timer: Timer?
    var running = false
    var quietLimit = 2.6
    var pauseLimit = 1.3
    var maxTotal = 14.0
    /// Push to talk: the key is held, so no pause ends it; letting go does.
    var hold = false
    /// Letting go: the audio has ended and the last words are being recognised.
    var finishing = false
    /// Which recognition task is current: callbacks from older ones are ignored.
    var taskGen = 0
    var restarts: [Date] = []
    var finishReason = "done"
    /// Who asked for this session ("assist-3", "dict-7"…). Every event carries
    /// it, so a listener that was replaced can never receive another session's
    /// words or silence.
    var sid = ""

    func start(quiet: Double, pause: Double, total: Double, sid newSid: String, hold holding: Bool = false) -> String? {
        // Tell whoever was listening before that their session is over.
        stop(reason: "replaced")
        sid = newSid
        let mine = newSid
        guard let rec = SFSpeechRecognizer(locale: Locale(identifier: "en-US")) ?? SFSpeechRecognizer(), rec.isAvailable else {
            return "speech recognition is not available"
        }
        recognizer = rec
        quietLimit = quiet; pauseLimit = pause; maxTotal = total; hold = holding
        text = ""; committed = ""; segment = ""; heard = false; finishing = false; restarts = []; started = Date(); lastChange = Date()
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        input.removeTap(onBus: 0)
        var lastLevel = Date.distantPast
        input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buf, _ in
            guard let self else { return }
            self.requestLock.lock()
            let req = self.request
            self.requestLock.unlock()
            req?.append(buf)
            if Date().timeIntervalSince(lastLevel) > 0.06, let ch = buf.floatChannelData?[0] {
                lastLevel = Date()
                var sum: Float = 0
                let n = Int(buf.frameLength)
                for i in 0..<n { sum += ch[i] * ch[i] }
                let rms = sqrt(sum / Float(max(n, 1)))
                emit(["event": "listen_level", "level": min(1, Double(rms) * 14), "sid": mine])
            }
        }
        newTask()
        engine.prepare()
        do { try engine.start() } catch {
            input.removeTap(onBus: 0)
            requestLock.lock(); request = nil; requestLock.unlock()
            task?.cancel(); task = nil
            return "microphone unavailable: \(error.localizedDescription)"
        }
        running = true
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            guard let self, self.running, !self.finishing else { return }
            let now = Date()
            if now.timeIntervalSince(self.started) > self.maxTotal { self.stop(reason: "max") }
            else if self.hold {
                // Held, but nothing at all for a long while: the key was probably let go unseen.
                if !self.heard && now.timeIntervalSince(self.started) > 25 { self.stop(reason: "quiet") }
                else if self.heard && now.timeIntervalSince(self.lastChange) > 15 { self.stop(reason: "pause") }
            }
            else if !self.heard && now.timeIntervalSince(self.started) > self.quietLimit { self.stop(reason: "quiet") }
            else if self.heard && now.timeIntervalSince(self.lastChange) > self.pauseLimit { self.stop(reason: "pause") }
        }
        return nil
    }

    /// A fresh recognition request (at the start, and when the recogniser ends a
    /// segment on its own while the key is still held).
    func newTask() {
        guard let rec = recognizer else { return }
        let mine = sid
        taskGen += 1
        let gen = taskGen
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if rec.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
        req.contextualStrings = voiceHints
        requestLock.lock(); request = req; requestLock.unlock()
        task = rec.recognitionTask(with: req) { [weak self] result, error in
            guard let self else { return }
            if let r = result {
                let t = applyFixes(r.bestTranscription.formattedString)
                let final = r.isFinal
                DispatchQueue.main.async {
                    guard self.sid == mine, self.taskGen == gen else { return }
                    self.heardText(t, mine: mine)
                    if final { self.segmentEnded(mine: mine) }
                }
            } else if error != nil {
                DispatchQueue.main.async {
                    guard self.sid == mine, self.taskGen == gen else { return }
                    self.segmentEnded(mine: mine)
                }
            }
        }
    }

    func heardText(_ t: String, mine: String) {
        // An empty partial says nothing (and must not wipe what was heard).
        guard sid == mine, running, !t.isEmpty else { return }
        // Some recognisers start over after a pause: the earlier words vanish
        // from the transcript. Keep them as a finished segment. A rewrite while
        // talking ("eye door" -> "IDOR") comes without a pause and is kept as is.
        let prev = segment
        if segmentRestarted(prev: prev, next: t, quietFor: Date().timeIntervalSince(lastChange)) {
            committed = (committed + " " + prev).trimmingCharacters(in: .whitespaces)
        }
        segment = t
        let full = (committed + " " + segment).trimmingCharacters(in: .whitespaces)
        if full != text {
            text = full
            heard = heard || !full.isEmpty
            lastChange = Date()
            emit(["event": "listen_partial", "text": full, "sid": mine])
        }
    }

    func segmentEnded(mine: String) {
        guard sid == mine, running else { return }
        if finishing { stop(reason: finishReason); return }
        if hold {
            // Still held: keep listening in a new segment (unless the recogniser keeps failing).
            let now = Date()
            restarts = restarts.filter { now.timeIntervalSince($0) < 3 } + [now]
            if restarts.count > 5 { stop(reason: heard ? "final" : "error"); return }
            committed = (committed + " " + segment).trimmingCharacters(in: .whitespaces)
            segment = ""
            taskGen += 1 // the old task's last callbacks are ignored
            task?.cancel()
            newTask()
            return
        }
        stop(reason: heard ? "final" : "error")
    }

    /// Switch a running session between push-to-talk and hands-free.
    func update(hold holding: Bool, quiet: Double?, pause: Double?) {
        guard running, !finishing else { return }
        hold = holding
        if let q = quiet { quietLimit = q }
        if let p = pause { pauseLimit = p }
        // The waiting starts now.
        if !heard { started = Date() }
        lastChange = Date()
    }

    /// Done talking (the key was let go): stop recording, then wait briefly for the last words.
    func finish(reason: String) {
        guard running, !finishing else { return }
        finishing = true
        finishReason = reason
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        requestLock.lock(); let req = request; requestLock.unlock()
        req?.endAudio()
        let mine = sid
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            guard let self, self.sid == mine, self.running else { return }
            self.stop(reason: reason)
        }
    }

    func stop(reason: String, emitEnd: Bool = true) {
        let was = running
        running = false
        finishing = false
        timer?.invalidate(); timer = nil
        if engine.isRunning { engine.stop() }
        engine.inputNode.removeTap(onBus: 0)
        requestLock.lock(); let req = request; request = nil; requestLock.unlock()
        req?.endAudio()
        taskGen += 1
        task?.cancel(); task = nil
        if was && emitEnd { emit(["event": "listen_end", "text": text, "reason": reason, "sid": sid]) }
    }
}
let listener = Listener()

func listenAuthorization(_ done: @escaping (String?) -> Void) {
    SFSpeechRecognizer.requestAuthorization { status in
        guard status == .authorized else { return done("speech recognition not allowed") }
        AVCaptureDevice.requestAccess(for: .audio) { ok in done(ok ? nil : "microphone not allowed") }
    }
}

// MARK: - Lasso pointer tracking

// While the lasso is open, report the real pointer (global points, top-left
// origin) and button state straight from macOS, so the dot and the circle
// follow the actual cursor no matter how the overlay window receives events.
var lassoMonitors: [Any] = []
var lastLassoMove = Date.distantPast

func topLeft(_ p: NSPoint) -> (Double, Double) {
    let h = NSScreen.screens.first?.frame.height ?? 0
    return (Double(p.x), Double(h - p.y))
}

func emitPtr(_ kind: String) {
    let (x, y) = topLeft(NSEvent.mouseLocation)
    emit(["event": "lasso_ptr", "kind": kind, "x": x, "y": y, "t": Date().timeIntervalSince1970 * 1000])
}

/// Hide the system arrow while circling, so only Maven's coloured arrow shows.
/// A background process may only hide the cursor after setting the window
/// server's "SetsCursorInBackground" property on its connection (the same
/// trick screen-annotation apps use). Hide/show calls are counted by macOS, so
/// keep them balanced; if this process exits, macOS shows the cursor again.
var cursorHidden = false
var lassoGen = 0
func setSystemCursorHidden(_ hide: Bool) {
    guard hide != cursorHidden else { return }
    if hide {
        typealias DefaultConnection = @convention(c) () -> Int32
        typealias SetProperty = @convention(c) (Int32, Int32, CFString, CFTypeRef) -> Int32
        let cg = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY)
        if let a = dlsym(cg, "_CGSDefaultConnection"), let b = dlsym(cg, "CGSSetConnectionProperty") {
            let cid = unsafeBitCast(a, to: DefaultConnection.self)()
            _ = unsafeBitCast(b, to: SetProperty.self)(cid, cid, "SetsCursorInBackground" as CFString, kCFBooleanTrue)
        }
        CGDisplayHideCursor(CGMainDisplayID())
    } else {
        CGDisplayShowCursor(CGMainDisplayID())
    }
    cursorHidden = hide
}

func setLassoTracking(_ on: Bool) {
    for m in lassoMonitors { NSEvent.removeMonitor(m) }
    lassoMonitors = []
    setSystemCursorHidden(on)
    lassoGen += 1
    guard on else { return }
    // Safety net: never leave the arrow hidden if the app forgets to stop.
    let gen = lassoGen
    DispatchQueue.main.asyncAfter(deadline: .now() + 90) {
        if lassoGen == gen { setLassoTracking(false); emitPtr("cancel") }
    }
    emitPtr("move")
    let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDown, .leftMouseDragged, .leftMouseUp, .rightMouseDown]
    if let m = NSEvent.addGlobalMonitorForEvents(matching: mask, handler: { e in
        switch e.type {
        case .leftMouseDown: emitPtr("down")
        case .leftMouseUp: emitPtr("up")
        case .rightMouseDown: emitPtr("cancel")
        case .leftMouseDragged: emitPtr("drag")
        default:
            if Date().timeIntervalSince(lastLassoMove) > 0.012 { lastLassoMove = Date(); emitPtr("move") }
        }
    }) { lassoMonitors.append(m) }
}

// MARK: - Snap: capture a circled screen region and read it

func pointInPolygon(_ p: CGPoint, _ poly: [CGPoint]) -> Bool {
    guard poly.count >= 3 else { return true }
    var inside = false
    var j = poly.count - 1
    for i in 0..<poly.count {
        let a = poly[i], b = poly[j]
        if (a.y > p.y) != (b.y > p.y), p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x { inside.toggle() }
        j = i
    }
    return inside
}

func jpegBase64(_ image: CGImage, maxSide: CGFloat) -> String {
    let w = CGFloat(image.width), h = CGFloat(image.height)
    let k = min(1, maxSide / max(w, h))
    let tw = Int(w * k), th = Int(h * k)
    var out = image
    if k < 1, let ctx = CGContext(data: nil, width: tw, height: th, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) {
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: tw, height: th))
        if let scaled = ctx.makeImage() { out = scaled }
    }
    let rep = NSBitmapImageRep(cgImage: out)
    return rep.representation(using: .jpeg, properties: [.compressionFactor: 0.85])?.base64EncodedString() ?? ""
}

func ocrLines(_ image: CGImage, frame: CGRect) throws -> [OcrLine] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    var lines: [OcrLine] = []
    for obs in request.results ?? [] {
        guard let top = obs.topCandidates(1).first else { continue }
        lines.append(OcrLine(observation: top, text: top.string, frame: frame, box: obs.boundingBox))
    }
    lines.sort { a, b in
        if abs(a.box.maxY - b.box.maxY) > 0.01 { return a.box.maxY > b.box.maxY }
        return a.box.minX < b.box.minX
    }
    return lines
}

/// rect and poly are global points, top-left origin. MAVEN's own windows are left out.
func snap(rect: CGRect, poly: [CGPoint]) async throws -> [String: Any] {
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    let center = CGPoint(x: rect.midX, y: rect.midY)
    guard let display = content.displays.first(where: { $0.frame.contains(center) }) ?? content.displays.first else {
        throw NSError(domain: "maven", code: 2, userInfo: [NSLocalizedDescriptionKey: "no display"])
    }
    let mine = content.applications.filter { $0.processID == getppid() || $0.processID == getpid() }
    let filter = SCContentFilter(display: display, excludingApplications: mine, exceptingWindows: [])
    let scale = CGFloat(filter.pointPixelScale)
    let local = rect.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
        .intersection(CGRect(origin: .zero, size: display.frame.size))
    guard local.width >= 4, local.height >= 4 else { throw NSError(domain: "maven", code: 3, userInfo: [NSLocalizedDescriptionKey: "empty region"]) }
    let cfg = SCStreamConfiguration()
    cfg.sourceRect = local
    cfg.width = Int(local.width * scale)
    cfg.height = Int(local.height * scale)
    cfg.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)

    let gframe = CGRect(x: display.frame.minX + local.minX, y: display.frame.minY + local.minY, width: local.width, height: local.height)
    let lines = try ocrLines(image, frame: gframe)
    let inside = lines.filter { line in
        let g = toGlobal(line.box, line.frame)
        return pointInPolygon(CGPoint(x: g["x"]! + g["w"]! / 2, y: g["y"]! + g["h"]! / 2), poly)
    }
    ocrLock.withLock { lastOcr = lines }

    // Read the rest of the display in the background, so marks can point anywhere on it.
    let fullFilter = filter
    Task.detached {
        let fc = SCStreamConfiguration()
        fc.width = Int(display.frame.width * scale)
        fc.height = Int(display.frame.height * scale)
        fc.showsCursor = false
        if let full = try? await SCScreenshotManager.captureImage(contentFilter: fullFilter, configuration: fc),
           let all = try? ocrLines(full, frame: display.frame) {
            ocrLock.withLock { lastOcr = all }
        }
    }
    let pick = inside.isEmpty ? lines : inside
    return ["image": jpegBase64(image, maxSide: 1280), "mime": "image/jpeg",
            "text": pick.map { $0.text }.joined(separator: "\n"),
            "around": lines.map { $0.text }.joined(separator: "\n"),
            "lines": pick.count]
}

// MARK: - Dispatch

func handle(_ msg: [String: Any]) {
    let id = msg["id"] ?? 0
    let cmd = msg["cmd"] as? String ?? ""
    switch cmd {
    case "ping":
        reply(id, "pong")
    case "permissions":
        let prompt = msg["prompt"] as? Bool ?? false
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
        let ax = AXIsProcessTrustedWithOptions(opts)
        var screen = CGPreflightScreenCaptureAccess()
        if prompt && !screen { screen = CGRequestScreenCaptureAccess() }
        reply(id, ["accessibility": ax, "screenRecording": screen])
    case "frontmost":
        reply(id, appInfo(frontmostApp()))
    case "capture":
        let allowClip = msg["clipboard"] as? Bool ?? true
        let pid = (msg["pid"] as? Int).map { pid_t($0) }
        reply(id, capture(allowClipboard: allowClip, pid: pid))
    case "ocr":
        let pid = pid_t(msg["pid"] as? Int ?? Int(frontmostApp()?.processIdentifier ?? 0))
        Task {
            do { reply(id, try await runOcr(pid: pid)) } catch { fail(id, error.localizedDescription) }
        }
    case "locate":
        let quotes = msg["texts"] as? [String] ?? []
        reply(id, quotes.map { locate($0) })
    case "fixText":
        reply(id, applyFixes(msg["text"] as? String ?? ""))
    case "setVoiceWords":
        let hints = msg["hints"] as? [String] ?? []
        let fixes = msg["fixes"] as? [[String]] ?? []
        DispatchQueue.main.async { setVoiceWords(hints: hints, fixes: fixes) }
        reply(id, true)
    case "screenText":
        reply(id, screenText(limit: msg["limit"] as? Int ?? 3500))
    case "clearOcr":
        ocrLock.lock(); lastOcr = []; ocrLock.unlock()
        reply(id, true)
    case "pdf":
        reply(id, pdfContext(path: msg["path"] as? String ?? "", selection: msg["selection"] as? String ?? ""))
    case "voices":
        let list = AVSpeechSynthesisVoice.speechVoices().map {
            ["id": $0.identifier, "name": $0.name, "lang": $0.language,
             "quality": $0.quality == .premium ? "premium" : $0.quality == .enhanced ? "enhanced" : "default"]
        }
        reply(id, list)
    case "speak":
        DispatchQueue.main.async {
            speaker.speak(uid: msg["uid"] as? String ?? "", text: msg["text"] as? String ?? "",
                          rate: msg["rate"] as? Double ?? 1.0, voice: msg["voice"] as? String)
        }
        reply(id, true)
    case "playAudio":
        let uid = msg["uid"] as? String ?? "", path = msg["path"] as? String ?? ""
        let first = msg["first"] as? Bool ?? true, last = msg["last"] as? Bool ?? true
        DispatchQueue.main.async { audio.enqueue(uid: uid, path: path, first: first, last: last) }
        reply(id, true)
    case "stopSpeech":
        DispatchQueue.main.async { speaker.stop(); audio.stop() }
        reply(id, true)
    case "pauseSpeech":
        DispatchQueue.main.async { _ = speaker.synth.pauseSpeaking(at: .word); audio.pause() }
        reply(id, true)
    case "resumeSpeech":
        DispatchQueue.main.async { _ = speaker.synth.continueSpeaking(); audio.resume() }
        reply(id, true)
    case "listen":
        let quiet = msg["quiet"] as? Double ?? 2.6, pause = msg["pause"] as? Double ?? 1.3, total = msg["max"] as? Double ?? 14
        let hold = msg["hold"] as? Bool ?? false
        listenAuthorization { err in
            DispatchQueue.main.async {
                if let err { fail(id, err); return }
                if let e = listener.start(quiet: quiet, pause: pause, total: total, sid: msg["sid"] as? String ?? "", hold: hold) { fail(id, e) } else { reply(id, true) }
            }
        }
    case "listenUpdate":
        // The key was let go quickly (a tap): keep listening hands-free. Only for that session.
        let only = msg["sid"] as? String
        DispatchQueue.main.async {
            if only == nil || only == listener.sid {
                listener.update(hold: msg["hold"] as? Bool ?? false, quiet: msg["quiet"] as? Double, pause: msg["pause"] as? Double)
            }
        }
        reply(id, true)
    case "outputRoute":
        reply(id, outputRoute())
    case "activate":
        // Give keyboard focus back to the app you were in once the circling layer is gone.
        let pid = pid_t(msg["pid"] as? Int ?? 0)
        DispatchQueue.main.async { _ = NSRunningApplication(processIdentifier: pid)?.activate(options: []) }
        reply(id, true)
    case "stopListen":
        // With a sid, only stop that session (an old "stop" must not end a newer one).
        // "done" and "release" end cleanly: the recogniser gets to finish the last words.
        let only = msg["sid"] as? String
        let why = msg["reason"] as? String ?? "stopped"
        DispatchQueue.main.async {
            if only == nil || only == listener.sid {
                if why == "done" || why == "release" { listener.finish(reason: why) } else { listener.stop(reason: why) }
            }
        }
        reply(id, true)
    case "lassoTrack":
        let on = msg["on"] as? Bool ?? false
        DispatchQueue.main.async { setLassoTracking(on) }
        reply(id, AXIsProcessTrusted())
    case "snap":
        let r = CGRect(x: msg["x"] as? Double ?? 0, y: msg["y"] as? Double ?? 0, width: msg["w"] as? Double ?? 0, height: msg["h"] as? Double ?? 0)
        let poly = (msg["poly"] as? [[Double]] ?? []).compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil }
        Task {
            do { reply(id, try await snap(rect: r, poly: poly)) } catch { fail(id, error.localizedDescription) }
        }
    case "watchScroll":
        let on = msg["on"] as? Bool ?? false
        DispatchQueue.main.async { setScrollWatch(on) }
        reply(id, true)
    default:
        fail(id, "unknown command \(cmd)")
    }
}

// stdin reader on a background thread; the main thread runs the AppKit loop
// (needed for speech delegate callbacks and global event monitors).
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
        DispatchQueue.global(qos: .userInitiated).async { handle(obj) }
    }
    exit(0) // parent closed stdin → quit with it
}

DispatchQueue.main.async { installChord() }
// Accessibility may be granted later: reinstall the key monitors when it is.
Timer.scheduledTimer(withTimeInterval: 4, repeats: true) { _ in
    if AXIsProcessTrusted() != chordTrusted { installChord() }
}
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
emit(["event": "ready"])
app.run()
