// Draws Maven's app icon (1024px) and menu-bar template icon (44px).
// The mark: one hand-drawn loop (a lasso) and the warm dot of the pen that drew
// it. No lettering. Same path as src/lib/Mark.tsx (32-unit grid, y down).
import AppKit

func png(_ size: Int, _ path: String, _ draw: (CGContext, CGFloat) -> Void) {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                               bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    draw(NSGraphicsContext.current!.cgContext, CGFloat(size))
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

/// The loop on a 32-unit grid, mapped into `box` (y flipped for CoreGraphics).
func loop(in box: CGRect) -> CGPath {
    let k = box.width / 32
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: box.minX + x * k, y: box.maxY - y * k) }
    let path = CGMutablePath()
    path.move(to: p(8.6, 25.2))
    path.addCurve(to: p(12.7, 19.9), control1: p(10, 22.6), control2: p(11.4, 21))
    path.addCurve(to: p(15.2, 6.7), control1: p(7.6, 16.7), control2: p(8.3, 8.6))
    path.addCurve(to: p(26.2, 13.6), control1: p(22.3, 4.8), control2: p(27.5, 8.7))
    path.addCurve(to: p(12.7, 19.9), control1: p(24.9, 18.3), control2: p(18.6, 21.4))
    return path
}
func dotCenter(in box: CGRect) -> CGPoint {
    let k = box.width / 32
    return CGPoint(x: box.minX + 8.6 * k, y: box.maxY - 25.2 * k)
}

// App icon: warm ivory squircle, charcoal loop, terracotta pen dot.
png(1024, CommandLine.arguments[1]) { c, s in
    let inset: CGFloat = 92
    let rect = CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let shape = CGPath(roundedRect: rect, cornerWidth: 186, cornerHeight: 186, transform: nil)
    c.saveGState()
    c.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: NSColor.black.withAlphaComponent(0.22).cgColor)
    c.addPath(shape); c.setFillColor(NSColor(red: 0.98, green: 0.976, blue: 0.96, alpha: 1).cgColor); c.fillPath()
    c.restoreGState()
    c.saveGState()
    c.addPath(shape); c.clip()
    let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: [
        NSColor(red: 0.985, green: 0.98, blue: 0.965, alpha: 1).cgColor,
        NSColor(red: 0.93, green: 0.92, blue: 0.89, alpha: 1).cgColor] as CFArray, locations: [0, 1])!
    c.drawLinearGradient(grad, start: CGPoint(x: 0, y: s), end: CGPoint(x: 0, y: 0), options: [])
    c.restoreGState()
    c.addPath(shape); c.setStrokeColor(NSColor.black.withAlphaComponent(0.08).cgColor); c.setLineWidth(3); c.strokePath()

    let box = CGRect(x: 192, y: 180, width: 640, height: 640)
    c.addPath(loop(in: box))
    c.setStrokeColor(NSColor(red: 0.12, green: 0.118, blue: 0.114, alpha: 1).cgColor)
    c.setLineWidth(54); c.setLineCap(.round); c.setLineJoin(.round); c.strokePath()

    let d = dotCenter(in: box)
    c.saveGState()
    c.setShadow(offset: .zero, blur: 40, color: NSColor(red: 0.85, green: 0.47, blue: 0.34, alpha: 0.55).cgColor)
    c.setFillColor(NSColor(red: 0.85, green: 0.47, blue: 0.34, alpha: 1).cgColor)
    c.fillEllipse(in: CGRect(x: d.x - 62, y: d.y - 62, width: 124, height: 124))
    c.restoreGState()
}

// Menu-bar template icon: black on transparent; macOS tints it.
png(44, CommandLine.arguments[2]) { c, s in
    let box = CGRect(x: 1, y: 1, width: 42, height: 42)
    c.addPath(loop(in: box))
    c.setStrokeColor(NSColor.black.cgColor); c.setLineWidth(3.8); c.setLineCap(.round); c.setLineJoin(.round); c.strokePath()
    let d = dotCenter(in: box)
    c.setFillColor(NSColor.black.cgColor)
    c.fillEllipse(in: CGRect(x: d.x - 4.6, y: d.y - 4.6, width: 9.2, height: 9.2))
}
