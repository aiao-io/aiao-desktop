// Mica 随附的采集程序（ADESK-US-220）。由网关进程启动，只经标准输入输出往来，不开网络端口。
//   check    退出码 0 表示已有屏幕录制授权
//   request  弹出系统授权框，并打开系统设置里的对应页面
//   serve    逐行读 JSON 命令，直到标准输入关闭
import AppKit

setbuf(stdout, nil)
signal(SIGPIPE, SIG_IGN)
// 命令行程序直接用 ScreenCaptureKit 会因为没有连上窗口服务而中止，先取一次主屏即可建立连接。
_ = CGMainDisplayID()

let output = Output()
var capture: (session: UInt32, run: Capture)?

func number(_ request: [String: Any], _ key: String) -> Int? { (request[key] as? NSNumber)?.intValue }

func handle(_ request: [String: Any]) {
  let id = number(request, "id") ?? 0
  let session = UInt32(truncatingIfNeeded: number(request, "session") ?? 0)
  let current = capture?.session == session ? capture?.run : nil
  switch request["cmd"] as? String {
  case "apps": output.json(["id": id, "apps": Windows.apps()])
  case "icons": output.json(["id": id, "icons": Windows.icons(Set(request["apps"] as? [String] ?? []))])
  case "windows":
    let apps = Set(request["apps"] as? [String] ?? [])
    Windows.content { content in
      guard let content else { return output.json(["id": id, "error": true]) }
      output.json(["id": id, "windows": Windows.list(content, apps: apps)])
    }
  case "start":
    capture?.run.stop()
    guard let window = number(request, "window"), let app = request["app"] as? String else { return }
    let run = Capture(session: session, window: CGWindowID(window), app: app, output: output)
    capture = (session, run)
    run.start()
  case "ack": current?.acknowledge(number(request, "count") ?? 0)
  case "refresh": current?.refresh()
  case "stop":
    current?.stop()
    if current != nil { capture = nil }
  default: break
  }
}

switch CommandLine.arguments.dropFirst().first {
case "check": exit(CGPreflightScreenCaptureAccess() ? 0 : 1)
case "request":
  if !CGRequestScreenCaptureAccess(),
    let page = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
  {
    NSWorkspace.shared.open(page)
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
    exit(0)
  }.start()
  // 正在运行的应用列表要靠主线程的事件循环更新。
  RunLoop.main.run()
default: exit(64)
}
