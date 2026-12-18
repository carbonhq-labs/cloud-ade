// swift scripts/canvas-bench/wkwebview-raf.swift
// Opens a plain WKWebView on the main screen and times requestAnimationFrame for three seconds,
// first with WebKit's defaults, then with "Prefer Page Rendering Updates near 60fps" turned off
// through the private _WKFeature API. Answers whether a WKWebView can draw at 120 Hz here.
import AppKit
import WebKit

let html = """
<body style="margin:0;background:#222"><div id=b style="width:80px;height:80px;background:#5fc2ad;will-change:transform"></div>
<script>
const t = []; let start;
function f(now) { start ??= now; t.push(now); b.style.transform = `translateX(${(now - start) / 4 % 600}px)`;
  if (now - start < 3000) requestAnimationFrame(f);
  else { const d = t.slice(1).map((x, i) => x - t[i]).sort((a, b) => a - b);
    const q = p => d[Math.min(d.length - 1, Math.floor(p * d.length))];
    webkit.messageHandlers.done.postMessage(JSON.stringify({ frames: d.length, fps: +(1000 * d.length / (t.at(-1) - t[0])).toFixed(1), p50: +q(.5).toFixed(2), p95: +q(.95).toFixed(2) })); } }
requestAnimationFrame(f);
</script></body>
"""

final class Probe: NSObject, WKScriptMessageHandler {
  var runs: [(String, Bool?, Bool)] = [("defaults", nil, false), ("near60 off at creation", false, false), ("near60 on at creation", true, false), ("near60 off after creation", false, true)]
  var window: NSWindow!
  var label = ""
  func message() {}
  func next() {
    guard !runs.isEmpty else { NSApp.terminate(nil); return }
    let (name, near60, late) = runs.removeFirst()
    label = name
    let config = WKWebViewConfiguration()
    config.userContentController.add(self, name: "done")
    if let near60, !late { setFeature(config.preferences, "PreferPageRenderingUpdatesNear60FPSEnabled", near60) }
    let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 700, height: 200), configuration: config)
    window.contentView = view
    // What Tauri's with_webview would do: the view exists, its preferences are changed in place.
    if let near60, late { setFeature(view.configuration.preferences, "PreferPageRenderingUpdatesNear60FPSEnabled", near60) }
    view.loadHTMLString(html, baseURL: nil)
  }
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    print("\(label): \(m.body)")
    c.removeScriptMessageHandler(forName: "done")
    DispatchQueue.main.async { self.next() }
  }
}

/// Every feature key WebKit knows; the 60fps one is matched by name, since the key's spelling moved across releases.
func features() -> [NSObject] {
  (WKPreferences.self as AnyObject).perform(NSSelectorFromString("_features"))?.takeUnretainedValue() as? [NSObject] ?? []
}
func setFeature(_ prefs: WKPreferences, _ key: String, _ on: Bool) {
  guard let feature = features().first(where: { ($0.value(forKey: "key") as? String) == key }) else {
    print("no feature \(key)"); return
  }
  let sel = NSSelectorFromString("_setEnabled:forFeature:")
  typealias Fn = @convention(c) (AnyObject, Selector, Bool, AnyObject) -> Void
  unsafeBitCast(prefs.method(for: sel), to: Fn.self)(prefs, sel, on, feature)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
for s in NSScreen.screens {
  print("screen \(s.localizedName): maximumFramesPerSecond=\(s.maximumFramesPerSecond) min=\(s.minimumRefreshInterval) max=\(s.maximumRefreshInterval)")
}
for f in features() {
  let key = f.value(forKey: "key") as? String ?? ""
  if key.lowercased().contains("60") || key.lowercased().contains("fps") || key.lowercased().contains("framerate") {
    let on = (WKPreferences().perform(NSSelectorFromString("_isEnabledForFeature:"), with: f) != nil)
    print("feature \(key) (default seen as \(on ? "on?" : "off?"))")
  }
}
let probe = Probe()
probe.window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 700, height: 200), styleMask: [.titled], backing: .buffered, defer: false)
probe.window.title = "rAF probe"
probe.window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
probe.next()
app.run()
