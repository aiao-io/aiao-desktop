import AppKit
import ScreenCaptureKit

/// 窗口的即时状态，由系统窗口列表读出，不需要辅助功能授权。
enum WindowState {
  case gone
  case hidden
  case visible(CGRect)
}

enum Windows {
  /// 正在运行、在 Dock 里出现的应用；不含没有标识的程序。
  static func apps() -> [[String: Any]] {
    var names: [String: String] = [:]
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
      if let id = app.bundleIdentifier { names[id] = names[id] ?? app.localizedName ?? id }
    }
    return names.sorted { $0.value.localizedStandardCompare($1.value) == .orderedAscending }
      .map { ["id": $0.key, "name": $0.value] }
  }

  static func icons(_ ids: Set<String>) -> [String: String] {
    var icons: [String: String] = [:]
    for app in NSWorkspace.shared.runningApplications {
      guard let id = app.bundleIdentifier, ids.contains(id), icons[id] == nil,
        let image = app.icon ?? app.bundleURL.map({ NSWorkspace.shared.icon(forFile: $0.path) })
      else { continue }
      guard let bitmap = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 48, pixelsHigh: 48, bitsPerSample: 8,
        samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
      ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { continue }
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = context
      image.draw(in: NSRect(x: 0, y: 0, width: 48, height: 48))
      NSGraphicsContext.restoreGraphicsState()
      if let data = bitmap.representation(using: .png, properties: [:]), data.count <= 16_384 {
        icons[id] = data.base64EncodedString()
      }
    }
    return icons
  }

  static func content(_ done: @escaping (SCShareableContent?) -> Void) {
    SCShareableContent.getExcludingDesktopWindows(true, onScreenWindowsOnly: false) { content, _ in done(content) }
  }

  /// 所选应用的普通窗口，屏幕上的排在前面；没有标题又不在屏幕上的是应用内部用的窗口，不列。
  static func list(_ content: SCShareableContent, apps: Set<String>) -> [[String: Any]] {
    let rows = content.windows.filter { window in
      guard let owner = window.owningApplication, apps.contains(owner.bundleIdentifier) else { return false }
      return window.windowLayer == 0 && window.frame.width >= 40 && window.frame.height >= 40
        && (window.isOnScreen || !(window.title ?? "").isEmpty)
    }
    return (rows.filter(\.isOnScreen) + rows.filter { !$0.isOnScreen }).map { window in
      [
        "id": Int(window.windowID), "app": window.owningApplication!.bundleIdentifier,
        "appName": window.owningApplication!.applicationName, "title": window.title ?? "",
        "width": Int(window.frame.width), "height": Int(window.frame.height),
      ]
    }
  }

  static func state(_ id: CGWindowID) -> WindowState {
    // 按编号直接查：窗口列表接口不返回最小化的窗口，会把它误当成已关闭。
    var pointer = UnsafeRawPointer(bitPattern: UInt(id))
    guard let ids = CFArrayCreate(nil, &pointer, 1, nil),
      let row = (CGWindowListCreateDescriptionFromArray(ids) as? [[CFString: Any]])?.first,
      let bounds = row[kCGWindowBounds] as? NSDictionary, let frame = CGRect(dictionaryRepresentation: bounds)
    else { return .gone }
    return (row[kCGWindowIsOnscreen] as? Bool) == true ? .visible(frame) : .hidden
  }

  /// 锁屏或切到别的用户时不能送画面。
  static var locked: Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
    if (session[kCGSessionOnConsoleKey as String] as? Bool) == false { return true }
    return (session["CGSSessionScreenIsLocked"] as? Bool) == true
  }

  /// 窗口所在屏幕的缩放比例；跨两块屏时取占得多的那块。
  static func scale(_ frame: CGRect) -> CGFloat {
    var displays = [CGDirectDisplayID](repeating: 0, count: 16)
    var count: UInt32 = 0
    CGGetDisplaysWithRect(frame, 16, &displays, &count)
    let area = { (id: CGDirectDisplayID) -> CGFloat in
      let overlap = CGDisplayBounds(id).intersection(frame)
      return overlap.width * overlap.height
    }
    guard let id = displays.prefix(Int(count)).max(by: { area($0) < area($1) }),
      let mode = CGDisplayCopyDisplayMode(id), mode.width > 0
    else { return 1 }
    return CGFloat(mode.pixelWidth) / CGFloat(mode.width)
  }
}
