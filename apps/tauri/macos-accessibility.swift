import AppKit
import ApplicationServices

// 经系统辅助功能接口操作一个应用的界面，给 macos-exit-acceptance.mjs 用。每次调用做一件事：
//   <pid> front | hide | state | press <角色> <名称开头> | value <角色> <名称开头> | key <键码> | type <文字> | tree
// 退出码：0 做到了，3 没找到元素，4 没有辅助功能权限，5 动作失败。

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count >= 2, let pid = pid_t(arguments[0]) else {
  fatalError("Usage: macos-accessibility <pid> <command> [arguments]")
}
guard AXIsProcessTrusted() else { exit(4) }

let application = AXUIElementCreateApplication(pid)

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func names(_ element: AXUIElement) -> [String] {
  [kAXTitleAttribute, kAXDescriptionAttribute].compactMap { attribute(element, $0) as? String }
}

/// 深度优先走一遍界面；`visit` 返回 true 就停。
@discardableResult
func walk(_ element: AXUIElement, depth: Int = 0, visit: (AXUIElement, Int) -> Bool) -> Bool {
  if visit(element, depth) { return true }
  let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
  return children.contains { walk($0, depth: depth + 1, visit: visit) }
}

func find(_ role: String, _ prefix: String) -> AXUIElement {
  var found: AXUIElement?
  walk(application) { element, _ in
    guard attribute(element, kAXRoleAttribute) as? String == role,
      names(element).contains(where: { $0.hasPrefix(prefix) })
    else { return false }
    found = element
    return true
  }
  guard let found else { exit(3) }
  return found
}

/// 屏幕上有没有它的普通窗口；隐藏、最小化的窗口不在这份列表里。
func hasVisibleWindow() -> Bool {
  let windows =
    CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
    as? [[CFString: Any]] ?? []
  return windows.contains {
    $0[kCGWindowOwnerPID] as? pid_t == pid && $0[kCGWindowLayer] as? Int == 0
  }
}

/// 键盘焦点所在元素的角色与名称。
func focusedElement() -> String? {
  guard let focused = attribute(application, kAXFocusedUIElementAttribute) else { return nil }
  let element = focused as! AXUIElement
  let role = attribute(element, kAXRoleAttribute) as? String ?? "?"
  return ([role] + names(element).filter { !$0.isEmpty }).joined(separator: " ")
}

func send(_ event: CGEvent?) {
  guard let event else { exit(5) }
  event.postToPid(pid)
}

switch arguments[1] {
case "front":
  let done = AXUIElementSetAttributeValue(application, kAXFrontmostAttribute as CFString, kCFBooleanTrue)
  exit(done == .success ? 0 : 5)
case "hide":
  let done = AXUIElementSetAttributeValue(application, kAXHiddenAttribute as CFString, kCFBooleanTrue)
  exit(done == .success ? 0 : 5)
case "state":
  let state: [String: Any] = [
    "front": attribute(application, kAXFrontmostAttribute) as? Bool ?? false,
    "frontApp": NSWorkspace.shared.frontmostApplication?.localizedName ?? NSNull(),
    "visible": hasVisibleWindow(),
    "focused": focusedElement() ?? NSNull(),
  ]
  print(String(decoding: try! JSONSerialization.data(withJSONObject: state, options: .sortedKeys), as: UTF8.self))
case "press":
  let done = AXUIElementPerformAction(find(arguments[2], arguments[3]), kAXPressAction as CFString)
  exit(done == .success ? 0 : 5)
case "value":
  print(attribute(find(arguments[2], arguments[3]), kAXValueAttribute) as? String ?? "")
case "key":
  let code = CGKeyCode(arguments[2])!
  // 按下与抬起之间、抬起与退出之间都留间隔：紧挨着发、发完就退出，按键可能不生效。
  send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
  usleep(60_000)
  send(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false))
  usleep(100_000)
case "type":
  for character in arguments[2].utf16 {
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
      event?.keyboardSetUnicodeString(stringLength: 1, unicodeString: [character])
      send(event)
    }
    usleep(20_000)
  }
case "tree":
  walk(application) { element, depth in
    let role = attribute(element, kAXRoleAttribute) as? String ?? "?"
    let value = attribute(element, kAXValueAttribute) as? String ?? ""
    print(String(repeating: "  ", count: depth) + role, names(element).filter { !$0.isEmpty }, value.prefix(80))
    return false
  }
default:
  fatalError("Unknown command: \(arguments[1])")
}
