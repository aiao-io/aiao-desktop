import ScreenCaptureKit

/// 一次「只看」：采集单个窗口、按浏览器的确认限流编码，并跟踪窗口的尺寸和状态。
/// 所有状态只在 `queue` 上读写。
final class Capture: NSObject, SCStreamOutput, SCStreamDelegate {
  /// 已送出、浏览器还没画完的帧数上限。到上限就不再编码，只留最新一份画面，所以旧画面不会积压。
  private static let window = 6
  /// H.264 硬件编码器的尺寸上限；更大的窗口按比例缩小。
  private static let limit = CGSize(width: 4096, height: 2304)
  private static let tick = DispatchTimeInterval.milliseconds(100)
  /// 画面停下多少毫秒后补清晰。先补两次；都被码控丢掉时才有后两次，那时额度已经缓过来。总数固定，不会一直重编。
  private static let refineAfter = [120.0, 120.0, 600.0, 1800.0]
  /// 一直编不出画面时，先换一个编码器，还是不行就结束并说明，不让对方对着旧画面当成实时。
  private static let rebuildAfter = 500.0
  private static let giveUpAfter = 3000.0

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
  /// 系统确认采集已经开始；在这之前改配置会被悄悄忽略。
  private var running = false
  private var size = CGSize.zero
  private var encoder: Encoder?
  private var sequence: UInt32 = 0
  private var inFlight = 0
  /// 最近一份画面；`at` 是取得它的墙上时间，`since` 用来量它停了多久。
  private var latest: (image: CVPixelBuffer, at: Double, since: Double)?
  private var dirty = false
  private var wantKey = true
  private var refinements = 0
  /// 最近一份画面已经有一帧补清晰的送出。
  private var sharp = false
  /// 从什么时候起一直没有编出画面；`rebuilt` 表示这期间已经换过一次编码器。
  private var failing: Double?
  private var rebuilt = false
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
  /// 丢掉的一帧也在这里补：窗口静止时不会再来新画面，不补的话对方会一直停在旧画面上。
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
      pump()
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

  /// 编码尺寸必须是偶数。补出来的一行或一列不缩放内容，由浏览器裁掉。
  private static func even(_ size: CGSize) -> CGSize {
    CGSize(width: (Int(size.width) + 1) & ~1, height: (Int(size.height) + 1) & ~1)
  }

  private func configuration(_ frame: CGRect) -> SCStreamConfiguration {
    size = pixels(frame)
    let padded = Self.even(size)
    let configuration = SCStreamConfiguration()
    configuration.width = Int(padded.width)
    configuration.height = Int(padded.height)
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
    running = false
    inFlight = 0
    failing = nil
    prepare(configuration.width, configuration.height)
    _ = report("live")
    stream.startCapture { [weak self, weak stream] error in
      guard let self, let stream else { return }
      self.queue.async {
        guard self.stream === stream else { return }
        if error != nil { self.finish("unavailable") } else { self.running = true }
      }
    }
  }

  private func follow(_ frame: CGRect) {
    guard running, let stream, pixels(frame) != size else { return }
    let before = size
    stream.updateConfiguration(configuration(frame)) { [weak self] error in
      guard let self, error != nil else { return }
      // 没有更新成：退回原来的尺寸，下一次核对再试，不然会一直停在旧尺寸上。
      self.queue.async { if self.stream === stream { self.size = before } }
    }
    // 只差一个像素时补齐后的尺寸没变，系统不一定再给画面：用新的宽高把最后一份重送一次。
    if Self.even(size) == Self.even(before) { dirty = latest != nil }
  }

  /// 画面停下后重编最后一份，补到清晰；连续变化时不会触发。
  private func settleDown() {
    guard let latest, !dirty, inFlight == 0, refinements < (sharp ? 2 : Self.refineAfter.count),
      uptime() - latest.since > Self.refineAfter[refinements]
    else { return }
    refinements += 1
    encode(latest.image, at: latest.at, refine: true)
  }

  private func pump() {
    guard dirty, inFlight < Self.window, state == "live", let latest else { return }
    dirty = false
    refinements = 0
    sharp = false
    encode(latest.image, at: latest.at, refine: false)
  }

  private func encode(_ image: CVPixelBuffer, at: Double, refine: Bool) {
    let width = CVPixelBufferGetWidth(image), height = CVPixelBufferGetHeight(image)
    if encoder?.width != width || encoder?.height != height { prepare(width, height) }
    guard let encoder else { return finish("unavailable") }
    let key = wantKey
    wantKey = false
    inFlight += 1
    // 窗口刚变尺寸时，手里可能还是旧尺寸的画面，这时按画面自己的宽高显示。
    let coded = CGSize(width: width, height: height)
    let shown = Self.even(size) == coded ? size : coded
    encoder.encode(image, key: key, refine: refine) { [weak self] result in
      guard case .frame(let frame) = result else {
        self?.queue.async { self?.skipped(key: key, refine: refine, result) }
        return
      }
      self?.deliver(frame, at, shown)
      if refine { self?.queue.async { self?.sharpened(at) } }
    }
  }

  /// 建编码器要一两百毫秒。启动采集前先建好，否则最初几帧都要排队等它。
  private func prepare(_ width: Int, _ height: Int) {
    encoder?.finish()
    encoder = Encoder(width: width, height: height)
    wantKey = true
  }

  /// 编码器回调：直接送出，不再排队；序号只在这里递增，回调本身是顺序的。
  private func deliver(_ frame: EncodedFrame, _ at: Double, _ shown: CGSize) {
    queue.async { self.failing = nil }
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

  private func sharpened(_ at: Double) {
    if latest?.at == at { sharp = true }
  }

  /// 编码器没有产出：归还额度，由下一份画面或定时核对重试。
  /// 补清晰的那一帧丢了不重送，画面内容已经送到；但码控丢过它之后会接着丢掉约一半的画面，所以下一帧要从关键帧开始。
  private func skipped(key: Bool, refine: Bool, _ result: Encoded) {
    guard !ended else { return }
    inFlight = max(0, inFlight - 1)
    var broken = false
    if case .failed = result { broken = true }
    if key || refine || broken { wantKey = true }
    guard !refine || broken else { return }
    dirty = latest != nil
    let since = failing ?? uptime()
    if failing == nil { rebuilt = false }
    failing = since
    if uptime() - since > Self.giveUpAfter { return finish("unavailable") }
    guard !rebuilt, uptime() - since > Self.rebuildAfter else { return }
    rebuilt = true
    encoder?.finish()
    encoder = nil
  }

  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    let at = wallClock()
    guard type == .screen, stream === self.stream, !ended,
      let info = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]])?.first,
      info[.status] as? Int == SCFrameStatus.complete.rawValue, let image = sample.imageBuffer
    else { return }
    latest = (image, at, uptime())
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
