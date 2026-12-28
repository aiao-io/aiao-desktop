import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type ScreenPhase, ScreenViewer, warmUpDecoder } from './remote-window-viewer';

/** 替身连接与解码器：测试直接推消息，解码结果由测试决定何时吐出。 */
class FakeSocket extends EventTarget {
  static last: FakeSocket;
  readonly sent: Record<string, unknown>[] = [];
  readyState = 1;
  binaryType = 'blob';
  closed = false;
  constructor(readonly url: string) {
    super();
    FakeSocket.last = this;
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
  }
  receive(data: unknown): void {
    const payload = data instanceof ArrayBuffer ? data : JSON.stringify(data);
    this.dispatchEvent(new MessageEvent('message', { data: payload }));
  }
  drop(): void {
    this.dispatchEvent(new CloseEvent('close', { code: 1006 }));
  }
}

class FakeDecoder {
  static all: FakeDecoder[] = [];
  static broken = false;
  readonly configured: VideoDecoderConfig[] = [];
  readonly chunks: { type: string; timestamp: number }[] = [];
  state = 'unconfigured';
  constructor(readonly init: VideoDecoderInit) {
    FakeDecoder.all.push(this);
  }
  configure(config: VideoDecoderConfig): void {
    if (FakeDecoder.broken) throw new DOMException('unsupported', 'NotSupportedError');
    this.configured.push(config);
    this.state = 'configured';
  }
  decode(chunk: { type: string; timestamp: number }): void {
    this.chunks.push(chunk);
  }
  close(): void {
    this.state = 'closed';
  }
  output(timestamp: number): { closed: boolean } {
    const frame = { timestamp, closed: false, close: () => (frame.closed = true) };
    this.init.output(frame as unknown as VideoFrame);
    return frame;
  }
}

const SPS = [0, 0, 0, 1, 0x67, 0x64, 0x00, 0x20, 0xaa];
function picture(sequence: number, key: boolean, width = 601, height = 401, body = SPS): ArrayBuffer {
  const bytes = new Uint8Array(20 + body.length);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 1);
  view.setUint8(1, key ? 1 : 0);
  view.setUint32(4, sequence, true);
  view.setFloat64(8, 1234.5, true);
  view.setUint16(16, width, true);
  view.setUint16(18, height, true);
  bytes.set(body, 20);
  return bytes.buffer;
}

describe('ScreenViewer', () => {
  const phases: [ScreenPhase, string | undefined][] = [];
  const drawn: [number, number][] = [];
  let viewer: ScreenViewer;
  const decoder = () => FakeDecoder.all.at(-1)!;

  beforeEach(() => {
    vi.stubGlobal('WebSocket', Object.assign(FakeSocket, { OPEN: 1 }));
    vi.stubGlobal('VideoDecoder', FakeDecoder);
    vi.stubGlobal(
      'EncodedVideoChunk',
      class {
        constructor(init: object) {
          Object.assign(this, init);
        }
      }
    );
    FakeDecoder.all = [];
    FakeDecoder.broken = false;
    phases.length = drawn.length = 0;
    viewer = new ScreenViewer('http://127.0.0.1:4414', 'ticket', {
      draw: (_frame, width, height) => drawn.push([width, height]),
      phase: (phase, reason) => phases.push([phase, reason])
    });
    FakeSocket.last.dispatchEvent(new Event('open'));
  });
  afterEach(() => {
    viewer.close();
    vi.unstubAllGlobals();
  });

  const live = () => {
    FakeSocket.last.receive({ kind: 'screen_started', mode: 'view' });
    FakeSocket.last.receive({ kind: 'screen_status', state: 'live' });
  };

  it('用一次性票据接入独立的画面地址，票据不进地址栏', () => {
    expect(FakeSocket.last.url).toBe('ws://127.0.0.1:4414/screen');
    expect(FakeSocket.last.sent).toEqual([{ kind: 'auth_screen', token: 'ticket' }]);
    expect(FakeSocket.last.binaryType).toBe('arraybuffer');
  });

  it('按关键帧里的参数配置低延迟解码；画完才确认，第一帧画出后才算实时', () => {
    live();
    FakeSocket.last.receive(picture(1, true));
    expect(decoder().configured).toEqual([{ codec: 'avc1.640020', optimizeForLatency: true }]);
    expect(phases).toEqual([]);
    const frame = decoder().output(1);
    expect(drawn).toEqual([[601, 401]]);
    expect(frame.closed).toBe(true);
    expect(FakeSocket.last.sent.at(-1)).toEqual({ kind: 'screen_ack', sequence: 1 });
    expect(phases).toEqual([['live', undefined]]);
    FakeSocket.last.receive(picture(2, false));
    decoder().output(2);
    expect(decoder().chunks.map(chunk => chunk.type)).toEqual(['key', 'delta']);
    expect(phases).toHaveLength(1);
  });

  it('窗口尺寸变化时按新的关键帧重新配置，并用新尺寸裁切', () => {
    live();
    FakeSocket.last.receive(picture(1, true));
    decoder().output(1);
    FakeSocket.last.receive(picture(2, true, 901, 640, [0, 0, 0, 1, 0x67, 0x64, 0x00, 0x28, 0xbb]));
    decoder().output(2);
    expect(decoder().configured.map(config => config.codec)).toEqual(['avc1.640020', 'avc1.640028']);
    expect(drawn).toEqual([
      [601, 401],
      [901, 640]
    ]);
  });

  it('不在屏幕上或锁屏时立即改状态，恢复后要等新画面才回到实时', () => {
    live();
    FakeSocket.last.receive(picture(1, true));
    decoder().output(1);
    FakeSocket.last.receive({ kind: 'screen_status', state: 'offscreen' });
    FakeSocket.last.receive({ kind: 'screen_status', state: 'locked' });
    FakeSocket.last.receive({ kind: 'screen_status', state: 'live' });
    expect(phases.map(([phase]) => phase)).toEqual(['live', 'offscreen', 'locked', 'opening']);
    FakeSocket.last.receive(picture(2, true));
    decoder().output(2);
    expect(phases.at(-1)).toEqual(['live', undefined]);
  });

  it('解码出错时重建解码器并请求关键帧，之前的增量帧不再送进去', () => {
    live();
    FakeSocket.last.receive(picture(1, true));
    decoder().output(1);
    decoder().init.error(new DOMException('decode'));
    expect(FakeSocket.last.sent.at(-1)).toEqual({ kind: 'screen_refresh' });
    FakeSocket.last.receive(picture(2, false));
    expect(FakeDecoder.all).toHaveLength(1);
    FakeSocket.last.receive(picture(3, true));
    expect(FakeDecoder.all).toHaveLength(2);
    decoder().output(3);
    expect(FakeSocket.last.sent.at(-1)).toEqual({ kind: 'screen_ack', sequence: 3 });
  });

  it('浏览器一直解不了时说明原因并断开，不无限重试', () => {
    live();
    FakeDecoder.broken = true;
    for (let sequence = 1; sequence <= 3; sequence++) FakeSocket.last.receive(picture(sequence, true));
    expect(phases).toEqual([['ended', 'decode']]);
    expect(FakeSocket.last.closed).toBe(true);
  });

  it('被控端给出的结束原因原样上报一次；没有原因的断开算连接中断', () => {
    live();
    FakeSocket.last.receive({ kind: 'screen_ended', reason: 'expired' });
    FakeSocket.last.drop();
    expect(phases).toEqual([['ended', 'expired']]);
    FakeSocket.last.receive(picture(1, true));
    expect(FakeDecoder.all).toHaveLength(0);

    phases.length = 0;
    const second = new ScreenViewer('https://10.0.0.8:4500', 'b', {
      draw: () => undefined,
      phase: (phase, reason) => phases.push([phase, reason])
    });
    expect(FakeSocket.last.url).toBe('wss://10.0.0.8:4500/screen');
    FakeSocket.last.drop();
    expect(phases).toEqual([['ended', 'disconnected']]);
    second.close();
  });

  it('预热只解一帧内置画面，出帧后立即关掉解码器', () => {
    warmUpDecoder();
    expect(FakeDecoder.all).toHaveLength(1);
    expect(decoder().configured).toEqual([{ codec: 'avc1.42c01e', optimizeForLatency: true }]);
    expect(decoder().chunks).toHaveLength(1);
    expect(decoder().output(0).closed).toBe(true);
    expect(decoder().state).toBe('closed');
  });

  it('不认识的消息或过短的画面当作协议错误；自己关闭时不再回报', () => {
    FakeSocket.last.receive(new ArrayBuffer(8));
    expect(phases).toEqual([['ended', 'failed']]);
    phases.length = 0;
    const quiet = new ScreenViewer('http://127.0.0.1:4414', 'c', {
      draw: () => undefined,
      phase: (phase, reason) => phases.push([phase, reason])
    });
    quiet.close();
    FakeSocket.last.drop();
    expect(phases).toEqual([]);
  });
});
