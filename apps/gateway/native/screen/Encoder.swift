import CoreMedia
import VideoToolbox

/// 编好的一帧：Annex B 码流，关键帧自带 SPS 与 PPS，浏览器可以从任何一个关键帧开始解码。
struct EncodedFrame {
  let key: Bool
  let data: Data
}

/// 一帧的结果：编好了；码控为了赶时间丢掉了，之前的帧仍然有效；或编码器出错，要从关键帧重来。
enum Encoded {
  case frame(EncodedFrame)
  case dropped
  case failed
}

/// 一个固定尺寸的 H.264 硬件编码会话；窗口尺寸变化时换一个新的。
final class Encoder {
  let width: Int
  let height: Int
  private let session: VTCompressionSession
  private var refining = false

  init?(width: Int, height: Int) {
    guard let created = Self.open(width, height, lowLatency: true) ?? Self.open(width, height, lowLatency: false)
    else { return nil }
    self.width = width
    self.height = height
    session = created
    let bitRate = min(40_000_000, max(4_000_000, width * height * 6))
    for (key, value) in [
      (kVTCompressionPropertyKey_RealTime, kCFBooleanTrue as CFTypeRef),
      (kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse as CFTypeRef),
      (kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel as CFTypeRef),
      (kVTCompressionPropertyKey_AverageBitRate, bitRate as CFNumber),
      (kVTCompressionPropertyKey_ExpectedFrameRate, 60 as CFNumber),
      (kVTCompressionPropertyKey_MaxKeyFrameInterval, 1_000_000 as CFNumber),
      (kVTCompressionPropertyKey_ColorPrimaries, kCMFormatDescriptionColorPrimaries_ITU_R_709_2 as CFTypeRef),
      (kVTCompressionPropertyKey_TransferFunction, kCMFormatDescriptionTransferFunction_ITU_R_709_2 as CFTypeRef),
      (kVTCompressionPropertyKey_YCbCrMatrix, kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2 as CFTypeRef),
    ] {
      VTSessionSetProperty(session, key: key, value: value)
    }
    prime()
  }

  /// 低延迟码控能用就开：Apple 芯片上不开它，码流不声明「不重排」，Chrome 会攒十几帧才显示（US-220 原型测量）。
  /// Intel Mac 没有这种模式，直接报参数错误；它的硬件编码器本来就声明不重排，退回普通模式即可。
  private static func open(_ width: Int, _ height: Int, lowLatency: Bool) -> VTCompressionSession? {
    var specification = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true]
    if lowLatency { specification[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true }
    var created: VTCompressionSession?
    let status = VTCompressionSessionCreate(
      allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
      encoderSpecification: specification as CFDictionary, imageBufferAttributes: nil, compressedDataAllocator: nil,
      outputCallback: nil, refcon: nil, compressionSessionOut: &created)
    return status == noErr ? created : nil
  }

  /// 每个编码器的第一帧要多花一两百毫秒。先编一帧空画面并丢掉，真正的第一帧就不用等。
  private func prime() {
    var blank: CVPixelBuffer?
    let surface = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
    CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, surface, &blank)
    guard let blank else { return }
    VTCompressionSessionEncodeFrame(
      session, imageBuffer: blank, presentationTimeStamp: .zero, duration: .invalid, frameProperties: nil,
      infoFlagsOut: nil
    ) { _, _, _ in }
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
  }

  /// `refine` 用于画面静止之后：压低量化上限，把刚才为了赶时间而模糊的地方补清楚。
  /// `done` 每帧恰好回调一次，按编码顺序。
  func encode(_ image: CVPixelBuffer, key: Bool, refine: Bool, done: @escaping (Encoded) -> Void) {
    if refine != refining {
      refining = refine
      VTSessionSetProperty(
        session, key: kVTCompressionPropertyKey_MaxAllowedFrameQP, value: (refine ? 12 : 51) as CFNumber)
    }
    let time = CMTime(value: CMTimeValue(uptime() * 1000), timescale: 1_000_000)
    let options = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let status = VTCompressionSessionEncodeFrame(
      session, imageBuffer: image, presentationTimeStamp: time, duration: .invalid,
      frameProperties: options, infoFlagsOut: nil
    ) { status, flags, sample in
      if status == noErr, flags.contains(.frameDropped) { return done(.dropped) }
      guard status == noErr, let sample, let frame = Self.annexB(sample) else { return done(.failed) }
      done(.frame(frame))
    }
    if status != noErr { done(.failed) }
  }

  /// 等在途的帧全部回调完再作废，新会话的帧不会排到旧帧前面。
  func finish() {
    VTCompressionSessionCompleteFrames(session, untilPresentationTimeStamp: .invalid)
    VTCompressionSessionInvalidate(session)
  }

  private static func annexB(_ sample: CMSampleBuffer) -> EncodedFrame? {
    guard let format = CMSampleBufferGetFormatDescription(sample), let block = CMSampleBufferGetDataBuffer(sample)
    else { return nil }
    let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[CFString: Any]]
    let key = !((attachments?.first?[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false)
    let start: [UInt8] = [0, 0, 0, 1]
    var data = Data()
    if key {
      for index in 0..<2 {
        var pointer: UnsafePointer<UInt8>?
        var size = 0
        CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
          format, parameterSetIndex: index, parameterSetPointerOut: &pointer, parameterSetSizeOut: &size,
          parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil)
        guard let pointer else { return nil }
        data.append(contentsOf: start)
        data.append(pointer, count: size)
      }
    }
    let length = CMBlockBufferGetDataLength(block)
    var raw = [UInt8](repeating: 0, count: length)
    guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &raw) == noErr
    else { return nil }
    var offset = 0
    while offset + 4 <= length {
      let size = raw[offset..<offset + 4].reduce(0) { $0 << 8 | Int($1) }
      guard offset + 4 + size <= length else { return nil }
      data.append(contentsOf: start)
      data.append(contentsOf: raw[(offset + 4)..<(offset + 4 + size)])
      offset += 4 + size
    }
    return EncodedFrame(key: key, data: data)
  }
}
