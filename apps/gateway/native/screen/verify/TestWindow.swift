// 远程窗口验收用的测试窗口（ADESK-US-220）。逐行读标准输入的命令：
//   scroll | still | flip <页数> <间隔毫秒> | resize <宽> <高> | minimize | restore | close | open | quit
// 启动后与每条命令执行后各回一行 JSON：窗口编号与内容像素尺寸。flip 翻完才回，并停在最后一页。
import AppKit

final class Chart: NSView {
  var offset = 0
  /// 大于 0 时画密集的小字，每页内容都不同；码控最容易在这种画面上丢帧或变糊。
  var page = 0
  override var isFlipped: Bool { true }

  private func drawPage() {
    NSColor.white.setFill()
    bounds.fill()
    let glyphs = Array("Il1O0rnm8B远程窗口清晰度核对微小文字龘齉0123456789#%&@")
    let style: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 9), .foregroundColor: NSColor.black,
    ]
    var seed = UInt32(page) &* 2_654_435_761
    for row in 0..<Int(bounds.height / 12) {
      var line = "\(page).\(row) "
      for _ in 0..<Int(bounds.width / 8) {
        seed = seed &* 1_664_525 &+ 1_013_904_223
        line.append(glyphs[Int(seed >> 16) % glyphs.count])
      }
      (line as NSString).draw(at: NSPoint(x: 8, y: CGFloat(row * 12)), withAttributes: style)
    }
    // 左下角八个方块是页码的二进制，低位在左，脚本从收到的画面里读回看到了哪些页。
    for bit in 0..<8 {
      (page >> bit & 1 == 1 ? NSColor.black : NSColor.white).setFill()
      NSRect(x: CGFloat(40 + bit * 16), y: bounds.height - 16, width: 16, height: 16).fill()
    }
  }

  /// 固定测试图：从 9 到 14 磅的中英文、细线和色块；滚动时整体上移并显示帧号。
  override func draw(_ dirty: NSRect) {
    if page > 0 { return drawPage() }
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
      chart.page = 0
      link = chart.displayLink(target: self, selector: #selector(step))
      link?.add(to: .main, forMode: .common)
    case "still":
      link?.invalidate()
      chart.offset = 0
      chart.page = 0
      chart.needsDisplay = true
    case "flip":
      link?.invalidate()
      return flip(Int(words[1])!, every: Double(words[2])! / 1000)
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

  func flip(_ pages: Int, every seconds: Double) {
    var left = pages
    Timer.scheduledTimer(withTimeInterval: seconds, repeats: true) { timer in
      self.chart.page += 1
      self.chart.needsDisplay = true
      left -= 1
      guard left == 0 else { return }
      timer.invalidate()
      self.report("flip")
    }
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
