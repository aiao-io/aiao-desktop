/** 画面的状态：等第一帧、实时、窗口不在屏幕上、被控端锁屏、已结束。 */
export type ScreenPhase = 'opening' | 'live' | 'offscreen' | 'locked' | 'ended';

export interface ScreenViewerEvents {
  /** 画一帧；`width`、`height` 是窗口的实际像素，编码补齐的偶数边不画。 */
  draw(frame: VideoFrame, width: number, height: number): void;
  phase(phase: ScreenPhase, reason?: string): void;
}

interface Picture {
  readonly sequence: number;
  readonly key: boolean;
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array<ArrayBuffer>;
}

const HEADER_BYTES = 20;
/** 连续这么多次建不起解码器或解不出画面，就说明原因并结束。 */
const DECODE_ATTEMPTS = 3;

/** 画面帧的格式见网关的 `screen-socket.mjs`；不符合时返回 null。 */
function readPicture(buffer: ArrayBuffer): Picture | null {
  if (buffer.byteLength <= HEADER_BYTES) return null;
  const view = new DataView(buffer);
  if (view.getUint8(0) !== 1) return null;
  return {
    key: view.getUint8(1) === 1,
    sequence: view.getUint32(4, true),
    width: view.getUint16(16, true),
    height: view.getUint16(18, true),
    data: new Uint8Array(buffer, HEADER_BYTES)
  };
}

/** 关键帧以 SPS 开头，起始码与 NAL 头之后的三个字节就是编码档次。 */
function codecOf(data: Uint8Array): string {
  return `avc1.${[...data.subarray(5, 8)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

/** 640×480 的全黑关键帧（H.264 Annex B），只用来预热解码器。 */
const WARM_UP_FRAME =
  'AAAAAWdCwB6MaAoD2moCGgIPCIRqAAAAAWjOPIAAAAABZbgABF///4eigACBH5MVk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OsVrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrrwAAAAAFlAEsuAAEX///h6KAAIEfkxWTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk5OTk6xWuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuvA=';

/**
 * 页面第一次解码要多花约 0.15 秒，画面正在变化时这段时间会积压。连上目标后先解一帧，打开窗口时就不用等。
 * 解不了也不在这里报告：真正打开窗口时会说明原因。
 */
export function warmUpDecoder(): void {
  const data = Uint8Array.from(atob(WARM_UP_FRAME), char => char.charCodeAt(0));
  const decoder: VideoDecoder = new VideoDecoder({
    output: frame => {
      frame.close();
      decoder.close();
    },
    error: () => undefined
  });
  decoder.configure({ codec: codecOf(data), optimizeForLatency: true });
  decoder.decode(new EncodedVideoChunk({ type: 'key', timestamp: 0, data }));
}

/**
 * 一个远程窗口的画面连接（ADESK-US-220）：用一次性票据接入，低延迟解码，画完一帧才确认一帧。
 * 被控端按确认数控制发送，浏览器变慢时在编码之前跳过旧画面，这里不积压。
 */
export class ScreenViewer {
  private readonly lifetime = new AbortController();
  private readonly socket: WebSocket;
  private readonly sizes = new Map<number, Picture>();
  private decoder?: VideoDecoder;
  private format = '';
  private failures = 0;
  private phase: ScreenPhase = 'opening';

  constructor(
    address: string,
    token: string,
    private readonly events: ScreenViewerEvents
  ) {
    const url = new URL('/screen', address);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const { signal } = this.lifetime;
    this.socket = new WebSocket(url.href);
    this.socket.binaryType = 'arraybuffer';
    this.socket.addEventListener('open', () => this.send({ kind: 'auth_screen', token }), { once: true, signal });
    this.socket.addEventListener('message', event => this.receive(event.data), { signal });
    this.socket.addEventListener('close', () => this.finish('disconnected'), { once: true, signal });
  }

  /** 由控制端停止：不再回报任何状态。 */
  close(): void {
    this.lifetime.abort();
    this.dropDecoder();
    this.socket.close();
  }

  private send(frame: object): void {
    if (this.socket.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  private finish(reason: string): void {
    this.close();
    this.enter('ended', reason);
  }

  private enter(phase: ScreenPhase, reason?: string): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.events.phase(phase, reason);
  }

  private receive(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const picture = readPicture(data);
      return picture ? this.decode(picture) : this.finish('failed');
    }
    try {
      this.control(JSON.parse(String(data)));
    } catch {
      this.finish('failed');
    }
  }

  private control(frame: { kind?: unknown; state?: unknown; reason?: unknown }): void {
    if (frame.kind === 'screen_started') return;
    if (frame.kind === 'screen_ended' && typeof frame.reason === 'string') return this.finish(frame.reason);
    if (frame.kind !== 'screen_status') throw new Error('protocol');
    if (frame.state === 'offscreen' || frame.state === 'locked') return this.enter(frame.state);
    if (frame.state !== 'live') throw new Error('protocol');
    // 恢复后仍要等新画面画出来，才算实时。
    if (this.phase !== 'live') this.enter('opening');
  }

  private decode(picture: Picture): void {
    // 解码器刚重建时只能从关键帧开始，之前的增量帧丢掉。
    if (!this.decoder && !picture.key) return;
    try {
      if (picture.key) this.configure(picture);
      this.sizes.set(picture.sequence, picture);
      this.decoder?.decode(
        new EncodedVideoChunk({
          type: picture.key ? 'key' : 'delta',
          timestamp: picture.sequence,
          data: picture.data
        })
      );
    } catch {
      this.recover();
    }
  }

  private configure({ data, width, height }: Picture): void {
    const codec = codecOf(data);
    const format = `${codec} ${width}x${height}`;
    if (this.decoder && this.format === format) return;
    this.decoder ??= this.createDecoder();
    this.format = format;
    // 不指定硬件解码：没有硬件解码的浏览器会把它当成不支持，而软件解码同样能低延迟出画面。
    this.decoder.configure({ codec, optimizeForLatency: true });
  }

  private createDecoder(): VideoDecoder {
    const decoder: VideoDecoder = new VideoDecoder({
      output: frame => this.draw(frame),
      error: () => {
        if (this.decoder === decoder) this.recover();
      }
    });
    return decoder;
  }

  private draw(frame: VideoFrame): void {
    const sequence = frame.timestamp;
    const picture = this.sizes.get(sequence);
    for (const key of this.sizes.keys()) if (key <= sequence) this.sizes.delete(key);
    // 锁屏或离开屏幕之后才解出来的旧画面不再画。
    const shown = !!picture && (this.phase === 'opening' || this.phase === 'live');
    if (shown) this.events.draw(frame, picture.width, picture.height);
    frame.close();
    this.failures = 0;
    this.send({ kind: 'screen_ack', sequence });
    if (shown) this.enter('live');
  }

  private dropDecoder(): void {
    const decoder = this.decoder;
    this.decoder = undefined;
    this.format = '';
    this.sizes.clear();
    if (decoder && decoder.state !== 'closed') decoder.close();
  }

  private recover(): void {
    this.dropDecoder();
    if (++this.failures >= DECODE_ATTEMPTS) return this.finish('decode');
    this.send({ kind: 'screen_refresh' });
  }
}
