// 远程窗口的编码器故障（ADESK-US-220），只由 remote-window-faults.verify.mjs 编译进它的临时副本，不进安装包。
//   drop-new        每份新画面第一次编码都被码控丢掉，只有重送同一份才放行
//   broken-encoder  第一个编码器一直出错，换一个就好
//   always-failing  每个编码器都出错
//   drop-refine     补清晰的帧全部丢掉
//   none            编码器没有故障
import CoreVideo
import Foundation

enum Fault {
  private static let mode = ProcessInfo.processInfo.environment["FAULT"]
  private static let log = ProcessInfo.processInfo.environment["FAULT_LOG"].flatMap { fopen($0, "a") }
  private static var previous: CVPixelBuffer?
  private static var luma = Data()
  /// 留着第一个编码器不释放，免得新的拿到同一个地址。
  private static var first: Encoder?

  /// 系统会按屏幕刷新率重送静止窗口的画面，等于一直在替编码器补救。内容没变的都滤掉，窗口才算真的静止。
  /// 留下的原图存一份亮度，脚本拿它和解码结果比清晰度。
  static func repeats(_ image: CVPixelBuffer) -> Bool {
    CVPixelBufferLockBaseAddress(image, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddressOfPlane(image, 0) else { return false }
    let width = CVPixelBufferGetWidth(image), stride = CVPixelBufferGetBytesPerRowOfPlane(image, 0)
    var next = Data(capacity: width * CVPixelBufferGetHeight(image))
    for row in 0..<CVPixelBufferGetHeight(image) {
      next.append(base.advanced(by: row * stride).assumingMemoryBound(to: UInt8.self), count: width)
    }
    guard next != luma else { return true }
    luma = next
    if let path = ProcessInfo.processInfo.environment["FAULT_LOG"] {
      try? next.write(to: URL(fileURLWithPath: path + ".luma"), options: .atomic)
    }
    return false
  }

  static func next(_ encoder: Encoder, _ image: CVPixelBuffer, refine: Bool) -> Encoded? {
    let again = image === previous
    previous = image
    first = first ?? encoder
    if let log {
      // 每次编码一行：新画面、同一份画面重送，或补清晰。
      fputs(refine ? "refine\n" : again ? "again\n" : "new\n", log)
      fflush(log)
    }
    switch mode {
    case "drop-new": return again ? nil : .dropped
    case "broken-encoder": return encoder === first ? .failed : nil
    case "always-failing": return .failed
    case "drop-refine": return refine ? .dropped : nil
    default: return nil
    }
  }
}
