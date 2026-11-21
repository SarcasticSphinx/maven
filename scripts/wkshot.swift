// Dev tool: load a page in WKWebView (the engine the Maven board runs in), run JS,
// print its JSON result, save a 2x screenshot. Build: swiftc -O -o /tmp/wkshot scripts/wkshot.swift
// Use: /tmp/wkshot "http://localhost:1420/iso-preview.html?mode=domtest&n=300" - 1200 900 45 "<js returning a value>"
// wkshot URL OUT.png W H WAIT_SECONDS [JS]
// Loads a page in WKWebView (the engine Maven's window uses), waits, optionally
// runs JS (prints the result as JSON), then writes a PNG snapshot.
import Cocoa
import WebKit

let a = CommandLine.arguments
guard a.count >= 6 else { print("usage: wkshot URL OUT W H WAIT [JS]"); exit(2) }
let url = URL(string: a[1])!
let out = a[2]
let W = Double(a[3])!, H = Double(a[4])!, wait = Double(a[5])!
let js: String? = a.count > 6 ? a[6] : nil

final class D: NSObject, WKNavigationDelegate {
  let web: WKWebView
  init(_ w: WKWebView) { web = w }
  func webView(_ w: WKWebView, didFinish n: WKNavigation!) {
    DispatchQueue.main.asyncAfter(deadline: .now() + wait) {
      if let js = js {
        w.callAsyncJavaScript("try { const r = await (async () => { \(js) })(); return JSON.stringify(r); } catch (e) { return 'JSERROR ' + e + ' ' + (e && e.stack); }", arguments: [:], in: nil, in: .page) { res in
          switch res {
          case .success(let v): print((v as? String) ?? "\(v)")
          case .failure(let e): print("evalError", e)
          }
          self.snap()
        }
      } else { self.snap() }
    }
  }
  func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { print("fail", e); exit(1) }
  func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { print("failprov", e); exit(1) }
  func snap() {
    if out == "-" { exit(0) }
    let cfg = WKSnapshotConfiguration()
    cfg.afterScreenUpdates = true
    web.takeSnapshot(with: cfg) { img, err in
      guard let img = img, let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
            let png = rep.representation(using: .png, properties: [:]) else { print("snap failed", err as Any); exit(1) }
      try! png.write(to: URL(fileURLWithPath: out))
      exit(0)
    }
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let win = NSWindow(contentRect: NSRect(x: -20000, y: -20000, width: W, height: H), styleMask: [.borderless], backing: .buffered, defer: false)
let conf = WKWebViewConfiguration()
let web = WKWebView(frame: NSRect(x: 0, y: 0, width: W, height: H), configuration: conf)
win.contentView = web
win.orderFrontRegardless()
let d = D(web)
web.navigationDelegate = d
web.load(URLRequest(url: url))
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("timeout"); exit(3) }
app.run()
