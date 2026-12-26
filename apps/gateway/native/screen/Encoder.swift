import CoreMedia
import VideoToolbox

/// 编好的一帧：Annex B 码流，关键帧自带 SPS 与 PPS，浏览器可以从任何一个关键帧开始解码。
struct EncodedFrame {
  let key: Bool
  let data: Data
}

/// 一个固定尺寸的 H.264 硬件编码会话；窗口尺寸变化时换一个新的。
final class Encoder {
  let width: Int
  let height: Int
  private let session: VTCompressionSession
  private let done: (EncodedFrame?, _ capturedAt: Double) -> Void
  private var refining = false

  /// `done` 按编码顺序回调；编码器丢掉的帧以 nil 回报。
  init?(width: Int, height: Int, done: @escaping (EncodedFrame?, Double) -> Void) {
    // 低延迟码控必须开：否则码流不声明「不重排」，Chrome 会攒十几帧才显示（US-220 原型测量）。
    let specification = [
      kVTVideoEncoderSpecification_EnableLowLatencyRateControl: true,
      kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder: true,
    ] as CFDictionary
    var created: VTCompressionSession?
    let status = VTCompressionSessionCreate(
      allocator: nil, width: Int32(width), height: Int32(height), codecType: kCMVideoCodecType_H264,
      encoderSpecification: specification, imageBufferAttributes: nil, compressedDataAllocator: nil,
      outputCallback: nil, refcon: nil, compressionSessionOut: &created)
    guard status == noErr, let created else { return nil }
    self.width = width
    self.height = height
    self.done = done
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
  func encode(_ image: CVPixelBuffer, capturedAt: Double, key: Bool, refine: Bool) -> Bool {
    if refine != refining {
      refining = refine
      VTSessionSetProperty(
        session, key: kVTCompressionPropertyKey_MaxAllowedFrameQP, value: (refine ? 12 : 51) as CFNumber)
    }
    let time = CMTime(value: CMTimeValue(wallClock() * 1000), timescale: 1_000_000)
    let options = key ? [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary : nil
    let status = VTCompressionSessionEncodeFrame(
      session, imageBuffer: image, presentationTimeStamp: time, duration: .invalid,
      frameProperties: options, infoFlagsOut: nil
    ) { [done] status, flags, sample in
      guard status == noErr, !flags.contains(.frameDropped), let sample else { return done(nil, capturedAt) }
      done(Self.annexB(sample), capturedAt)
    }
    return status == noErr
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
