import ScreenCaptureKit

/// 一次「只看」：采集单个窗口、按浏览器的确认限流编码，并跟踪窗口的尺寸和状态。
/// 所有状态只在 `queue` 上读写。
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
  /// 已送出、浏览器还没画完的帧数上限。到上限就不再编码，只留最新一份画面，所以旧画面不会积压。
  private static let window = 6
  /// H.264 硬件编码器的尺寸上限；更大的窗口按比例缩小。
  private static let limit = CGSize(width: 4096, height: 2304)
  private static let tick = DispatchTimeInterval.milliseconds(100)
  private static let settle = 120.0

  private let session: UInt32
  private let id: CGWindowID
  private let app: String
  private let output: Output
  private let queue = DispatchQueue(label: "io.aiao.mica.screen.capture", qos: .userInteractive)
  private var timer: DispatchSourceTimer?
  private var activity: NSObjectProtocol?
  private var process: pid_t = 0
  private var stream: SCStream?
  private var starting = false
  private var size = CGSize.zero
  private var encoder: Encoder?
  private var sequence: UInt32 = 0
  private var inFlight = 0
  private var latest: (image: CVPixelBuffer, at: Double)?
  private var dirty = false
  private var wantKey = true
  private var refinements = 0
  private var state = ""
  private var missing = 0
  private var ended = false

  init(session: UInt32, window: CGWindowID, app: String, output: Output) {
    self.session = session
    self.id = window
    self.app = app
    self.output = output
  }

  func start() {
    queue.async { [self] in
      activity = ProcessInfo.processInfo.beginActivity(
        options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical], reason: "Remote window")
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now(), repeating: Self.tick)
      timer.setEventHandler { [weak self] in self?.check() }
      timer.resume()
      self.timer = timer
    }
  }

  func acknowledge(_ count: Int) {
    queue.async { [self] in
      inFlight = max(0, inFlight - count)
      pump()
    }
  }

  /// 浏览器的解码器重建了：之前的帧都不算数，从最新画面重新给一个关键帧。
  func refresh() {
    queue.async { [self] in
      inFlight = 0
      wantKey = true
      dirty = latest != nil
      pump()
    }
  }

  func stop() { queue.async { [self] in finish(nil) } }

  private func finish(_ reason: String?) {
    guard !ended else { return }
    ended = true
    timer?.cancel()
    if let activity { ProcessInfo.processInfo.endActivity(activity) }
    stream?.stopCapture { _ in }
    stream = nil
    latest = nil
    encoder?.finish()
    encoder = nil
    if let reason { output.json(["event": "ended", "session": session, "reason": reason]) }
  }

  private func report(_ next: String) -> Bool {
    guard state != next else { return false }
    state = next
    output.json(["event": "status", "session": session, "state": next])
    return true
  }

  /// 定时核对窗口：不在了就结束，锁屏或不在屏幕上就停发并说明，尺寸变了就跟上，静止了就补清晰。
  private func check() {
    guard !ended else { return }
    if Windows.locked { return withhold("locked") }
    switch Windows.state(id) {
    case .gone:
      // 退出应用时窗口先消失、进程后结束，多等几次再判断是关了窗口还是退出了应用。
      missing += 1
      let exited = process != 0 && kill(process, 0) != 0
      if exited { finish("quit") } else if missing >= 6 { finish("closed") }
    case .hidden:
      missing = 0
      withhold("offscreen")
    case .visible(let frame):
      missing = 0
      if state != "live" { begin(frame) } else { follow(frame) }
      settleDown()
    }
  }

  private func withhold(_ next: String) {
    guard report(next) else { return }
    dirty = false
    latest = nil
    stream?.stopCapture { _ in }
    stream = nil
  }

  private func pixels(_ frame: CGRect) -> CGSize {
    let scale = Windows.scale(frame)
    let full = CGSize(width: (frame.width * scale).rounded(), height: (frame.height * scale).rounded())
    let fit = min(1, Self.limit.width / full.width, Self.limit.height / full.height)
    return CGSize(width: max(2, (full.width * fit).rounded(.down)), height: max(2, (full.height * fit).rounded(.down)))
  }

  private func configuration(_ frame: CGRect) -> SCStreamConfiguration {
    size = pixels(frame)
    let configuration = SCStreamConfiguration()
    // 编码尺寸必须是偶数。补出来的一行或一列不缩放内容，由浏览器裁掉。
    configuration.width = (Int(size.width) + 1) & ~1
    configuration.height = (Int(size.height) + 1) & ~1
    configuration.scalesToFit = size.width < (frame.width * Windows.scale(frame)).rounded()
    configuration.minimumFrameInterval = CMTime(value: 1, timescale: 120)
    configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    configuration.colorSpaceName = CGColorSpace.sRGB
    configuration.colorMatrix = CGDisplayStream.yCbCrMatrix_ITU_R_709_2
    configuration.showsCursor = false
    configuration.queueDepth = 5
    if #available(macOS 14.0, *) {
      configuration.captureResolution = .best
      configuration.ignoreShadowsSingleWindow = true
    }
    return configuration
  }

  private func begin(_ frame: CGRect) {
    guard !starting else { return }
    starting = true
    Windows.content { [weak self] content in
      guard let self else { return }
      let target = content?.windows.first { $0.windowID == self.id && $0.owningApplication?.bundleIdentifier == self.app }
      self.queue.async { self.launch(target, available: content != nil, frame) }
    }
  }

  private func launch(_ target: SCWindow?, available: Bool, _ frame: CGRect) {
    starting = false
    guard !ended else { return }
    guard let target else { return finish(available ? "closed" : "unavailable") }
    // 查窗口期间可能已锁屏或离开屏幕：这时不启动采集，等下一次检查再决定。
    guard !Windows.locked, case .visible = Windows.state(id) else { return }
    process = target.owningApplication?.processID ?? 0
    let configuration = configuration(frame)
    let stream = SCStream(
      filter: SCContentFilter(desktopIndependentWindow: target), configuration: configuration, delegate: self)
    do {
      try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    } catch { return finish("unavailable") }
    self.stream = stream
    inFlight = 0
    prepare(configuration.width, configuration.height)
    _ = report("live")
    stream.startCapture { [weak self, weak stream] error in
      guard let self, let stream, error != nil else { return }
      self.queue.async { if self.stream === stream { self.finish("unavailable") } }
    }
  }

  private func follow(_ frame: CGRect) {
    guard let stream, pixels(frame) != size else { return }
    stream.updateConfiguration(configuration(frame)) { _ in }
  }

  /// 画面停下 0.12 秒后重编最后一份画面，补两次到清晰；连续变化时不会触发。
  private func settleDown() {
    guard let latest, !dirty, refinements < 2, inFlight == 0, wallClock() - latest.at > Self.settle else { return }
    refinements += 1
    encode(latest.image, at: latest.at, refine: true)
  }

  private func pump() {
    guard dirty, inFlight < Self.window, state == "live", let latest else { return }
    dirty = false
    refinements = 0
    encode(latest.image, at: latest.at, refine: false)
  }

  private func encode(_ image: CVPixelBuffer, at: Double, refine: Bool) {
    let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
    if encoder?.width != width || encoder?.height != height { prepare(width, height) }
    guard let encoder else { return finish("unavailable") }
    let key = wantKey
    wantKey = false
    inFlight += 1
    if !encoder.encode(image, capturedAt: at, key: key, refine: refine) { skipped(key) }
  }

  /// 建编码器要一两百毫秒。启动采集前先建好，否则最初几帧都要排队等它。
  private func prepare(_ width: Int, _ height: Int) {
    encoder?.finish()
    let shown = size
    encoder = Encoder(width: width, height: height) { [weak self] frame, at in self?.deliver(frame, at, shown) }
    wantKey = true
  }

  /// 编码器回调：直接送出，不再排队；序号只在这里递增，回调本身是顺序的。
  private func deliver(_ frame: EncodedFrame?, _ at: Double, _ shown: CGSize) {
    guard let frame else { return queue.async { self.skipped(true) } }
    sequence += 1
    var body = Data(capacity: frame.data.count + 21)
    body.append(littleEndian: session)
    body.append(littleEndian: sequence)
    body.append(frame.key ? 1 : 0)
    body.append(littleEndian: at.bitPattern)
    body.append(littleEndian: UInt16(shown.width))
    body.append(littleEndian: UInt16(shown.height))
    body.append(frame.data)
    output.send(type: 1, body)
  }

  /// 编码器没有产出：归还额度，并从最新画面重新给关键帧。
  private func skipped(_ key: Bool) {
    guard !ended else { return }
    inFlight = max(0, inFlight - 1)
    if key { wantKey = true }
    dirty = latest != nil
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    let at = wallClock()
    guard type == .screen, stream === self.stream, !ended,
      let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      info[.status] as? Int == SCFrameStatus.complete.rawValue, let image = sample.imageBuffer
    else { return }
    latest = (image, at)
    dirty = true
    pump()
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    let code = (error as NSError).code
    queue.async { [self] in
      guard stream === self.stream else { return }
      self.stream = nil
      // 本人在 macOS 菜单栏里点了停止共享。
      if code == SCStreamError.Code.userStopped.rawValue { return finish("stopped") }
      // 窗口关闭或最小化也会让系统结束采集；交给定时核对判断，窗口还在就重新开始。
      if case .visible = Windows.state(id), state == "live", !Windows.locked { return finish("unavailable") }
      state = ""
    }
  }
}
