// screen.swift — the page Maven teaches from, and keeping marks on it.
//
// Maven reads the window you're looking at (ScreenCaptureKit + Vision) and
// keeps what it read as a "page": every line of text with a number that
// never changes while you stay on it (the lesson prompt lists them as
// "[12] ..."), grouped into paragraphs, plus the pictures between them
// ("[F1] ..."). Marks are placed on that page precisely: the exact words, with
// their edges pulled onto the ink.
//
// A tracker keeps the marks on the content when it moves. While marks are up
// it watches the window through a light ScreenCaptureKit stream (frames come
// only when something changes) and measures, frame by frame, how far the
// content scrolled, so a highlight rides along with its words. When scrolling
// stops, the window is read again and every mark is checked against the words
// themselves: nudged back if the estimate drifted, moved if the page reflowed,
// hidden if its words are gone (and shown again when they come back).
//
// Coordinates are global screen points with a top-left origin (as in
// CGWindowList and Accessibility). "Page space" is where things were when the
// page was first read; `delta` (the content's scroll plus the window's own
// moves) maps page space to where things are now.

import AppKit
import ApplicationServices
import CoreMedia
import CoreText
import CoreVideo
import ScreenCaptureKit
import Vision

// MARK: - Small helpers

func rectJSON(_ r: CGRect) -> [String: Double] {
    let f = { (v: CGFloat) in (Double(v) * 100).rounded() / 100 }
    return ["x": f(r.minX), "y": f(r.minY), "w": f(r.width), "h": f(r.height)]
}

func rectArr(_ r: CGRect) -> [Double] {
    [r.minX, r.minY, r.width, r.height].map { (Double($0) * 100).rounded() / 100 }
}

func rectFrom(_ v: Any?) -> CGRect? {
    if let d = v as? [String: Any], let x = d["x"] as? Double, let y = d["y"] as? Double,
       let w = d["w"] as? Double, let h = d["h"] as? Double {
        return CGRect(x: x, y: y, width: w, height: h)
    }
    if let a = v as? [Double], a.count == 4 { return CGRect(x: a[0], y: a[1], width: a[2], height: a[3]) }
    return nil
}

func unionAll(_ rs: [CGRect]) -> CGRect {
    rs.dropFirst().reduce(rs.first ?? .zero) { $0.union($1) }
}

func cgRect(_ dict: Any?) -> CGRect? {
    guard let d = dict as? NSDictionary else { return nil }
    return CGRect(dictionaryRepresentation: d as CFDictionary)
}

/// Where you were last looking: the selected text, or the middle of what you
/// circled. Breaks ties when the same words appear twice on screen.
var focusRect: CGRect?
var focusAt = Date.distantPast
let focusLock = NSLock()

func setFocus(_ r: CGRect) {
    focusLock.lock(); focusRect = r; focusAt = Date(); focusLock.unlock()
}

func recentFocus() -> CGRect? {
    focusLock.lock(); defer { focusLock.unlock() }
    return Date().timeIntervalSince(focusAt) < 900 ? focusRect : nil
}

// MARK: - Text folded for matching

/// Text folded for matching (lowercase, plain quotes and dashes, ligatures
/// spelled out, single spaces), with the offset of the character each folded
/// character came from, so a match maps back onto the words Vision read.
struct Folded {
    var chars: [Character] = []
    var from: [Int] = []
}

func fold(_ s: String) -> Folded {
    var out = Folded()
    var lastSpace = true
    for (i, ch) in s.enumerated() {
        if ch.isWhitespace {
            if !lastSpace { out.chars.append(" "); out.from.append(i); lastSpace = true }
            continue
        }
        let piece: String
        switch ch {
        case "\u{2018}", "\u{2019}", "\u{201A}", "\u{2032}", "`": piece = "'"
        case "\u{201C}", "\u{201D}", "\u{201E}", "\u{2033}": piece = "\""
        case "\u{2010}", "\u{2011}", "\u{2012}", "\u{2013}", "\u{2014}", "\u{2212}": piece = "-"
        case "\u{FB00}": piece = "ff"
        case "\u{FB01}": piece = "fi"
        case "\u{FB02}": piece = "fl"
        case "\u{FB03}": piece = "ffi"
        case "\u{FB04}": piece = "ffl"
        case "\u{00AD}": continue // soft hyphen
        default: piece = String(ch).lowercased()
        }
        for c in piece { out.chars.append(c); out.from.append(i) }
        lastSpace = false
    }
    if out.chars.last == " " { out.chars.removeLast(); out.from.removeLast() }
    return out
}

func isWordChar(_ c: Character) -> Bool { c.isLetter || c.isNumber }

/// Where `q` occurs inside `t`, allowing up to `maxEdits` typos (OCR and the
/// model disagree on a letter now and then). Every occurrence, best first,
/// as (start, end, edits) with `end` exclusive.
func approxFind(_ q: [Character], in t: [Character], maxEdits: Int) -> [(start: Int, end: Int, edits: Int)] {
    let m = q.count, n = t.count
    guard m > 0, n > 0 else { return [] }
    var col = Array(0...m)
    var st = [Int](repeating: 0, count: m + 1)
    var hits: [(start: Int, end: Int, edits: Int)] = []
    for j in 1...n {
        var diag = col[0], diagSt = st[0]
        col[0] = 0
        st[0] = j
        let tc = t[j - 1]
        for i in 1...m {
            let up = col[i], upSt = st[i]
            var best = diag + (q[i - 1] == tc ? 0 : 1)
            var bestSt = diagSt
            if col[i - 1] + 1 < best { best = col[i - 1] + 1; bestSt = st[i - 1] }
            if up + 1 < best { best = up + 1; bestSt = upSt }
            diag = up
            diagSt = upSt
            col[i] = best
            st[i] = bestSt
        }
        if col[m] <= maxEdits { hits.append((st[m], j, col[m])) }
    }
    // Neighbouring ends belong to one occurrence: keep the best of each.
    var out: [(start: Int, end: Int, edits: Int)] = []
    for h in hits.sorted(by: { $0.edits != $1.edits ? $0.edits < $1.edits : ($0.end - $0.start) > ($1.end - $1.start) }) {
        if out.contains(where: { h.start < $0.end && $0.start < h.end }) { continue }
        out.append(h)
    }
    return out
}

func allowedEdits(_ n: Int) -> Int {
    n < 6 ? 0 : n < 12 ? 1 : Int((Double(n) * 0.15).rounded(.down))
}

// MARK: - Gray pixels (1 byte a pixel, top row first)

struct Gray {
    var w = 0
    var h = 0
    var px: [UInt8] = []
}

/// A CGImage drawn into a gray bitmap of the given size (scaled to fit it).
func grayImage(_ image: CGImage, width: Int, height: Int) -> Gray? {
    guard width > 0, height > 0 else { return nil }
    var g = Gray(w: width, h: height, px: [UInt8](repeating: 0, count: width * height))
    let ok = g.px.withUnsafeMutableBytes { buf -> Bool in
        guard let ctx = CGContext(data: buf.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                  space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        ctx.interpolationQuality = .medium
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return true
    }
    return ok ? g : nil
}

/// Part of a gray image (pixel rectangle, clamped to it).
func cropGray(_ g: Gray, x: Int, y: Int, w: Int, h: Int) -> Gray? {
    let x0 = max(0, x), y0 = max(0, y), x1 = min(g.w, x + w), y1 = min(g.h, y + h)
    guard x1 - x0 >= 8, y1 - y0 >= 8 else { return nil }
    var out = Gray(w: x1 - x0, h: y1 - y0, px: [UInt8](repeating: 0, count: (x1 - x0) * (y1 - y0)))
    for yy in 0..<out.h {
        let s = (y0 + yy) * g.w + x0
        out.px.replaceSubrange((yy * out.w)..<((yy + 1) * out.w), with: g.px[s..<(s + out.w)])
    }
    return out
}

/// The gray pixels of part of a BGRA frame (rectangle in buffer pixels).
func grayFrame(_ pb: CVPixelBuffer, _ r: CGRect) -> Gray? {
    CVPixelBufferLockBaseAddress(pb, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(pb, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(pb) else { return nil }
    let bw = CVPixelBufferGetWidth(pb), bh = CVPixelBufferGetHeight(pb), bpr = CVPixelBufferGetBytesPerRow(pb)
    let x0 = max(0, Int(r.minX.rounded())), y0 = max(0, Int(r.minY.rounded()))
    let x1 = min(bw, Int(r.maxX.rounded())), y1 = min(bh, Int(r.maxY.rounded()))
    guard x1 - x0 >= 8, y1 - y0 >= 8 else { return nil }
    let w = x1 - x0, h = y1 - y0
    var g = Gray(w: w, h: h, px: [UInt8](repeating: 0, count: w * h))
    let src = base.assumingMemoryBound(to: UInt8.self)
    g.px.withUnsafeMutableBufferPointer { dst in
        for y in 0..<h {
            let row = src + (y0 + y) * bpr + x0 * 4
            let o = y * w
            for x in 0..<w {
                let p = row + x * 4
                // BGRA, weighted like the gray of the first read (so a frame and the read compare cleanly).
                let blue = 29 * Int(p[0]), green = 150 * Int(p[1]), red = 77 * Int(p[2])
                dst[o + x] = UInt8((blue + green + red) >> 8)
            }
        }
    }
    return g
}

// MARK: - The page

/// One capture of the window, kept to place marks on (ink edges) and to show
/// the model what the page looks like.
final class Shot {
    let image: CGImage
    /// Where the whole image sits, in page space.
    let frame: CGRect
    let gray: Gray?
    init(image: CGImage, frame: CGRect) {
        self.image = image
        self.frame = frame
        gray = grayImage(image, width: max(1, Int(frame.width.rounded())), height: max(1, Int(frame.height.rounded())))
    }
    var scale: CGFloat { CGFloat(image.width) / max(1, frame.width) }
}

final class PageLine {
    let id: Int
    var text: String
    var folded: Folded
    var rect: CGRect
    var obs: VNRecognizedText?
    var shot: Shot?
    var block = 0
    var seen = 0
    init(id: Int, text: String, rect: CGRect, obs: VNRecognizedText?, shot: Shot?, seen: Int) {
        self.id = id
        self.text = text
        folded = fold(text)
        self.rect = rect
        self.obs = obs
        self.shot = shot
        self.seen = seen
    }
}

struct PageFigure {
    let id: Int
    var rect: CGRect
    var seen: Int
}

/// What a mark is pinned to, so it can be checked when the page moves.
final class Anchor {
    let id: String
    let quote: [Character]
    var rects: [CGRect]
    let figure: Bool
    var lost = false
    init(id: String, quote: [Character], rects: [CGRect], figure: Bool) {
        self.id = id
        self.quote = quote
        self.rects = rects
        self.figure = figure
    }
}

final class Page {
    var windowID: CGWindowID = 0
    var pid: pid_t = 0
    /// The window's frame when the page was first read (the reference).
    var winFrame0 = CGRect.zero
    /// The scrolling area (Accessibility), in page space, if the app says.
    var viewport: CGRect?
    var lines: [PageLine] = []
    var figures: [PageFigure] = []
    var anchors: [Anchor] = []
    /// Line and picture numbers keep counting up across pages, so a number
    /// from an earlier page never lands on a different line of a new one.
    var nextLine = 1
    var nextFig = 1
    var gen = 0
    var shot: Shot?
    /// Page-space area the latest read covered.
    var area = CGRect.zero
}

let page = Page()
let pageLock = NSLock()

/// How far the content has moved since the page was first read: its own
/// scrolling (from the tracker) and the window's moves.
var motionContent = CGPoint.zero
var motionWin = CGPoint.zero
let motionLock = NSLock()

func currentDelta() -> CGPoint {
    motionLock.lock(); defer { motionLock.unlock() }
    return CGPoint(x: motionContent.x + motionWin.x, y: motionContent.y + motionWin.y)
}

func contentOffset() -> CGPoint {
    motionLock.lock(); defer { motionLock.unlock() }
    return motionContent
}

func resetPage() {
    pageLock.lock()
    page.windowID = 0
    page.pid = 0
    page.winFrame0 = .zero
    page.viewport = nil
    page.lines = []
    page.figures = []
    page.anchors = []
    page.gen = 0
    page.shot = nil
    page.area = .zero
    pageLock.unlock()
    motionLock.lock(); motionContent = .zero; motionWin = .zero; motionLock.unlock()
}

/// What of the page is on screen now (page space): the scrolling area (or the
/// window) where it was first read, moved back by how far the content scrolled.
/// Call with pageLock held.
func visibleRect() -> CGRect {
    let c = contentOffset()
    let base = page.viewport ?? page.winFrame0
    return base.offsetBy(dx: -c.x, dy: -c.y)
}

/// The lines on screen now, in reading order. Call with pageLock held.
func visibleLines() -> [PageLine] {
    let v = visibleRect().insetBy(dx: -2, dy: -2)
    return page.lines.filter { v.contains(CGPoint(x: $0.rect.midX, y: $0.rect.midY)) }
}

/// The pictures on screen now. Call with pageLock held.
func visibleFigures() -> [PageFigure] {
    let v = visibleRect()
    return page.figures.filter { v.intersects($0.rect) && v.intersection($0.rect).height > min(40, $0.rect.height * 0.5) }
}

// MARK: - Reading order

/// Sort lines into reading order: lines that sit under each other with a
/// normal gap and overlap sideways form a paragraph; paragraphs are read top
/// to bottom, left to right (so two columns read one after the other).
func orderLines(_ ls: [PageLine]) -> [PageLine] {
    let sorted = ls.sorted { abs($0.rect.minY - $1.rect.minY) > 3 ? $0.rect.minY < $1.rect.minY : $0.rect.minX < $1.rect.minX }
    var blocks: [[PageLine]] = []
    for l in sorted {
        var placed = false
        for b in blocks.indices.reversed() {
            guard let last = blocks[b].last else { continue }
            let lh = max(6, min(last.rect.height, l.rect.height))
            let gap = l.rect.minY - last.rect.maxY
            guard gap > -lh * 0.4, gap < lh * 1.1 else { continue }
            let overlap = min(last.rect.maxX, l.rect.maxX) - max(last.rect.minX, l.rect.minX)
            let narrow = min(last.rect.width, l.rect.width)
            if overlap > narrow * 0.4 || abs(last.rect.minX - l.rect.minX) < lh * 0.8 {
                blocks[b].append(l)
                placed = true
                break
            }
        }
        if !placed { blocks.append([l]) }
    }
    blocks.sort { a, b in
        let ra = unionAll(a.map(\.rect)), rb = unionAll(b.map(\.rect))
        // Side by side (columns, or a label beside a paragraph): left first.
        if ra.minY < rb.maxY && rb.minY < ra.maxY && (ra.maxX <= rb.minX + 4 || rb.maxX <= ra.minX + 4) { return ra.minX < rb.minX }
        return ra.minY < rb.minY
    }
    var out: [PageLine] = []
    for (i, b) in blocks.enumerated() {
        for l in b { l.block = i; out.append(l) }
    }
    return out
}

// MARK: - Pictures between the text

/// Pictures, diagrams and charts in a capture: ink that isn't text. Pixel
/// rectangles of `g` (1 pixel a point). `text` are the text lines (same
/// pixels), `area` where to look.
func findFigures(_ g: Gray, text: [CGRect], area: CGRect) -> [CGRect] {
    guard g.w > 32, g.h > 32 else { return [] }
    var hist = [Int](repeating: 0, count: 256)
    for v in g.px { hist[Int(v)] += 1 }
    let bg = hist.indices.max { hist[$0] < hist[$1] } ?? 255
    let C = 4
    let cw = g.w / C, ch = g.h / C
    var cell = [UInt8](repeating: 0, count: cw * ch)
    g.px.withUnsafeBufferPointer { p in
        for cy in 0..<ch {
            for cx in 0..<cw {
                var n = 0
                for y in (cy * C)..<(cy * C + C) {
                    let r = y * g.w
                    for x in (cx * C)..<(cx * C + C) where abs(Int(p[r + x]) - bg) > 28 { n += 1 }
                }
                if n >= 3 { cell[cy * cw + cx] = 1 }
            }
        }
    }
    func clear(_ r: CGRect) {
        let a = max(0, Int(r.minX) / C), b = min(cw - 1, Int(r.maxX) / C)
        let c = max(0, Int(r.minY) / C), d = min(ch - 1, Int(r.maxY) / C)
        guard a <= b, c <= d else { return }
        for y in c...d { for x in a...b { cell[y * cw + x] = 0 } }
    }
    for t in text { clear(t.insetBy(dx: -3, dy: -3)) }
    for cy in 0..<ch {
        for cx in 0..<cw where !area.contains(CGPoint(x: cx * C + C / 2, y: cy * C + C / 2)) { cell[cy * cw + cx] = 0 }
    }
    // Parts of one picture a few points apart belong together.
    var grown = cell
    for cy in 0..<ch {
        for cx in 0..<cw where cell[cy * cw + cx] == 1 {
            for yy in max(0, cy - 2)...min(ch - 1, cy + 2) {
                for xx in max(0, cx - 2)...min(cw - 1, cx + 2) { grown[yy * cw + xx] = 1 }
            }
        }
    }
    var seen = [Bool](repeating: false, count: cw * ch)
    var out: [(CGRect, Int)] = []
    for start in 0..<(cw * ch) where grown[start] == 1 && !seen[start] {
        var stack = [start]
        seen[start] = true
        var x0 = Int.max, y0 = Int.max, x1 = -1, y1 = -1, inked = 0
        while let i = stack.popLast() {
            let cx = i % cw, cy = i / cw
            if cell[i] == 1 {
                inked += 1
                x0 = min(x0, cx); y0 = min(y0, cy); x1 = max(x1, cx); y1 = max(y1, cy)
            }
            for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                let nx = cx + dx, ny = cy + dy
                guard nx >= 0, ny >= 0, nx < cw, ny < ch else { continue }
                let j = ny * cw + nx
                if grown[j] == 1 && !seen[j] { seen[j] = true; stack.append(j) }
            }
        }
        guard x1 >= 0 else { continue }
        let r = CGRect(x: x0 * C, y: y0 * C, width: (x1 - x0 + 1) * C, height: (y1 - y0 + 1) * C)
        let cells = (x1 - x0 + 1) * (y1 - y0 + 1)
        guard r.width >= 48, r.height >= 40, r.width * r.height >= 4200,
              r.width < area.width * 0.96 || r.height < area.height * 0.9,
              r.width / r.height < 10, r.height / r.width < 10,
              Double(inked) / Double(cells) > 0.06 else { continue }
        out.append((r, inked))
    }
    return out.sorted { $0.0.width * $0.0.height > $1.0.width * $1.0.height }.prefix(6).map { $0.0 }
}

// MARK: - Reading a window

/// The scrolling area under a point (a web page, a PDF, a text view), so marks
/// are clipped to it rather than drawn over toolbars. nil if the app doesn't say.
func axFrame(_ el: AXUIElement) -> CGRect? {
    guard let pv = axAttr(el, kAXPositionAttribute), let sv = axAttr(el, kAXSizeAttribute) else { return nil }
    var p = CGPoint.zero
    var s = CGSize.zero
    guard AXValueGetValue(pv as! AXValue, .cgPoint, &p), AXValueGetValue(sv as! AXValue, .cgSize, &s) else { return nil }
    return CGRect(origin: p, size: s)
}

func axViewport(pid: pid_t, at p: CGPoint, window: CGRect) -> CGRect? {
    guard pid > 0, AXIsProcessTrusted() else { return nil }
    let app = AXUIElementCreateApplication(pid)
    var hit: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(p.x), Float(p.y), &hit) == .success, var el = hit else { return nil }
    var scroll: CGRect?
    var web: CGRect?
    for _ in 0..<24 {
        let role = axString(el, kAXRoleAttribute) ?? ""
        if role == "AXWindow" { break }
        if role == "AXScrollArea" || role == "AXWebArea", let r = axFrame(el)?.intersection(window), r.width > 80, r.height > 60 {
            // The outermost one: a code block scrolling inside a page isn't the page.
            if role == "AXScrollArea" { scroll = r } else { web = r }
        }
        guard let parent = axAttr(el, kAXParentAttribute) else { break }
        el = parent as! AXUIElement
    }
    return scroll ?? web
}

struct ReadResult {
    let lines: [OcrLine]
    let image: CGImage
    /// Where the image was taken (global points): the window, or a circled region.
    let frame: CGRect
    /// The window's frame at that moment (the region's own frame when no window is known).
    let winFrame: CGRect
    let windowID: CGWindowID
    let pid: pid_t
    let viewport: CGRect?
    /// The tracker's content offset when the capture was taken.
    let content: CGPoint
}

/// Capture one window and read it.
func readWindow(_ win: SCWindow, pid: pid_t) async throws -> ReadResult {
    let content = contentOffset()
    let filter = SCContentFilter(desktopIndependentWindow: win)
    let cfg = SCStreamConfiguration()
    let scale = CGFloat(filter.pointPixelScale)
    cfg.width = max(1, Int(win.frame.width * scale))
    cfg.height = max(1, Int(win.frame.height * scale))
    cfg.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
    let lines = try ocrLines(image, frame: win.frame)
    let probe: CGPoint = {
        if let f = recentFocus(), win.frame.contains(CGPoint(x: f.midX, y: f.midY)) { return CGPoint(x: f.midX, y: f.midY) }
        return CGPoint(x: win.frame.midX, y: win.frame.midY + win.frame.height * 0.1)
    }()
    var vp = axViewport(pid: pid, at: probe, window: win.frame)
    if let v = vp {
        // A scrolling area that holds little of the window's text isn't the page (a sidebar, a small panel).
        let inside = lines.filter { let g = globalRect($0); return v.contains(CGPoint(x: g.midX, y: g.midY)) }.count
        if v.width * v.height < win.frame.width * win.frame.height * 0.25 || (lines.count >= 6 && inside * 3 < lines.count) { vp = nil }
    }
    return ReadResult(lines: lines, image: image, frame: win.frame, winFrame: win.frame, windowID: win.windowID, pid: pid,
                      viewport: vp, content: content)
}

/// The topmost ordinary window (not Maven's) under a point.
func windowAt(_ p: CGPoint, in content: SCShareableContent) -> SCWindow? {
    let mine: Set<pid_t> = [getpid(), getppid()]
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
    for w in list {
        guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
              let owner = w[kCGWindowOwnerPID as String] as? Int, !mine.contains(pid_t(owner)),
              let b = cgRect(w[kCGWindowBounds as String]), b.contains(p),
              let num = w[kCGWindowNumber as String] as? Int else { continue }
        if let win = content.windows.first(where: { $0.windowID == CGWindowID(num) }) { return win }
    }
    return nil
}

func scWindow(_ id: CGWindowID) async -> SCWindow? {
    guard let content = try? await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true) else { return nil }
    return content.windows.first { $0.windowID == id }
}

// MARK: - Taking a read into the page

struct IngestResult {
    /// A new page (another window, or the first read): the old marks don't belong to it.
    var fresh = false
    /// The tracker's estimate was off by this much (add it to the content offset).
    var correction = CGPoint.zero
    /// The page was recognised (or is new): marks can show.
    var matched = true
    var moved: [(String, [CGRect])] = []
    var lost: [String] = []
    var found: [String] = []
}

/// Does line `o` (already on the page) look like the line just read at
/// `rect` with words `f`? Same row, and the same words where it starts; or
/// one is a piece of the other (a circled region cut the line).
/// 0: no; 1: the same line; 2: the new read is only a piece of the known line.
func sameLine(_ o: PageLine, _ rect: CGRect, _ f: Folded) -> Int {
    guard abs(o.rect.minY - rect.minY) < max(4, rect.height * 0.35), abs(o.rect.height - rect.height) < max(5, rect.height * 0.5) else { return 0 }
    func hit(_ q: [Character], _ t: [Character]) -> Bool {
        q.count >= 3 && approxFind(q, in: t, maxEdits: allowedEdits(q.count)).first != nil
    }
    if abs(o.rect.minX - rect.minX) < max(6, rect.height * 0.6) {
        if o.folded.chars == f.chars || hit(o.folded.chars, f.chars) { return 1 }
        if hit(f.chars, o.folded.chars) { return f.chars.count < o.folded.chars.count - 2 ? 2 : 1 }
        return 0
    }
    if o.rect.minX >= rect.minX - 4 && o.rect.maxX <= rect.maxX + 4 && hit(o.folded.chars, f.chars) { return 1 }
    if rect.minX >= o.rect.minX - 4 && rect.maxX <= o.rect.maxX + 4 && hit(f.chars, o.folded.chars) { return 2 }
    return 0
}

/// Fold a read into the page. A first read numbers the lines in reading
/// order. A later read of the same window is lined up with what the page
/// already has (lines matched by their words), so line numbers stay the same,
/// new lines get new numbers, and the scroll estimate is corrected.
@discardableResult
func ingest(_ r: ReadResult, fresh: Bool) -> IngestResult {
    var res = IngestResult()
    pageLock.lock()
    defer { pageLock.unlock() }
    let hadPage = !page.lines.isEmpty || !page.anchors.isEmpty
    let isNew = fresh || page.lines.isEmpty || (page.windowID != 0 && page.windowID != r.windowID)
    if isNew {
        page.windowID = r.windowID
        page.pid = r.pid
        page.winFrame0 = r.winFrame
        page.viewport = r.viewport
        page.lines = []
        page.figures = []
        page.anchors = []
        page.gen = 0
        motionLock.lock(); motionContent = .zero; motionWin = .zero; motionLock.unlock()
        // Marks on the old page don't belong to this one.
        if hadPage { emit(["event": "pageReset"]) }
    } else if page.windowID == 0 && r.windowID != 0 {
        // The first read was of a circled region: this is the window around it.
        page.windowID = r.windowID
        page.pid = r.pid
        page.winFrame0 = r.winFrame
    }
    res.fresh = isNew
    page.gen += 1
    let gen = page.gen
    // Where the content was assumed to be when this was captured.
    let win = CGPoint(x: r.winFrame.minX - page.winFrame0.minX, y: r.winFrame.minY - page.winFrame0.minY)
    var delta: CGPoint = isNew ? .zero : CGPoint(x: r.content.x + win.x, y: r.content.y + win.y)
    // The scrolling area moves with the window, not the content.
    if let vp = r.viewport { page.viewport = vp.offsetBy(dx: -win.x, dy: -win.y) }

    let globals = r.lines.map(globalRect)
    let newFolded = r.lines.map { fold($0.text) }

    if !isNew {
        // Line up by the words: every line read again votes for how far off
        // the estimate was; the biggest agreeing group wins.
        let newRects: [CGRect] = globals.map { $0.offsetBy(dx: -delta.x, dy: -delta.y) }
        var index: [String: [PageLine]] = [:]
        for l in page.lines where l.folded.chars.count >= 6 { index[String(l.folded.chars), default: []].append(l) }
        var votes: [String: (n: Int, sx: CGFloat, sy: CGFloat)] = [:]
        var voters = 0
        for (i, f) in newFolded.enumerated() where f.chars.count >= 6 {
            guard let cands = index[String(f.chars)], cands.count <= 3 else { continue }
            voters += 1
            for c in cands {
                let dx = newRects[i].minX - c.rect.minX, dy = newRects[i].minY - c.rect.minY
                let key = "\(Int((dx / 3).rounded())),\(Int((dy / 3).rounded()))"
                let v = votes[key] ?? (0, 0, 0)
                votes[key] = (v.n + 1, v.sx + dx, v.sy + dy)
            }
        }
        if let best = votes.values.max(by: { $0.n < $1.n }),
           best.n >= 2 || (best.n == 1 && voters <= 2 && abs(best.sx) + abs(best.sy) < 16) {
            let c = CGPoint(x: best.sx / CGFloat(best.n), y: best.sy / CGFloat(best.n))
            if abs(c.x) > 0.4 || abs(c.y) > 0.4 {
                res.correction = c
                delta = CGPoint(x: delta.x + c.x, y: delta.y + c.y)
            }
        } else if !page.lines.isEmpty && !newFolded.isEmpty {
            res.matched = false
        }
    }
    let shotFrame = r.frame.offsetBy(dx: -delta.x, dy: -delta.y)
    let shot = Shot(image: r.image, frame: shotFrame)
    page.shot = shot
    page.area = shotFrame
    if let vp = r.viewport {
        let v = vp.offsetBy(dx: -delta.x, dy: -delta.y).intersection(shotFrame)
        if !v.isNull, v.width > 40, v.height > 40 { page.area = v }
    }

    // Merge: lines read again keep their numbers; new ones get the next numbers.
    let readArea = shotFrame.insetBy(dx: -2, dy: -2)
    var kept: [PageLine] = []
    var taken = Set<ObjectIdentifier>()
    for (i, l) in r.lines.enumerated() {
        let rect = globals[i].offsetBy(dx: -delta.x, dy: -delta.y)
        var how = 0
        let same = page.lines.first { o in
            guard !taken.contains(ObjectIdentifier(o)) else { return false }
            how = sameLine(o, rect, newFolded[i])
            return how > 0
        }
        if let o = same {
            taken.insert(ObjectIdentifier(o))
            // Only a read that could have cut the line (a circled region) keeps the longer
            // line it knew; a line read whole and shorter has changed (it reflowed, or was edited).
            if how == 2 && readArea.contains(o.rect) { how = 1 }
            if how == 1 {
                o.text = l.text
                o.folded = newFolded[i]
                o.rect = rect
                o.obs = l.observation
                o.shot = shot
            }
            o.seen = gen
            kept.append(o)
        } else {
            kept.append(PageLine(id: page.nextLine, text: l.text, rect: rect, obs: l.observation, shot: shot, seen: gen))
            page.nextLine += 1
        }
    }
    // Lines that should have been in view but weren't read again are gone
    // (the page changed under them); lines out of view stay known.
    let area = page.area.insetBy(dx: 2, dy: 2)
    for o in page.lines where !taken.contains(ObjectIdentifier(o)) {
        if !area.contains(CGPoint(x: o.rect.midX, y: o.rect.midY)) { kept.append(o) }
    }
    page.lines = orderLines(kept)

    // Pictures (in the shot's 1-point pixels).
    if let gray = shot.gray {
        let toPx = { (rr: CGRect) in rr.offsetBy(dx: -shotFrame.minX, dy: -shotFrame.minY) }
        let look = toPx(page.area)
        let found = findFigures(gray, text: page.lines.filter { $0.seen == gen }.map { toPx($0.rect) }, area: look)
        var figs: [PageFigure] = []
        var used = Set<Int>()
        for f in found {
            let pr = f.offsetBy(dx: shotFrame.minX, dy: shotFrame.minY)
            if let o = page.figures.first(where: { !used.contains($0.id) && iou($0.rect, pr) > 0.5 }) {
                used.insert(o.id)
                figs.append(PageFigure(id: o.id, rect: pr, seen: gen))
            } else {
                figs.append(PageFigure(id: page.nextFig, rect: pr, seen: gen))
                page.nextFig += 1
            }
        }
        for o in page.figures where !used.contains(o.id) && !area.intersects(o.rect) { figs.append(o) }
        page.figures = figs.sorted { $0.rect.minY < $1.rect.minY }
    }

    // Check every mark against the words read just now.
    if !isNew {
        let readLines = page.lines.filter { $0.seen == gen }
        let joined = joinLines(readLines)
        for a in page.anchors {
            let u = unionAll(a.rects)
            if a.figure {
                guard area.intersects(u) else { continue }
                let ok = page.figures.contains { $0.seen == gen && iou($0.rect, u) > 0.4 }
                if ok, a.lost { a.lost = false; res.found.append(a.id) } else if !ok, !a.lost, !res.matched { a.lost = true; res.lost.append(a.id) }
                continue
            }
            // Out of view and not lost: nothing to check. A lost mark is looked
            // for everywhere in what was just read.
            guard a.lost || area.intersects(u) else { continue }
            if !a.lost {
                // Still there: some read line holds the words at the mark.
                let here = readLines.filter { $0.rect.insetBy(dx: -2, dy: -2).intersects(u) }
                let stillThere = here.contains { approxFind(a.quote, in: $0.folded.chars, maxEdits: allowedEdits(a.quote.count)).first != nil }
                    || (!here.isEmpty && approxFind(a.quote, in: joinLines(here).chars, maxEdits: allowedEdits(a.quote.count)).first != nil)
                if stillThere { continue }
            }
            // Moved (the page reflowed, or came back): find the words again, nearest first.
            let hits = a.quote.count >= 3 ? approxFind(a.quote, in: joined.chars, maxEdits: allowedEdits(a.quote.count)) : []
            let spans = hits.compactMap { spanRects(joined, readLines, $0.start, $0.end) }
            if let best = spans.min(by: { dist(unionAll($0), u) < dist(unionAll($1), u) }) {
                a.rects = best
                if a.lost { a.lost = false; res.found.append(a.id) }
                res.moved.append((a.id, best))
            } else if !a.lost {
                a.lost = true
                res.lost.append(a.id)
            }
        }
    }
    return res
}

/// A Vision line box in global points (top-left origin).
func globalRect(_ l: OcrLine) -> CGRect {
    CGRect(x: l.frame.minX + l.box.minX * l.frame.width, y: l.frame.minY + (1 - l.box.maxY) * l.frame.height,
           width: l.box.width * l.frame.width, height: l.box.height * l.frame.height)
}

func iou(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let i = a.intersection(b)
    guard !i.isNull else { return 0 }
    let ia = i.width * i.height
    return ia / max(1, a.width * a.height + b.width * b.height - ia)
}

func dist(_ a: CGRect, _ b: CGRect) -> CGFloat {
    hypot(a.midX - b.midX, a.midY - b.midY)
}

// MARK: - Finding words on the page

struct Joined {
    var chars: [Character] = []
    var line: [Int] = []
    var off: [Int] = []
}

/// Lines joined in reading order, folded, remembering where each character
/// came from (line index into `ls`, character offset). A word hyphenated
/// across a line break is joined back up.
func joinLines(_ ls: [PageLine]) -> Joined {
    var j = Joined()
    for (li, l) in ls.enumerated() {
        if !j.chars.isEmpty {
            let n = j.chars.count
            if j.chars[n - 1] == "-", n >= 2, j.chars[n - 2].isLetter, l.folded.chars.first?.isLowercase == true {
                j.chars.removeLast(); j.line.removeLast(); j.off.removeLast()
            } else {
                j.chars.append(" "); j.line.append(-1); j.off.append(-1)
            }
        }
        for (c, o) in zip(l.folded.chars, l.folded.from) {
            j.chars.append(c); j.line.append(li); j.off.append(o)
        }
    }
    return j
}

/// A match in joined text (folded indices [s, e)), widened to whole words,
/// as one rectangle a line (page space).
func spanRects(_ j: Joined, _ ls: [PageLine], _ s0: Int, _ e0: Int) -> [CGRect]? {
    var s = s0, e = e0
    // A match that starts or ends a letter or two inside a word takes the whole word.
    var k = 0
    while s > 0, k < 2, isWordChar(j.chars[s - 1]), s < j.chars.count, isWordChar(j.chars[s]) { s -= 1; k += 1 }
    k = 0
    while e < j.chars.count, k < 2, isWordChar(j.chars[e]), e > 0, isWordChar(j.chars[e - 1]) { e += 1; k += 1 }
    while s < e, j.line[s] < 0 || j.chars[s] == " " { s += 1 }
    while e > s, j.line[e - 1] < 0 || j.chars[e - 1] == " " { e -= 1 }
    guard e > s else { return nil }
    var out: [CGRect] = []
    var i = s
    while i < e {
        let li = j.line[i]
        if li < 0 { i += 1; continue }
        let a = j.off[i]
        var b = a
        while i < e, j.line[i] == li || j.line[i] < 0 {
            if j.line[i] == li { b = j.off[i] }
            i += 1
            if i < e, j.line[i] >= 0, j.line[i] != li { break }
        }
        out.append(subRect(ls[li], from: a, to: b + 1))
    }
    return out.isEmpty ? nil : out
}

/// The rectangle of characters [a, b) of a line (page space), its sides
/// pulled onto the ink.
func subRect(_ l: PageLine, from a: Int, to b: Int) -> CGRect {
    let n = l.text.count
    if a <= 0 && b >= n { return snapToInk(l.rect, l.rect, l.shot) }
    var r = CGRect(x: l.rect.minX + l.rect.width * CGFloat(a) / CGFloat(max(1, n)), y: l.rect.minY,
                   width: l.rect.width * CGFloat(max(1, b - a)) / CGFloat(max(1, n)), height: l.rect.height)
    if let obs = l.obs, let shot = l.shot, obs.string.count == n {
        let s = obs.string
        if let i0 = s.index(s.startIndex, offsetBy: max(0, a), limitedBy: s.endIndex),
           let i1 = s.index(s.startIndex, offsetBy: min(n, b), limitedBy: s.endIndex), i0 < i1,
           let box = try? obs.boundingBox(for: i0..<i1) {
            let bb = box.boundingBox
            let x = shot.frame.minX + bb.minX * shot.frame.width
            let w = bb.width * shot.frame.width
            if w > 1 { r = CGRect(x: x, y: l.rect.minY, width: w, height: l.rect.height) }
        }
    }
    return snapToInk(r, l.rect, l.shot)
}

/// Vision's box for part of a line is close, but can start inside a letter or
/// run into the next word. Find the word gaps in the real pixels and put the
/// box's sides on the first and last ink of its words.
func snapToInk(_ r: CGRect, _ line: CGRect, _ shot: Shot?) -> CGRect {
    guard let shot else { return r }
    let s = shot.scale
    let lineH = line.height * s
    let pad: CGFloat = 10
    let crop = CGRect(x: (r.minX - pad - shot.frame.minX) * s, y: (line.minY - shot.frame.minY) * s,
                      width: (r.width + pad * 2) * s, height: line.height * s).integral
        .intersection(CGRect(x: 0, y: 0, width: shot.image.width, height: shot.image.height))
    guard crop.width > 8, crop.height > 4, let part = shot.image.cropping(to: crop),
          let g = grayImage(part, width: part.width, height: part.height) else { return r }
    var hist = [Int](repeating: 0, count: 256)
    for v in g.px { hist[Int(v)] += 1 }
    let bg = hist.indices.max { hist[$0] < hist[$1] } ?? 255
    var ink = [Bool](repeating: false, count: g.w)
    for x in 0..<g.w {
        var n = 0
        for y in 0..<g.h where abs(Int(g.px[y * g.w + x]) - bg) > 56 { n += 1 }
        ink[x] = n > 0
    }
    guard ink.contains(true) else { return r }
    // Words: runs of columns between gaps at least a third of a space wide.
    let gapMin = max(3, Int(lineH * 0.16))
    var words: [(Int, Int)] = []
    var x = 0
    while x < g.w {
        while x < g.w && !ink[x] { x += 1 }
        guard x < g.w else { break }
        let a = x
        var last = x
        var blank = 0
        while x < g.w {
            if ink[x] { last = x; blank = 0 } else { blank += 1; if blank >= gapMin { break } }
            x += 1
        }
        words.append((a, last + 1))
    }
    guard !words.isEmpty else { return r }
    let left = (r.minX - shot.frame.minX) * s - crop.minX
    let right = (r.maxX - shot.frame.minX) * s - crop.minX
    // The words the box covers most of.
    let inside = words.filter { w in
        let cov = min(CGFloat(w.1), right) - max(CGFloat(w.0), left)
        return cov > CGFloat(w.1 - w.0) * 0.5
    }
    guard let first = inside.first, let last = inside.last else { return r }
    let nx0 = (CGFloat(first.0) + crop.minX) / s + shot.frame.minX
    let nx1 = (CGFloat(last.1) + crop.minX) / s + shot.frame.minX
    // Never move a side by more than half a line height: if it would, Vision was right.
    guard abs(nx0 - r.minX) < line.height * 0.9, abs(nx1 - r.maxX) < line.height * 0.9, nx1 - nx0 > 2 else { return r }
    return CGRect(x: nx0, y: r.minY, width: nx1 - nx0, height: r.height)
}

/// Resolve what a mark points at into rectangles on the page. `a` holds any of
/// "line" (a number from ON SCREEN NOW), "lines" ([from, to]), "text" (exact
/// words), "figure" (n of [Fn]). Returns nil if it isn't on the page.
func resolve(_ a: [String: Any]) -> [String: Any]? {
    pageLock.lock()
    defer { pageLock.unlock() }
    let lines = page.lines
    guard !lines.isEmpty || !page.figures.isEmpty else { return nil }
    let num = { (v: Any?) -> Int? in (v as? Int) ?? (v as? Double).map { Int($0) } ?? (v as? String).flatMap { Int($0.trimmingCharacters(in: CharacterSet(charactersIn: "[]LlFf "))) } }

    if let f = num(a["figure"]) ?? (a["figure"] as? String).flatMap({ Int($0.filter(\.isNumber)) }),
       let fig = page.figures.first(where: { $0.id == f }) {
        return ["rects": [rectJSON(fig.rect)], "lines": [Int](), "lineRects": [rectJSON(fig.rect)], "how": "figure", "figure": f, "quote": ""]
    }
    var range: [PageLine] = []
    // "lines" as [a, b], or as text like "12-14".
    let span: [Any]? = (a["lines"] as? [Any]) ?? (a["lines"] as? String).map { s in
        s.split(whereSeparator: { !$0.isNumber }).compactMap { Int($0) } as [Any]
    }
    if let ls = span, ls.count >= 1, let i0 = num(ls.first), let i1 = num(ls.last),
       let p0 = lines.firstIndex(where: { $0.id == i0 }), let p1 = lines.firstIndex(where: { $0.id == i1 }) {
        range = Array(lines[min(p0, p1)...min(max(p0, p1), min(p0, p1) + 30)])
    } else if let i = num(a["line"]), let l = lines.first(where: { $0.id == i }) {
        range = [l]
    }
    let quote = fold((a["text"] as? String) ?? "").chars
    if quote.count >= 2 {
        // The words, preferably on the line given (or the lines next to it).
        let joined = joinLines(lines)
        let hits = approxFind(quote, in: joined.chars, maxEdits: allowedEdits(quote.count))
        if !hits.isEmpty {
            let want = Set(range.map(\.id))
            let pos = range.first.flatMap { r in lines.firstIndex { $0 === r } }
            let focus = recentFocus()
            let view = visibleRect()
            func score(_ h: (start: Int, end: Int, edits: Int)) -> Double {
                let li = (h.start..<h.end).lazy.map { joined.line[$0] }.first { $0 >= 0 } ?? 0
                var s = Double(h.edits) * 10
                if !want.isEmpty {
                    if want.contains(lines[li].id) { s -= 100 } else if let p = pos, abs(li - p) <= 1 { s -= 60 } else { s += 40 }
                } else if let f = focus {
                    s += Double(dist(lines[li].rect, f)) / 200
                }
                if !view.contains(CGPoint(x: lines[li].rect.midX, y: lines[li].rect.midY)) { s += 5 } // prefer what is in view now
                return s
            }
            if let best = hits.min(by: { score($0) < score($1) }), let rects = spanRects(joined, lines, best.start, best.end) {
                let touched = Array(Set((best.start..<best.end).map { joined.line[$0] }.filter { $0 >= 0 })).sorted()
                return ["rects": rects.map(rectJSON), "lines": touched.map { lines[$0].id },
                        "lineRects": touched.map { rectJSON(lines[$0].rect) },
                        "how": best.edits == 0 ? "exact" : "close", "quote": String(quote)]
            }
        }
        if range.isEmpty { return nil }
    }
    guard !range.isEmpty else { return nil }
    let rects = range.map { snapToInk($0.rect, $0.rect, $0.shot) }
    return ["rects": rects.map(rectJSON), "lines": range.map(\.id), "lineRects": range.map { rectJSON($0.rect) },
            "how": "line", "quote": range.count == 1 ? String(range[0].folded.chars) : ""]
}

/// The page's background where it shows (0 black … 255 white): the most
/// common gray in the latest read, so marks can be inked to stand out on it.
/// Call with pageLock held.
func pageBackground(_ area: CGRect) -> Int? {
    guard let shot = page.shot, let g = shot.gray else { return nil }
    let r = area.offsetBy(dx: -shot.frame.minX, dy: -shot.frame.minY).intersection(CGRect(x: 0, y: 0, width: g.w, height: g.h))
    guard r.width > 8, r.height > 8 else { return nil }
    var hist = [Int](repeating: 0, count: 16)
    var y = Int(r.minY)
    while y < Int(r.maxY) {
        var x = Int(r.minX)
        while x < Int(r.maxX) {
            hist[Int(g.px[y * g.w + x]) >> 4] += 1
            x += 7
        }
        y += 7
    }
    guard let top = hist.indices.max(by: { hist[$0] < hist[$1] }), hist[top] > 0 else { return nil }
    return top * 16 + 8
}

/// Many anchors at once, with what the overlay needs to lay marks out: the
/// text lines and pictures in view (page space), the scrolling area, how
/// light the page is, and where page space is on screen right now.
func locateAll(_ anchors: [[String: Any]]) -> [String: Any] {
    let results: [Any] = anchors.map { a -> Any in
        if let r = resolve(a) { return r }
        return NSNull()
    }
    pageLock.lock()
    let obstacles = visibleLines().map { rectJSON($0.rect) }
    let figures = visibleFigures().map { rectJSON($0.rect) }
    let area = visibleRect()
    let windowID = page.windowID
    let bg = pageBackground(area)
    pageLock.unlock()
    let d = currentDelta()
    var out: [String: Any] = ["results": results, "obstacles": obstacles, "figures": figures, "area": rectJSON(area),
                              "delta": ["x": Double(d.x), "y": Double(d.y)], "window": Int(windowID)]
    if let bg { out["background"] = bg }
    return out
}

/// The text visible on screen for the lesson prompt: each line with its
/// number, paragraphs apart, then the pictures.
func pageText(limit: Int) -> String {
    pageLock.lock()
    defer { pageLock.unlock() }
    let visible = visibleLines()
    var out = ""
    var block = -1
    for l in visible {
        let t = l.text.trimmingCharacters(in: .whitespaces)
        guard !t.isEmpty else { continue }
        let row = "[\(l.id)] \(t)\n"
        if out.count + row.count > limit { break }
        if block >= 0 && l.block != block { out += "\n" }
        block = l.block
        out += row
    }
    for f in visibleFigures() {
        let beside = visible.filter { $0.rect.minY < f.rect.maxY && f.rect.minY < $0.rect.maxY && !f.rect.contains(CGPoint(x: $0.rect.midX, y: $0.rect.midY)) }
        let inside = visible.filter { f.rect.contains(CGPoint(x: $0.rect.midX, y: $0.rect.midY)) }.map { $0.text }.filter { $0.count <= 24 }.prefix(5)
        var where_ = ""
        if let a = beside.first, let b = beside.last {
            where_ = a.id == b.id ? "beside line \(a.id)" : "beside lines \(a.id)-\(b.id)"
        } else if let above = visible.last(where: { $0.rect.maxY <= f.rect.minY + 2 }) {
            if let below = visible.first(where: { $0.rect.minY >= f.rect.maxY - 2 }) { where_ = "between lines \(above.id) and \(below.id)" } else { where_ = "below line \(above.id)" }
        } else if let below = visible.first(where: { $0.rect.minY >= f.rect.maxY - 2 }) {
            where_ = "above line \(below.id)"
        }
        var row = "[F\(f.id)] picture \(where_), about \(Int(f.rect.width))x\(Int(f.rect.height))"
        if !inside.isEmpty { row += ", with words " + inside.map { "\"\($0)\"" }.joined(separator: ", ") }
        row += "\n"
        if out.count + row.count > limit + 400 { break }
        if !out.hasSuffix("\n\n") { out += "\n" }
        out += row
    }
    return out
}

/// Plain text of the latest read (no numbers), for the reading context.
func pagePlainText() -> String {
    pageLock.lock()
    defer { pageLock.unlock() }
    return visibleLines().map(\.text).joined(separator: "\n")
}

/// The latest capture for the model to look at, with the line numbers in a
/// gutter on the left and every picture outlined with its tag ("F2"), so what
/// it says maps onto the page exactly.
func pageImage(maxWidth: Int) -> [String: Any]? {
    pageLock.lock()
    let shot = page.shot
    let lines = page.lines.filter { $0.seen == page.gen && $0.shot === page.shot }
    let figs = page.figures.filter { $0.seen == page.gen }
    pageLock.unlock()
    guard let shot else { return nil }
    let img = shot.image
    let gutter: CGFloat = 30
    let k = min(1, (CGFloat(maxWidth) - gutter) / CGFloat(img.width))
    let iw = CGFloat(img.width) * k, ih = CGFloat(img.height) * k
    let w = Int(iw + gutter), h = Int(ih)
    guard w > 40, h > 20, let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
    ctx.setFillColor(CGColor(red: 0.96, green: 0.96, blue: 0.95, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
    ctx.interpolationQuality = .high
    ctx.draw(img, in: CGRect(x: gutter, y: 0, width: iw, height: ih))
    let pts = shot.scale * k // output pixels a point
    func out(_ r: CGRect) -> CGRect {
        let x = gutter + (r.minX - shot.frame.minX) * pts
        let top = (r.minY - shot.frame.minY) * pts
        return CGRect(x: x, y: CGFloat(h) - top - r.height * pts, width: r.width * pts, height: r.height * pts)
    }
    func label(_ s: String, at p: CGPoint, size: CGFloat, color: CGColor) {
        let font = CTFontCreateWithName("Helvetica-Bold" as CFString, size, nil)
        let attrs: [NSAttributedString.Key: Any] = [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): color,
        ]
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs) as CFAttributedString)
        ctx.textPosition = p
        CTLineDraw(line, ctx)
    }
    var lastY: CGFloat = .greatestFiniteMagnitude
    for l in lines {
        let r = out(l.rect)
        let size = max(7, min(11, r.height * 0.8))
        let y = r.midY - size * 0.35
        if abs(lastY - y) < size { continue } // too tight to number every line
        lastY = y
        let s = "\(l.id)"
        label(s, at: CGPoint(x: gutter - 4 - CGFloat(s.count) * size * 0.58, y: y), size: size, color: CGColor(red: 0.45, green: 0.2, blue: 0.75, alpha: 1))
    }
    for f in figs {
        let r = out(f.rect)
        ctx.setStrokeColor(CGColor(red: 0.85, green: 0.1, blue: 0.55, alpha: 1))
        ctx.setLineWidth(2)
        ctx.stroke(r)
        let tag = CGRect(x: r.minX, y: r.maxY - 16, width: 26, height: 16)
        ctx.setFillColor(CGColor(red: 0.85, green: 0.1, blue: 0.55, alpha: 1))
        ctx.fill(tag)
        label("F\(f.id)", at: CGPoint(x: tag.minX + 4, y: tag.minY + 4), size: 10, color: CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    }
    guard let composed = ctx.makeImage() else { return nil }
    return ["image": jpegBase64(composed, maxSide: CGFloat(max(w, h))), "mime": "image/jpeg", "w": w, "h": h]
}

// MARK: - Tracking: marks ride along with the content

let rowBuckets = 12

/// For each row: how much ink edge it has in each of `k` vertical strips.
/// Edges are measured two pixels apart, so a stroke blurred over two pixels
/// (content resting between pixels) counts as much as a sharp one.
func rowProfile(_ g: Gray, cols: Range<Int>? = nil, k: Int = rowBuckets) -> [Float] {
    var out = [Float](repeating: 0, count: g.h * k)
    let c = cols ?? 0..<g.w
    guard c.count > 3 else { return out }
    let strip = max(1, (c.count + k - 1) / k)
    g.px.withUnsafeBufferPointer { p in
        out.withUnsafeMutableBufferPointer { o in
            for y in 0..<g.h {
                let r = y * g.w
                let ro = y * k
                for x in c.lowerBound..<(c.upperBound - 2) {
                    let d = Int(p[r + x + 2]) - Int(p[r + x])
                    let a = d < 0 ? -d : d
                    if a > 10 { o[ro + (x - c.lowerBound) / strip] += Float(a) }
                }
            }
        }
    }
    return out
}

/// For each column: how much ink edge it has in each of `k` horizontal bands
/// of `rows` (edges two pixels apart, as for rows).
func colProfile(_ g: Gray, rows: Range<Int>, k: Int = 8) -> [Float] {
    var out = [Float](repeating: 0, count: g.w * k)
    guard rows.count > 3 else { return out }
    let band = max(1, (rows.count + k - 1) / k)
    g.px.withUnsafeBufferPointer { p in
        out.withUnsafeMutableBufferPointer { o in
            for y in rows.lowerBound..<(rows.upperBound - 2) {
                let b = (y - rows.lowerBound) / band
                let r = y * g.w, r2 = r + 2 * g.w
                for x in 0..<g.w {
                    let d = Int(p[r2 + x]) - Int(p[r + x])
                    let a = d < 0 ? -d : d
                    if a > 10 { o[x * k + b] += Float(a) }
                }
            }
        }
    }
    return out
}

struct Shift {
    var s: Double
    var cost: Float
}

/// The offset s that best lines up profile b with profile a (b[i + s] ≈ a[i]),
/// for profiles of n entries with k values each: every offset coarsely (four
/// entries at a time), then exactly around the best few, in half steps (b read
/// between entries, since content often rests between pixels), and to a
/// fraction of a pixel. The two may differ in overall strength (a frame and
/// the first read are scaled differently), so each overlap is compared at
/// equal strength. nil when nothing lines up for sure (the content changed
/// rather than moved, or it jumped further than this can tell).
func bestShift(_ a: [Float], _ b: [Float], n: Int, k: Int, guess: Int, maxShift: Int, minOverlap: Int) -> Shift? {
    guard n > 16, a.count == n * k, b.count == n * k else { return nil }
    let totA = a.reduce(0, +), totB = b.reduce(0, +)
    if totA < 400 && totB < 400 { return Shift(s: 0, cost: 0) } // nothing to see either way: assume still
    if totA < 400 || totB < 400 { return nil }
    let per = (totA + totB) / Float(n)

    /// Running totals of each entry's k values, for the ink in any overlap at once.
    func prefix(_ p: UnsafeBufferPointer<Float>, _ nn: Int) -> [Float] {
        var out = [Float](repeating: 0, count: nn + 1)
        for i in 0..<nn {
            var t: Float = 0
            for j in 0..<k { t += p[i * k + j] }
            out[i + 1] = out[i] + t
        }
        return out
    }
    /// How badly b at offset s (plus half an entry when `half`) matches a, 0 for a perfect match.
    func cost(_ s: Int, _ pa: UnsafeBufferPointer<Float>, _ pb: UnsafeBufferPointer<Float>, _ ca: [Float], _ cb: [Float], _ nn: Int,
              _ minOv: Int, half: Bool = false) -> Float? {
        let lo = max(0, -s), hi = min(nn, nn - s - (half ? 1 : 0))
        guard hi - lo >= minOv else { return nil }
        let sa = ca[hi] - ca[lo]
        let sb = half ? (cb[hi + s] - cb[lo + s] + cb[hi + s + 1] - cb[lo + s + 1]) / 2 : cb[hi + s] - cb[lo + s]
        // The overlap must hold a fair share of the ink, or the match means nothing.
        guard sa + sb > per * Float(hi - lo) * Float(nn) / Float(n) * 0.15, sa > 1, sb > 1 else { return nil }
        let g = sa / sb
        var diff: Float = 0
        if half {
            // Read between entries on either side and keep the closer: whichever
            // frame caught the content between pixels is already the blurred one.
            let gh = g / 2
            var other: Float = 0
            for i in lo..<hi {
                let ia = i * k, ib = (i + s) * k
                for j in 0..<k {
                    diff += abs(pa[ia + j] - gh * (pb[ib + j] + pb[ib + k + j]))
                    if i + 1 < hi { other += abs(0.5 * (pa[ia + j] + pa[ia + k + j]) - g * pb[ib + k + j]) }
                }
            }
            diff = min(diff, other * Float(hi - lo) / Float(max(1, hi - lo - 1)))
        } else {
            for i in lo..<hi {
                let ia = i * k, ib = (i + s) * k
                for j in 0..<k { diff += abs(pa[ia + j] - g * pb[ib + j]) }
            }
        }
        return diff / (2 * sa)
    }
    var result: Shift?
    a.withUnsafeBufferPointer { pa in
        b.withUnsafeBufferPointer { pb in
            let ca = prefix(pa, n), cb = prefix(pb, n)
            if let c0 = cost(0, pa, pb, ca, cb, n, minOverlap), c0 < 0.03 {
                result = Shift(s: 0, cost: c0)
                return
            }
            // Coarse: four rows to an entry.
            let n4 = n / 4
            var a4 = [Float](repeating: 0, count: n4 * k), b4 = [Float](repeating: 0, count: n4 * k)
            for i in 0..<(n4 * 4) {
                for j in 0..<k {
                    a4[(i / 4) * k + j] += pa[i * k + j]
                    b4[(i / 4) * k + j] += pb[i * k + j]
                }
            }
            var coarse: [(Int, Float)] = []
            a4.withUnsafeBufferPointer { qa in
                b4.withUnsafeBufferPointer { qb in
                    let qca = prefix(qa, n4), qcb = prefix(qb, n4)
                    let m4 = min(maxShift / 4, n4 - max(2, minOverlap / 4))
                    if m4 > 0 {
                        for s4 in -m4...m4 {
                            if let c = cost(s4, qa, qb, qca, qcb, n4, max(2, minOverlap / 4)) { coarse.append((s4 * 4, c)) }
                        }
                    }
                }
            }
            var cands = Set<Int>([guess, 0])
            for (s, _) in coarse.sorted(by: { $0.1 < $1.1 }).prefix(4) { cands.insert(s) }
            // Exactly, in half steps: index 2s is offset s, 2s + 1 is s + ½.
            var fine: [Int: Float] = [:]
            func at(_ h: Int) -> Float? {
                if let v = fine[h] { return v }
                let s = h >> 1
                guard abs(s) <= maxShift, let v = cost(s, pa, pb, ca, cb, n, minOverlap, half: h & 1 == 1) else { return nil }
                fine[h] = v
                return v
            }
            var best: (Int, Float)?
            for c in cands {
                for h in (2 * c - 10)...(2 * c + 10) {
                    if let v = at(h), best == nil || v < best!.1 { best = (h, v) }
                }
            }
            guard let top = best else { return }
            let bh = top.0, bc = top.1
            let bs = Double(bh) / 2
            // How well offsets line up by chance on this content (offsets spread
            // over the whole range, away from the best): a real match is far better.
            let lo = -min(maxShift, n - minOverlap), hi = min(maxShift, n - minOverlap)
            let stride = max(1, (hi - lo) / 64)
            var others: [Float] = []
            for s in Swift.stride(from: lo, through: hi, by: stride) where abs(Double(s) - bs) > 6 {
                if let v = cost(s, pa, pb, ca, cb, n, minOverlap) { others.append(v) }
            }
            let chance = others.sorted().dropFirst(others.count / 10).first ?? 1
            let sure = bc < 0.35 && (bc < 0.12 || bc < chance * 0.45)
            guard sure else { return }
            // Something else lining up almost as well (repeating rows): trust it
            // only if it's where the content was heading anyway.
            let rival = coarse.filter { abs(Double($0.0) - bs) > 8 }.map { $0.1 }.min() ?? 1
            if rival < bc * 1.12 && abs(bs - Double(guess)) > 3 { return }
            var sub = bs
            if let l = at(bh - 1), let r = at(bh + 1) {
                let den = l - 2 * bc + r
                if den > 1e-6 { sub += 0.5 * Double(max(-0.5, min(0.5, 0.5 * (l - r) / den))) }
            }
            result = Shift(s: sub, cost: bc)
        }
    }
    return result
}

/// How alike `a` and `b` moved by (dx, dy) pixels are, where both are inside
/// `rows` (a sticky header or footer outside them stays put in both): the
/// correlation of their pixels along each row. b is read at the shifted spot
/// (between pixels for a fractional shift) and both are then averaged over
/// 2x2 cells, so a slightly different scaling or sharpness doesn't matter.
/// Near 1 when it really is the same content moved, far lower for another
/// page of similar-looking text: lines of text line up with lines anywhere,
/// but not word for word within them.
func sameContent(_ a: Gray, _ b: Gray, dx: Double, dy: Double, rows: Range<Int>) -> Double {
    let iy = Int(dy.rounded(.down)), ix = Int(dx.rounded(.down))
    let fy = Float(dy - Double(iy)), fx = Float(dx - Double(ix))
    let y0 = max(rows.lowerBound, rows.lowerBound - iy, -iy, 0)
    let y1 = min(rows.upperBound, rows.upperBound - 1 - iy, a.h, b.h - 1 - iy)
    let x0 = max(0, -ix), x1 = min(a.w, b.w - 1 - ix)
    let ny = (y1 - y0) / 2, nx = (x1 - x0) / 2
    guard ny > 4, nx > 8 else { return 0 }
    let w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy
    var saa: Float = 0, sbb: Float = 0, sab: Float = 0
    var us = [Float](repeating: 0, count: nx), vs = [Float](repeating: 0, count: nx)
    a.px.withUnsafeBufferPointer { pa in
        b.px.withUnsafeBufferPointer { pb in
            us.withUnsafeMutableBufferPointer { u in
                vs.withUnsafeMutableBufferPointer { v in
                    for cy in 0..<ny {
                        for i in 0..<nx { u[i] = 0; v[i] = 0 }
                        for r in 0..<2 {
                            let y = y0 + 2 * cy + r
                            let ra = y * a.w, rb = (y + iy) * b.w + ix, rb2 = rb + b.w
                            for i in 0..<nx {
                                let x = x0 + 2 * i
                                u[i] += Float(pa[ra + x]) + Float(pa[ra + x + 1])
                                let b0 = Float(pb[rb + x]), b1 = Float(pb[rb + x + 1]), b2 = Float(pb[rb + x + 2])
                                let c0 = Float(pb[rb2 + x]), c1 = Float(pb[rb2 + x + 1]), c2 = Float(pb[rb2 + x + 2])
                                let left = w00 * b0 + w10 * b1 + w01 * c0 + w11 * c1
                                let right = w00 * b1 + w10 * b2 + w01 * c1 + w11 * c2
                                v[i] += left + right
                            }
                        }
                        var mu: Float = 0, mv: Float = 0
                        for i in 0..<nx { mu += u[i]; mv += v[i] }
                        mu /= Float(nx)
                        mv /= Float(nx)
                        for i in 0..<nx {
                            let du = u[i] - mu, dv = v[i] - mv
                            saa += du * du
                            sbb += dv * dv
                            sab += du * dv
                        }
                    }
                }
            }
        }
    }
    // Next to nothing on either side (a blank stretch): nothing to disagree about.
    // (Cells are sums of four pixels, so a spread of 2 levels a pixel is 8 here.)
    let count = Float(nx * ny)
    guard saa > count * 64, sbb > count * 64 else { return 1 }
    return Double(sab / (saa * sbb).squareRoot())
}

/// One frame of the tracked area: its gray pixels and row profile.
struct TrackFrame {
    let g: Gray
    let rows: [Float]
}

/// Frame-to-frame scroll estimate: each frame is lined up with a keyframe,
/// and the content offset (points) follows. Kept apart from the capture so it
/// can be tested on made-up frames.
struct Motion {
    /// The frame others are lined up with, and the content offset it was taken at.
    var key: TrackFrame?
    var keyContent = CGPoint.zero
    /// Where the content is now, relative to where the page was first read.
    var content = CGPoint.zero

    enum Step { case keyed, still, moved, lost }

    /// Take in one frame (`sx`, `sy`: frame pixels a point).
    mutating func feed(_ cur: TrackFrame, sx: Double, sy: Double) -> Step {
        guard let key, key.g.w == cur.g.w, key.g.h == cur.g.h else {
            rekey(cur)
            return .keyed
        }
        let n = cur.g.h, w = cur.g.w
        // Where the content is expected, from where it was last seen (key pixels).
        let gy = Int(((content.y - keyContent.y) * sy).rounded())
        let gx = Int(((content.x - keyContent.x) * sx).rounded())
        // Only the middle of the area is compared: a page's sticky header (or
        // footer) stays put while the rest scrolls under it.
        let top = n * 14 / 100, bottom = n - n * 8 / 100, band = bottom - top
        /// Rows lined up over the columns both frames share when shifted sideways by xi.
        func rows(_ xi: Int, _ guess: Int) -> Shift? {
            guard abs(xi) < w - 40 else { return nil }
            let ka = xi == 0 ? key.rows : rowProfile(key.g, cols: max(0, -xi)..<min(w, w - xi))
            let kb = xi == 0 ? cur.rows : rowProfile(cur.g, cols: max(0, xi)..<min(w, w + xi))
            let k = rowBuckets
            return bestShift(Array(ka[(top * k)..<(bottom * k)]), Array(kb[(top * k)..<(bottom * k)]), n: band, k: k, guess: guess,
                             maxShift: Int(Double(band) * 0.85), minOverlap: max(24, band / 6))
        }
        var found = rows(gx, gy)
        var dx = Double(gx)
        // Sideways too, whenever anything moved (a trackpad drifts sideways as it
        // scrolls) or the rows don't line up perfectly.
        if found == nil || found!.cost > 0.02 || found!.s != 0 || gx != 0 {
            let si = found.map { Int($0.s.rounded()) } ?? gy
            let lo = max(top, top - si), hi = min(bottom, bottom - si)
            if hi - lo > 24 {
                let ca = colProfile(key.g, rows: lo..<hi), cb = colProfile(cur.g, rows: (lo + si)..<(hi + si))
                if let h = bestShift(ca, cb, n: w, k: 8, guess: gx, maxShift: Int(Double(w) * 0.6), minOverlap: max(24, w / 5)) {
                    let hx = abs(h.s) < 0.3 ? 0 : h.s
                    let xi = Int(hx.rounded())
                    if xi != gx, let again = rows(xi, si) {
                        // Rows again, over the columns both frames share.
                        found = again
                        dx = hx
                    } else if found != nil {
                        dx = hx
                    }
                }
            }
        }
        // Make sure in the pixels themselves: another page of similar text can line up in outline.
        if let f = found, !(f.s == 0 && dx == 0 && f.cost < 0.03),
           sameContent(key.g, cur.g, dx: dx, dy: f.s, rows: top..<bottom) < 0.4 {
            found = nil
        }
        guard let shift = found else {
            // Nothing lines up: the page changed (or jumped further than a screen).
            rekey(cur)
            return .lost
        }
        let next = CGPoint(x: keyContent.x + dx / sx, y: keyContent.y + shift.s / sy)
        var step = Step.still
        if abs(next.x - content.x) > 0.2 || abs(next.y - content.y) > 0.2 {
            content = next
            step = .moved
        }
        // A new keyframe once the old one has mostly scrolled away.
        if abs(shift.s) > Double(band) * 0.4 || abs(dx) > Double(w) * 0.4 { rekey(cur) }
        return step
    }

    mutating func rekey(_ f: TrackFrame?) {
        key = f
        keyContent = content
    }

    /// A read found the estimate off by `c`.
    mutating func correct(_ c: CGPoint) {
        content.x += c.x
        content.y += c.y
        keyContent.x += c.x
        keyContent.y += c.y
    }
}

final class Tracker: NSObject, SCStreamOutput, SCStreamDelegate {
    static let shared = Tracker()
    let q = DispatchQueue(label: "maven.track", qos: .userInteractive)
    private var scStream: SCStream?
    private(set) var running = false
    private var gen = 0
    private var windowID: CGWindowID = 0
    private var pid: pid_t = 0
    /// The window's frame now, and when the page was first read (global points).
    private var frame = CGRect.zero
    private var frame0 = CGRect.zero
    /// What is tracked: the scrolling area (or the column the marks are in), in window points.
    private var region = CGRect.zero
    /// Where marks may show: the scrolling area, or the window below its title bar (window points).
    private var clipRel = CGRect.zero
    private var hasViewport = false
    private var motion = Motion()
    private var onScreen = true
    private var holes: [CGRect] = []
    /// The content changed beyond recognition: marks stay hidden until a read finds them.
    private var hidden = false
    private var dirty = false
    private var unsureSince: Date?
    private var reading = false
    private var lastRead = Date.distantPast
    private var settleGen = 0
    private var poll: DispatchSourceTimer?
    private var lastSent = ""

    // Called on q.
    func start() {
        if running { widen(); return }
        pageLock.lock()
        let wid = page.windowID, p = page.pid, f0 = page.winFrame0, vp = page.viewport, shot = page.shot
        let anchorBand = page.anchors.isEmpty ? nil : unionAll(page.anchors.flatMap(\.rects))
        pageLock.unlock()
        guard wid != 0, f0.width > 40, f0.height > 40 else { armScrollFallback(true); return }
        running = true
        gen += 1
        windowID = wid
        pid = p
        frame0 = f0
        frame = windowBounds(wid)?.bounds ?? f0
        motionLock.lock(); let c0 = motionContent; motionLock.unlock()
        motion = Motion()
        motion.content = c0
        motion.keyContent = c0
        hidden = false
        dirty = false
        unsureSince = nil
        lastSent = ""
        region = trackRegion(f0: f0, vp: vp, band: anchorBand, size: frame.size)
        guard region.width > 40, region.height > 40 else { running = false; armScrollFallback(true); return }
        hasViewport = vp != nil
        clipRel = clipArea(f0: f0, vp: vp, size: frame.size)
        // The read itself is the first keyframe, so a scroll between reading the
        // page and the first mark is caught too.
        if let shot, let g = shot.gray, abs(shot.frame.width - f0.width) < 1, abs(shot.frame.height - f0.height) < 1,
           let part = cropGray(g, x: Int(region.minX), y: Int(region.minY), w: Int(region.width), h: Int(region.height)) {
            // The shot is in page space at the content offset it was read at.
            let readContent = CGPoint(x: f0.minX - shot.frame.minX, y: f0.minY - shot.frame.minY)
            motion.key = TrackFrame(g: part, rows: rowProfile(part))
            motion.keyContent = readContent
        }
        let g = gen
        Task {
            guard let win = await scWindow(wid) else {
                self.q.async { self.fail(g) }
                return
            }
            do {
                let filter = SCContentFilter(desktopIndependentWindow: win)
                let cfg = self.config(for: win.frame.size)
                let s = SCStream(filter: filter, configuration: cfg, delegate: self)
                try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.q)
                try await s.startCapture()
                self.q.async {
                    if self.gen == g && self.running {
                        self.scStream = s
                        armScrollFallback(false)
                    } else {
                        Task { try? await s.stopCapture() }
                    }
                }
            } catch {
                self.q.async { self.fail(g) }
            }
        }
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + 0.1, repeating: 0.1)
        t.setEventHandler { [weak self] in self?.pollWindow() }
        t.resume()
        poll = t
        publish(force: true)
    }

    // Called on q.
    func stop() {
        guard running else { return }
        running = false
        gen += 1
        poll?.cancel()
        poll = nil
        if let s = scStream { Task { try? await s.stopCapture() } }
        scStream = nil
        motion.key = nil
        emit(["event": "track", "dx": 0, "dy": 0, "show": false, "stopped": true])
    }

    /// The tracker couldn't follow the window: the marks stay where they are
    /// and are cleared the moment you scroll (as before tracking).
    private func fail(_ g: Int) {
        guard gen == g, running else { return }
        running = false
        gen += 1
        poll?.cancel()
        poll = nil
        scStream = nil
        motion.key = nil
        armScrollFallback(true)
    }

    /// What is tracked (window points): the scrolling area if the app says;
    /// otherwise the window below its title bar, narrowed to the column the
    /// marks are in.
    private func trackRegion(f0: CGRect, vp: CGRect?, band: CGRect?, size: CGSize) -> CGRect {
        var reg: CGRect
        if let vp {
            reg = vp.offsetBy(dx: -f0.minX, dy: -f0.minY)
        } else {
            reg = CGRect(x: 0, y: 28, width: size.width, height: max(40, size.height - 28))
            if let band {
                let x0 = max(0, band.minX + motion.content.x - f0.minX - 160)
                let x1 = min(size.width, band.maxX + motion.content.x - f0.minX + 160)
                if x1 - x0 > 80 { reg = CGRect(x: x0, y: reg.minY, width: x1 - x0, height: reg.height) }
            }
        }
        return reg.intersection(CGRect(x: 0, y: 0, width: size.width, height: size.height)).integral
    }

    private func clipArea(f0: CGRect, vp: CGRect?, size: CGSize) -> CGRect {
        let whole = CGRect(x: 0, y: 0, width: size.width, height: size.height)
        if let vp { return vp.offsetBy(dx: -f0.minX, dy: -f0.minY).intersection(whole) }
        return CGRect(x: 0, y: 28, width: size.width, height: max(40, size.height - 28)).intersection(whole)
    }

    /// Marks were added while tracking: make sure the tracked area covers them.
    private func widen() {
        pageLock.lock()
        let vp = page.viewport, f0 = page.winFrame0
        let band = page.anchors.isEmpty ? nil : unionAll(page.anchors.flatMap(\.rects))
        pageLock.unlock()
        let reg = trackRegion(f0: f0, vp: vp, band: band, size: frame.size)
        guard reg.width > 40, reg.height > 40, !region.contains(reg) else { return }
        region = region.union(reg).intersection(CGRect(x: 0, y: 0, width: frame.width, height: frame.height)).integral
        motion.rekey(nil)
    }

    private func config(for size: CGSize) -> SCStreamConfiguration {
        let cfg = SCStreamConfiguration()
        cfg.width = max(2, Int(size.width.rounded()))
        cfg.height = max(2, Int(size.height.rounded()))
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 60)
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = false
        cfg.queueDepth = 4
        cfg.scalesToFit = true
        return cfg
    }

    private func windowBounds(_ id: CGWindowID) -> (bounds: CGRect, onScreen: Bool)? {
        guard let info = (CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]])?.first,
              let b = cgRect(info[kCGWindowBounds as String]) else { return nil }
        return (b, (info[kCGWindowIsOnscreen as String] as? Bool) ?? false)
    }

    private func pollWindow() {
        guard running else { return }
        guard let wb = windowBounds(windowID) else {
            // The window closed.
            pageLock.lock(); let ids = page.anchors.map(\.id); pageLock.unlock()
            emit(["event": "trackMarks", "lost": ids, "moved": [Any](), "found": [String]()])
            stop()
            return
        }
        let b = wb.bounds, on = wb.onScreen
        if b.size != frame.size {
            // Resized: the content may reflow. Carry on from the next frame and read again once it settles.
            frame = b
            motion.rekey(nil)
            hidden = true
            dirty = true
            if let s = scStream { let cfg = config(for: b.size); Task { try? await s.updateConfiguration(cfg) } }
            region = region.intersection(CGRect(x: 0, y: 0, width: b.width, height: b.height))
            clipRel = hasViewport ? clipRel.intersection(CGRect(x: 0, y: 0, width: b.width, height: b.height))
                : CGRect(x: 0, y: 28, width: b.width, height: max(40, b.height - 28))
            scheduleSettle()
        } else if b.origin != frame.origin {
            frame = b
        }
        onScreen = on
        var hs: [CGRect] = []
        if on, let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow], windowID) as? [[String: Any]] {
            let mine: Set<Int> = [Int(getpid()), Int(getppid())]
            let clip = clipRel.offsetBy(dx: frame.minX, dy: frame.minY)
            for w in above {
                guard let layer = w[kCGWindowLayer as String] as? Int, layer == 0,
                      let owner = w[kCGWindowOwnerPID as String] as? Int, !mine.contains(owner),
                      let r = cgRect(w[kCGWindowBounds as String]), r.intersects(clip) else { continue }
                if let alpha = w[kCGWindowAlpha as String] as? Double, alpha < 0.05 { continue }
                hs.append(r)
            }
        }
        holes = hs
        if let since = unsureSince, Date().timeIntervalSince(since) > 1.5 { settle() }
        publish()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, running, stream === scStream,
              let atts = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let info = atts.first, let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue: raw), status == .complete,
              let pb = CMSampleBufferGetImageBuffer(sb) else { return }
        let bw = CGFloat(CVPixelBufferGetWidth(pb)), bh = CGFloat(CVPixelBufferGetHeight(pb))
        guard frame.width > 0, frame.height > 0 else { return }
        let sx = bw / frame.width, sy = bh / frame.height
        let r = CGRect(x: region.minX * sx, y: region.minY * sy, width: region.width * sx, height: region.height * sy)
        guard let g = grayFrame(pb, r) else { return }
        process(TrackFrame(g: g, rows: rowProfile(g)), sx: Double(sx), sy: Double(sy))
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        q.async { if stream === self.scStream { self.scStream = nil; self.stop() } }
    }

    private func process(_ cur: TrackFrame, sx: Double, sy: Double) {
        switch motion.feed(cur, sx: sx, sy: sy) {
        case .keyed:
            break
        case .still:
            unsureSince = nil
        case .moved:
            unsureSince = nil
            dirty = true
            publish()
            scheduleSettle()
        case .lost:
            if unsureSince == nil { unsureSince = Date() }
            dirty = true
            if !hidden { hidden = true; publish(force: true) }
            scheduleSettle()
        }
    }

    private func publish(force: Bool = false) {
        let win = CGPoint(x: frame.minX - frame0.minX, y: frame.minY - frame0.minY)
        let content = motion.content
        motionLock.lock(); motionContent = content; motionWin = win; motionLock.unlock()
        let clip = clipRel.offsetBy(dx: frame.minX, dy: frame.minY)
        let dx = ((content.x + win.x) * 4).rounded() / 4, dy = ((content.y + win.y) * 4).rounded() / 4
        let show = running && onScreen && !hidden
        let sig = "\(dx) \(dy) \(rectArr(clip)) \(holes.map(rectArr)) \(show)"
        if !force && sig == lastSent { return }
        lastSent = sig
        emit(["event": "track", "dx": dx, "dy": dy, "clip": rectArr(clip), "holes": holes.map(rectArr), "show": show])
    }

    private func scheduleSettle() {
        settleGen += 1
        let g = settleGen
        q.asyncAfter(deadline: .now() + 0.35) { [weak self] in
            guard let self, self.running, g == self.settleGen else { return }
            self.settle()
        }
    }

    /// Scrolling stopped: read the window again and check every mark against its words.
    private func settle() {
        guard running, dirty || hidden else { return }
        if reading || Date().timeIntervalSince(lastRead) < 0.9 {
            q.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.settle() }
            return
        }
        reading = true
        lastRead = Date()
        dirty = false
        let wid = windowID, p = pid, g = gen
        Task.detached {
            var read: IngestResult?
            if let win = await scWindow(wid), let r = try? await readWindow(win, pid: p) {
                read = ingest(r, fresh: false)
            }
            let out = read
            self.q.async {
                self.reading = false
                guard self.gen == g, self.running else { return }
                guard let res = out else { self.dirty = true; return }
                self.apply(res)
            }
        }
    }

    /// Take in what a read of the window found (called on q): the scroll
    /// estimate corrected, and marks moved, lost or found again.
    func apply(_ res: IngestResult) {
        guard running else { return }
        if res.fresh { stop(); return }
        if res.correction != .zero { motion.correct(res.correction) }
        if res.matched || !res.moved.isEmpty || !res.found.isEmpty { hidden = false }
        unsureSince = nil
        if !res.moved.isEmpty || !res.lost.isEmpty || !res.found.isEmpty {
            emit(["event": "trackMarks",
                  "moved": res.moved.map { ["id": $0.0, "rects": $0.1.map(rectJSON)] as [String: Any] },
                  "lost": res.lost, "found": res.found])
        }
        publish(force: true)
    }
}

/// Pin marks to the page (and start tracking). `list`: [{id, text, rects, figure}].
func addAnchors(_ list: [[String: Any]]) {
    pageLock.lock()
    for a in list {
        guard let id = a["id"] as? String else { continue }
        let rects = (a["rects"] as? [Any] ?? []).compactMap(rectFrom)
        guard !rects.isEmpty else { continue }
        page.anchors.removeAll { $0.id == id }
        page.anchors.append(Anchor(id: id, quote: fold((a["text"] as? String) ?? "").chars, rects: rects, figure: (a["figure"] as? Bool) ?? false))
    }
    pageLock.unlock()
}

func dropAnchors() {
    pageLock.lock(); page.anchors = []; pageLock.unlock()
}

// MARK: - When marks can't be tracked

/// If the tracker can't follow the window, marks are cleared the moment you
/// scroll (as before tracking): a mark left behind on moved content would
/// point at the wrong thing.
var scrollFallback: Any?

func armScrollFallback(_ on: Bool) {
    DispatchQueue.main.async {
        if on, scrollFallback == nil {
            scrollFallback = NSEvent.addGlobalMonitorForEvents(matching: [.scrollWheel]) { _ in
                emit(["event": "scroll"])
                armScrollFallback(false)
            }
        } else if !on, let m = scrollFallback {
            NSEvent.removeMonitor(m)
            scrollFallback = nil
        }
    }
}

/// A read taken outside the tracker (a new question, a circled region): a new
/// page stops it; otherwise it takes in the correction and the marks' news.
func afterRead(_ res: IngestResult) {
    let t = Tracker.shared
    t.q.async { if res.fresh { t.stop() } else { t.apply(res) } }
}

// MARK: - Commands

/// Read an app's front window into the page (the `ocr` command): the text of
/// what you're looking at, for the reading context, the lesson prompt and the marks.
func readApp(pid: pid_t) async throws -> [String: Any] {
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
    let wanted = frontWindowId(pid: pid)
    let candidates = content.windows.filter { $0.owningApplication?.processID == pid && $0.windowLayer == 0 }
    guard let win = candidates.first(where: { $0.windowID == wanted })
        ?? candidates.max(by: { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }) else {
        throw NSError(domain: "maven", code: 1, userInfo: [NSLocalizedDescriptionKey: "no window to capture"])
    }
    let r = try await readWindow(win, pid: pid)
    afterRead(ingest(r, fresh: false))
    ocrLock.withLock { lastOcr = r.lines }
    return ["text": pagePlainText(), "lines": r.lines.count, "window": rectJSON(win.frame)]
}

/// The `snap` command: capture the region you circled (global points, top-left
/// origin; Maven's own windows left out) and read it. It joins the page of the
/// window under it (circling in the window Maven is already teaching from
/// keeps its line numbers); the rest of that window is read in the background,
/// so marks can point anywhere on it.
func snapRegion(rect: CGRect, poly: [CGPoint]) async throws -> [String: Any] {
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
    guard !local.isNull, local.width >= 4, local.height >= 4 else {
        throw NSError(domain: "maven", code: 3, userInfo: [NSLocalizedDescriptionKey: "empty region"])
    }
    let cfg = SCStreamConfiguration()
    cfg.sourceRect = local
    cfg.width = Int(local.width * scale)
    cfg.height = Int(local.height * scale)
    cfg.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)

    let gframe = CGRect(x: display.frame.minX + local.minX, y: display.frame.minY + local.minY, width: local.width, height: local.height)
    let lines = try ocrLines(image, frame: gframe)
    let inside = lines.filter { line in
        let g = globalRect(line)
        return pointInPolygon(CGPoint(x: g.midX, y: g.midY), poly)
    }
    ocrLock.withLock { lastOcr = lines }
    setFocus(gframe)
    let win = windowAt(center, in: content)
    let owner = win?.owningApplication?.processID ?? 0
    let read = ReadResult(lines: lines, image: image, frame: gframe, winFrame: win?.frame ?? gframe,
                          windowID: win?.windowID ?? 0, pid: owner, viewport: nil, content: contentOffset())
    afterRead(ingest(read, fresh: false))
    if let win {
        Task.detached {
            if let full = try? await readWindow(win, pid: owner) { afterRead(ingest(full, fresh: false)) }
        }
    }
    let pick = inside.isEmpty ? lines : inside
    return ["image": jpegBase64(image, maxSide: 1280), "mime": "image/jpeg",
            "text": pick.map { $0.text }.joined(separator: "\n"),
            "around": lines.map { $0.text }.joined(separator: "\n"),
            "lines": pick.count]
}

/// Where the selected text is on screen (global points), if the app says.
func selectionBounds(_ el: AXUIElement) -> CGRect? {
    func bounds(_ param: String, _ arg: AnyObject) -> CGRect? {
        var out: CFTypeRef?
        guard AXUIElementCopyParameterizedAttributeValue(el, param as CFString, arg, &out) == .success, let v = out,
              CFGetTypeID(v) == AXValueGetTypeID() else { return nil }
        var r = CGRect.zero
        guard AXValueGetValue(v as! AXValue, .cgRect, &r), r.width >= 1 || r.height >= 1 else { return nil }
        return r
    }
    if let range = axAttr(el, kAXSelectedTextRangeAttribute), let r = bounds(kAXBoundsForRangeParameterizedAttribute, range) { return r }
    if let marker = axAttr(el, "AXSelectedTextMarkerRange"), let r = bounds("AXBoundsForTextMarkerRange", marker) { return r }
    return nil
}

/// The helper commands for the page and the marks on it. false: not one of them.
func handlePage(_ cmd: String, _ msg: [String: Any], _ id: Any) -> Bool {
    switch cmd {
    case "ocr":
        let pid = pid_t(msg["pid"] as? Int ?? Int(frontmostApp()?.processIdentifier ?? 0))
        Task {
            do { reply(id, try await readApp(pid: pid)) } catch { fail(id, error.localizedDescription) }
        }
    case "snap":
        let r = CGRect(x: msg["x"] as? Double ?? 0, y: msg["y"] as? Double ?? 0, width: msg["w"] as? Double ?? 0, height: msg["h"] as? Double ?? 0)
        let poly = (msg["poly"] as? [[Double]] ?? []).compactMap { $0.count == 2 ? CGPoint(x: $0[0], y: $0[1]) : nil }
        Task {
            do { reply(id, try await snapRegion(rect: r, poly: poly)) } catch { fail(id, error.localizedDescription) }
        }
    case "screenText":
        reply(id, pageText(limit: msg["limit"] as? Int ?? 3500))
    case "screenImage":
        reply(id, pageImage(maxWidth: msg["maxWidth"] as? Int ?? 1280) ?? NSNull())
    case "locate":
        // The old form: exact words, and where they are on screen right now.
        let d = currentDelta()
        let quotes = msg["texts"] as? [String] ?? []
        reply(id, quotes.map { q -> [[String: Double]] in
            guard !q.isEmpty, let r = resolve(["text": q]), let rects = r["rects"] as? [[String: Double]] else { return [] }
            return rects.compactMap { rectFrom($0) }.map { rectJSON($0.offsetBy(dx: d.x, dy: d.y)) }
        })
    case "locate2":
        reply(id, locateAll(msg["anchors"] as? [[String: Any]] ?? []))
    case "track":
        if msg["on"] as? Bool ?? false {
            addAnchors(msg["anchors"] as? [[String: Any]] ?? [])
            Tracker.shared.q.async { Tracker.shared.start() }
        } else {
            dropAnchors()
            armScrollFallback(false)
            Tracker.shared.q.async { Tracker.shared.stop() }
        }
        reply(id, true)
    case "clearOcr":
        resetPage()
        ocrLock.withLock { lastOcr = [] }
        armScrollFallback(false)
        Tracker.shared.q.async { Tracker.shared.stop() }
        reply(id, true)
    case "watchScroll":
        // Marks follow the page now (see "track"); kept for older callers.
        reply(id, true)
    default:
        return false
    }
    return true
}
