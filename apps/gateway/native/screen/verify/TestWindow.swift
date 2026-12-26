// 远程窗口验收用的测试窗口（ADESK-US-220）。逐行读标准输入的命令：
//   scroll | still | resize <宽> <高> | minimize | restore | close | open | quit
// 启动后与每条命令执行后各回一行 JSON：窗口编号与内容像素尺寸。
import AppKit

final class Chart: NSView {
  var offset = 0
  override var isFlipped: Bool { true }

  /// 固定测试图：从 9 到 14 磅的中英文、细线和色块；滚动时整体上移并显示帧号。
  override func draw(_ dirty: NSRect) {
    NSColor.white.setFill()
    bounds.fill()
    var y = CGFloat(12 - offset % 400)
    for row in 0..<80 {
      let size = CGFloat(9 + row % 6)
      let text = "\(row + offset / 400 * 80)  \(Int(size))pt  Il1 O0 rn m 8B 远程窗口：清晰度核对，微小文字「龘齉」 0123456789"
      let color = row % 5 == 4 ? NSColor.systemRed : NSColor.black
      (text as NSString).draw(
        at: NSPoint(x: 16, y: y),
        withAttributes: [.font: NSFont.systemFont(ofSize: size), .foregroundColor: color])
      y += size + 7
    }
    for index in 0..<24 {
      (index % 2 == 0 ? NSColor.black : NSColor.white).setFill()
      NSRect(x: bounds.width - 40 + CGFloat(index), y: 12, width: 1, height: 40).fill()
    }
  }
}

final class App: NSObject, NSApplicationDelegate {
  var window: NSWindow!
  let chart = Chart()
  var link: CADisplayLink?

  func applicationDidFinishLaunching(_ note: Notification) {
    open()
    report("ready")
    Thread {
      while let line = readLine() { DispatchQueue.main.async { self.run(line.split(separator: " ").map(String.init)) } }
      exit(0)
    }.start()
  }

  func open() {
    window = NSWindow(
      contentRect: NSRect(x: 80, y: 120, width: 701, height: 501),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "AIAO-SCREEN-TEST-TITLE"
    window.isReleasedWhenClosed = false
    window.animationBehavior = .none
    window.contentView = chart
    window.orderFrontRegardless()
  }

  func report(_ command: String) {
    let scale = window.backingScaleFactor
    let row: [String: Any] = [
      "command": command, "window": window.windowNumber, "width": Int(window.frame.width * scale),
      "height": Int(window.frame.height * scale), "scale": Double(scale), "offset": chart.offset,
    ]
    print(String(data: try! JSONSerialization.data(withJSONObject: row), encoding: .utf8)!)
    fflush(stdout)
  }

  func run(_ words: [String]) {
    switch words.first {
    case "scroll":
      link?.invalidate()
      link = chart.displayLink(target: self, selector: #selector(step))
      link?.add(to: .main, forMode: .common)
    case "still":
      link?.invalidate()
      chart.offset = 0
      chart.needsDisplay = true
    case "resize":
      let size = NSSize(width: Double(words[1])!, height: Double(words[2])!)
      window.setFrame(NSRect(origin: window.frame.origin, size: size), display: true)
    case "minimize": window.miniaturize(nil)
    case "restore":
      window.deminiaturize(nil)
      window.orderFrontRegardless()
    case "close":
      // 放掉窗口对象，窗口服务里也随之消失，与文稿类应用关窗一致。
      link?.invalidate()
      print("{\"command\":\"close\"}")
      fflush(stdout)
      window.contentView = nil
      window.close()
      window = nil
      return
    case "open": open()
    case "quit": exit(0)
    default: break
    }
    report(words.first ?? "")
  }

  @objc func step() {
    chart.offset += 5
    chart.needsDisplay = true
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = App()
app.delegate = delegate
app.run()
