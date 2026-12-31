// Mica 随附的采集程序（ADESK-US-220）。由网关进程启动，只经标准输入输出往来，不开网络端口。
//   check    退出码 0 表示已有屏幕录制授权
//   request  弹出系统授权框，并打开系统设置里的对应页面；还没有授权时先清掉旧版 Mica 留下的记录
//   check-input、request-input  同上，换成操作鼠标和键盘要用的「辅助功能」授权
//   serve    逐行读 JSON 命令，直到标准输入关闭
import AppKit

setbuf(stdout, nil)
signal(SIGPIPE, SIG_IGN)
// 它和 Mica 在同一个应用包里。打开窗口要用到 NSScreen、NSEvent，系统会因此把它登记成又一个前台应用，
// 程序坞里就多出一个 Mica 图标。一开始就声明它只在后台运行。
NSApplication.shared.setActivationPolicy(.prohibited)
// 命令行程序直接用 ScreenCaptureKit 会因为没有连上窗口服务而中止，先取一次主屏即可建立连接。
_ = CGMainDisplayID()

let output = Output()
/// 正在查看的窗口，每个窗口一路。
var captures: [UInt32: Capture] = [:]

func number(_ request: [String: Any], _ key: String) -> Int? { (request[key] as? NSNumber)?.intValue }
func real(_ request: [String: Any], _ key: String) -> Double { (request[key] as? NSNumber)?.doubleValue ?? 0 }

func openPrivacy(_ page: String) {
  URL(string: "x-apple.systempreferences:com.apple.preference.security?\(page)").map { _ = NSWorkspace.shared.open($0) }
}

/// 系统按签名记授权。Mica 更新后，旧版的记录还在，设置里的开关也开着，却对不上新版，关掉再打开也不会改。
/// 清掉 Mica 自己的这一条，系统才会按现在的版本重新登记。不在应用包里运行时没有标识，什么也不清。
func forget(_ service: String) {
  guard let app = Bundle.main.bundleIdentifier else { return }
  let reset = Process()
  reset.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
  reset.arguments = ["reset", service, app]
  reset.standardOutput = FileHandle.nullDevice
  reset.standardError = FileHandle.nullDevice
  if (try? reset.run()) != nil { reset.waitUntilExit() }
}

func handle(_ request: [String: Any]) {
  let id = number(request, "id") ?? 0
  let session = UInt32(truncatingIfNeeded: number(request, "session") ?? 0)
  let current = captures[session]
  switch request["cmd"] as? String {
  case "apps": output.json(["id": id, "apps": Apps.running()])
  case "installed": Apps.queue.async { output.json(["id": id, "apps": Apps.installed()]) }
  case "describe":
    let apps = request["apps"] as? [String] ?? [], paths = request["paths"] as? [String] ?? []
    Apps.queue.async { output.json(["id": id, "apps": Apps.describe(ids: apps) + Apps.describe(paths: paths)]) }
  case "icons":
    let apps = request["apps"] as? [String] ?? [], size = min(256, max(16, number(request, "size") ?? 48))
    Apps.queue.async { output.json(["id": id, "icons": Apps.icons(apps, size: size)]) }
  case "open":
    Apps.open(request["app"] as? String ?? "") { output.json($0 ? ["id": id] : ["id": id, "error": true]) }
  case "windows":
    let apps = Set(request["apps"] as? [String] ?? [])
    Windows.content { content in
      guard let content else { return output.json(["id": id, "error": true]) }
      output.json(["id": id, "windows": Windows.list(content, apps: apps)])
    }
  case "start":
    guard let window = number(request, "window"), let app = request["app"] as? String else { return }
    let control = request["control"] as? Bool ?? false
    let run = Capture(session: session, window: CGWindowID(window), app: app, control: control, output: output) {
      DispatchQueue.main.async { captures[session] = nil }
    }
    captures[session] = run
    run.start()
  case "ack": current?.acknowledge(number(request, "count") ?? 0)
  case "refresh": current?.refresh()
  case "input": current?.operate(request)
  case "arrange": current?.arrange(request)
  case "stop": current?.stop()
  default: break
  }
}

switch CommandLine.arguments.dropFirst().first {
case "check": exit(CGPreflightScreenCaptureAccess() ? 0 : 1)
case "request":
  if !CGPreflightScreenCaptureAccess() {
    forget("ScreenCapture")
    if !CGRequestScreenCaptureAccess() { openPrivacy("Privacy_ScreenCapture") }
  }
  exit(0)
case "check-input": exit(Input.permitted ? 0 : 1)
case "request-input":
  if !Input.permitted {
    forget("Accessibility")
    if !AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue(): true] as CFDictionary) {
      openPrivacy("Privacy_Accessibility")
    }
  }
  exit(0)
case "serve":
  // 进程里第一次建硬件编码器要近一秒，先建一个，打开窗口时就不用等。
  DispatchQueue.global(qos: .userInitiated).async { Encoder(width: 640, height: 480)?.finish() }
  Thread {
    while let line = readLine() {
      guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any] else { continue }
      DispatchQueue.main.async { handle(request) }
    }
    // 网关退出或关掉了标准输入：先处理完已经收到的命令，别让目标应用里留着按下的键。
    DispatchQueue.main.async {
      captures.values.forEach { $0.leave() }
      exit(0)
    }
  }.start()
  // 正在运行的应用列表要靠主线程的事件循环更新。
  RunLoop.main.run()
default: exit(64)
}
