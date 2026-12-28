import Foundation

/// 当前墙上时间（毫秒）。与网关、同机浏览器用的是同一个时钟，延迟可以直接相减。
func wallClock() -> Double { Date().timeIntervalSince1970 * 1000 }

/// 不会倒退的时钟（毫秒），用来量时长和给编码器排时间戳：电脑的时间可能被往回拨，编码器只接受递增的时间戳。
func uptime() -> Double { Double(clock_gettime_nsec_np(CLOCK_UPTIME_RAW)) / 1_000_000 }

/// 往父进程写消息：4 字节小端长度、1 字节类型（0 为 JSON，1 为画面），再加正文。
/// 出错信息不带窗口标题和系统错误正文，父进程也会丢弃错误输出。
final class Output {
  private let queue = DispatchQueue(label: "io.aiao.mica.screen.output", qos: .userInteractive)

  func json(_ value: [String: Any]) {
    guard let body = try? JSONSerialization.data(withJSONObject: value) else { return }
    send(type: 0, body)
  }

  func send(type: UInt8, _ body: Data) {
    var message = Data(capacity: body.count + 5)
    message.append(littleEndian: UInt32(body.count + 1))
    message.append(type)
    message.append(body)
    queue.async {
      message.withUnsafeBytes { bytes in
        var offset = 0
        while offset < bytes.count {
          let written = write(STDOUT_FILENO, bytes.baseAddress! + offset, bytes.count - offset)
          // 父进程已经不在了，没有必要继续采集。
          if written <= 0 { exit(0) }
          offset += written
        }
      }
    }
  }
}

extension Data {
  mutating func append<Value: FixedWidthInteger>(littleEndian value: Value) {
    Swift.withUnsafeBytes(of: value.littleEndian) { append(contentsOf: $0) }
  }
}
