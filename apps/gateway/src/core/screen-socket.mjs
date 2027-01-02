import { addAbortListener } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { connectionSlots } from './external-access.mjs';
import { heartbeat } from './heartbeat.mjs';
import { createHostTickets } from './host-tickets.mjs';
import { leaseLoss } from './pairing.mjs';
import { readArrangement, readInput } from './screen-input.mjs';
import { MAX_VIEWS, ScreenError } from './screen-share.mjs';

/** 画面通道的地址；`/chat` 只收 JSON 且积压即断，不能共用。 */
export const SCREEN_PATH = '/screen';
const AUTH_TIMEOUT_MS = 5000;
const HEADER_BYTES = 20;

function decode(bytes, binary) {
  if (binary) return null;
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    return typeof value?.kind === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * 画面帧：类型 1、是否关键帧、两字节保留、序号、取得画面的时刻（毫秒）、窗口的实际像素宽高，之后是 Annex B 码流。
 * 编码尺寸必须是偶数，窗口是奇数时多出的一行或一列由浏览器按这里的宽高裁掉。
 */
function encode({ sequence, key, capturedAt, width, height, data }) {
  const header = Buffer.alloc(HEADER_BYTES);
  header.writeUInt8(1, 0);
  header.writeUInt8(key ? 1 : 0, 1);
  header.writeUInt32LE(sequence, 4);
  header.writeDoubleLE(capturedAt, 8);
  header.writeUInt16LE(width, 16);
  header.writeUInt16LE(height, 18);
  return Buffer.concat([header, data]);
}

/** 顶替的和撤销的对正在看的桌面是一回事：配对没了。 */
function lossOf(grant, lease) {
  if (grant.aborted) return grant.reason;
  return leaseLoss(lease) === 'expired' ? 'pairing_expired' : 'revoked';
}

/**
 * 画面连接：先交一次性票据，之后接受「已画完」「需要关键帧」，以及开启为「可操作」时的鼠标键盘输入和改窗口大小、最小化、关闭。
 * 只看时收到任何操作，或者收到其他帧、不合规的操作，都断开。窗口的样子、取景和输入光标只发给接入时说认识它们的桌面，
 * 旧版桌面收到不认识的消息会断开。
 * 已送出未画完的帧数由采集端按确认限制，浏览器或网络变慢时在编码之前跳过旧画面，这里不积压。
 * 「需要关键帧」会让采集端重新计数，所以要等已送出的画面全部离开本机才执行，期间再要多少次都只算一次。
 */
function connect(socket, tickets, share) {
  let session;
  let listener;
  let sent = 0;
  let acked = 0;
  let renewing = false;
  const close = () => socket.close(1008);
  const timeout = setTimeout(close, AUTH_TIMEOUT_MS).unref();
  const send = event => socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify(event));

  function accept({ token, shapes }) {
    const ticket = tickets.consume(token);
    if (!ticket || ticket.lease.aborted) return close();
    clearTimeout(timeout);
    const { window, grant, lease } = ticket.context;
    if (!share.permits(window.app)) {
      send({ kind: 'screen_ended', reason: 'refused' });
      return socket.close(1000);
    }
    session = share.view(
      { window, origin: ticket.origin, desktop: lease },
      {
        frame(frame) {
          sent = frame.sequence;
          if (socket.readyState === WebSocket.OPEN) socket.send(encode(frame), () => renewing && renew());
        },
        status: state => send({ kind: 'screen_status', state }),
        blocked: reason => send({ kind: 'screen_input', blocked: reason }),
        shape: (event, shape) => shapes === true && send({ ...shape, kind: `screen_${event}` }),
        ended(reason) {
          send({ kind: 'screen_ended', reason });
          socket.close(1000);
        }
      }
    );
    send({ kind: 'screen_started', mode: session.input ? 'control' : 'view' });
    listener = addAbortListener(ticket.lease, () => session.end(lossOf(grant, lease)));
  }

  function acknowledge(sequence) {
    if (!Number.isInteger(sequence) || sequence > sent) return close();
    if (sequence <= acked) return;
    session.ack(sequence - acked);
    acked = sequence;
  }

  function operate(frame, read, run) {
    const command = run && read(frame);
    if (!command) return close();
    run(command);
  }

  function renew() {
    renewing = socket.readyState === WebSocket.OPEN && socket.bufferedAmount > 0;
    if (renewing || socket.readyState !== WebSocket.OPEN) return;
    acked = sent;
    session.refresh();
  }

  socket.on('message', (bytes, binary) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    const frame = decode(bytes, binary);
    if (!session) return frame?.kind === 'auth_screen' ? accept(frame) : close();
    if (frame?.kind === 'screen_ack') return acknowledge(frame.sequence);
    if (frame?.kind === 'screen_input') return operate(frame, readInput, session.input);
    if (frame?.kind === 'screen_arrange') return operate(frame, readArrangement, session.arrange);
    if (frame?.kind !== 'screen_refresh') return close();
    renew();
  });
  socket.on('error', () => socket.terminate());
  socket.once('close', () => {
    clearTimeout(timeout);
    listener?.[Symbol.dispose]();
    session?.end('disconnected');
  });
}

/**
 * 远程窗口在网关上的两个入口：配对连接里的 `screen_*` 命令（看状态、列窗口、换票据），以及独立的画面连接。
 * 开启、选应用和关闭不在这里，只能由本机操作者经 `share` 完成。
 */
export function screenChannel(share, allowed) {
  const tickets = createHostTickets();
  /** 顶替时新旧连接会同时在，所以比能看的窗口多留几个。 */
  const occupy = connectionSlots(MAX_VIEWS + 4);
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024, perMessageDeflate: false });
  const watch = heartbeat(sockets);

  function commands(send, lease, origin) {
    let unwatch;
    const reply = (requestId, run) =>
      run().then(
        result => send({ ...result, requestId }),
        error =>
          send({ kind: 'screen_error', requestId, error: error instanceof ScreenError ? error.code : 'unavailable' })
      );
    async function list() {
      const rows = await share.windows();
      const windows = rows.map(({ id, app, appName, title, width, height, shown }) => ({
        id,
        app: appName,
        bundleId: app,
        title,
        width,
        height,
        shown
      }));
      return { kind: 'screen_windows', windows };
    }
    async function open(id, bundleId) {
      const { window, signal } = await share.find(id);
      if (bundleId !== undefined && bundleId !== window.app) throw new ScreenError('refused');
      const ticket = tickets.mint(AbortSignal.any([lease, signal]), origin, { window, grant: signal, lease });
      if (!ticket) throw new ScreenError('off');
      return { kind: 'screen_ticket', token: ticket.token };
    }
    return {
      command(frame) {
        const requestId = typeof frame.requestId === 'string' ? frame.requestId.slice(0, 64) : null;
        if (frame.kind === 'screen_watch') {
          unwatch ??= share.watch(state => send({ kind: 'screen_state', ...state }));
          return send({ kind: 'screen_state', ...share.state() });
        }
        if (frame.kind === 'screen_windows') return void reply(requestId, list);
        if (frame.kind === 'screen_catalog') return send({ kind: 'screen_catalog', requestId, apps: share.catalog() });
        if (frame.kind === 'screen_icon')
          return void reply(requestId, async () => ({ kind: 'screen_icon', icon: await share.icon(frame.bundleId) }));
        if (frame.kind === 'screen_launch')
          return void reply(requestId, async () => {
            await share.launch(frame.bundleId);
            return { kind: 'screen_launched' };
          });
        if (frame.kind === 'screen_open') return void reply(requestId, () => open(frame.window, frame.bundleId));
        send({ kind: 'screen_error', requestId, error: 'invalid' });
      },
      close: () => unwatch?.()
    };
  }

  return {
    commands,
    upgrade(req, socket, head) {
      const from = req.headers['sec-websocket-protocol'] ? null : allowed(req);
      const leave = from && occupy(from);
      if (!leave) return false;
      socket.once('close', leave);
      sockets.handleUpgrade(req, socket, head, client => {
        watch(client);
        connect(client, tickets, share);
      });
      return true;
    },
    close() {
      tickets.clear();
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
    }
  };
}
