import { channel as diagnosticChannel } from 'node:diagnostics_channel';
import { addAbortListener } from 'node:events';
import { WebSocket, WebSocketServer } from 'ws';
import { codingModelSettings } from './coding-models.mjs';
import { connectionSlots } from './external-access.mjs';
import { heartbeat } from './heartbeat.mjs';
import { overlayChannel } from './overlay-channel.mjs';
import { leaseLoss, UNREACHABLE } from './pairing.mjs';
import { SCREEN_PATH } from './screen-socket.mjs';
import { shellChannel } from './shell-channel.mjs';
import { turnChannel } from './turn-channel.mjs';

function decode(bytes, binary) {
  if (binary) return null;
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    return typeof value?.kind === 'string' ? value : null;
  } catch {
    return null;
  }
}

const HOST_FRAMES = ['overlay_pull', 'overlay_read', 'overlay_ack'];
export const OVERLAY_HOST_SEND_CHANNEL = 'aiao.desktop.gateway.overlay-host-change-sent';
const hostChangeSent = diagnosticChannel(OVERLAY_HOST_SEND_CHANNEL);

function codingCapabilities(config) {
  return {
    ...(config.capture && { overlaySync: true }),
    ...(config.worktree?.sync && { worktreeSync: true }),
    ...(config.worktree && { taskWorktree: true, worktreeReview: true, worktreeFiles: true }),
    ...(config.readRepository && { repositoryInspection: true })
  };
}

/**
 * 接受一次认证帧；失去配对、关闭窗口或撤销后，挂起的问题与模型请求一起终止。
 * 宿主页连接走独立的 `auth_host` 票据：只被允许 overlay 帧，不占用桌面单写者席位，也不受回合生命周期影响。
 */
function connect(socket, source, authorize, config, writer, terminal, uploadLimit) {
  let lease;
  let shell;
  let folders;
  let screen;
  let listener;
  let host;
  let hostLease;
  let context;
  let authenticating = false;
  let projectId;
  let selecting = false;
  let listing;
  let codingLifetime = new AbortController();
  let pendingModels;
  function send(event) {
    if (socket.readyState !== WebSocket.OPEN || lease?.aborted || hostLease?.aborted) return;
    if (socket.bufferedAmount > 128 * 1024) return stop(1013);
    const payload = JSON.stringify(event);
    const trace =
      hostLease &&
      event.kind === 'overlay_changes' &&
      !event.full &&
      event.rows.length &&
      hostChangeSent.hasSubscribers;
    const at = trace ? Date.now() : undefined;
    socket.send(payload);
    if (at !== undefined) hostChangeSent.publish({ at, rows: event.rows });
  }
  function createChannel(scope) {
    const lifetime = codingLifetime.signal;
    const next = turnChannel(
      {
        ...scope,
        mintHostTicket: origin =>
          config.hostTickets?.mint(
            AbortSignal.any([lease, lifetime]),
            origin,
            config.projects || config.resolveScope ? scope : undefined
          )
      },
      event => {
        if (channel === next) send(event);
      },
      pendingModels
    );
    return next;
  }
  let channel;
  const retiring = new Set();
  const cancel = recover =>
    Promise.all([channel?.cancel(), pendingModels?.pending(), shell?.disconnect(recover), ...retiring]);
  function swapCoding(next) {
    const previous = channel;
    const discarded = next ? undefined : pendingModels?.pending();
    // 首个项目接手配对后已选的模型及在途目录请求；切换项目或退出则重新隔离。
    if (previous || !next) {
      codingLifetime.abort();
      codingLifetime = new AbortController();
      pendingModels = undefined;
    }
    context = next;
    channel = next ? createChannel(next) : undefined;
    pendingModels = !next && config.projects ? codingModelSettings(config, codingLifetime.signal, send) : undefined;
    const done = previous?.cancel() ?? discarded;
    if (!done) return;
    retiring.add(done);
    void done.then(
      () => retiring.delete(done),
      () => retiring.delete(done)
    );
    return done;
  }
  function listProjects() {
    listing ??= config.projects
      .list()
      .then(
        rows => send({ kind: 'projects', rows }),
        () => send({ kind: 'projects', error: 'unavailable' })
      )
      .finally(() => {
        listing = undefined;
      });
  }
  async function selectProject({ id, requestId }) {
    const reply = result => send({ kind: 'project_selected', requestId, ...result });
    if (selecting || retiring.size || (channel && !channel.canSwitch())) return reply({ error: 'busy' });
    const lifetime = codingLifetime.signal;
    selecting = true;
    try {
      const next = await config.projects.open(id);
      if (lifetime.aborted || lease.aborted) return;
      // 先等旧目录读取结束，避免桌面收到切换确认后发来的刷新被 retiring 拒绝。
      if (context !== next) await swapCoding(next);
      if (context !== next || lease.aborted) return;
      projectId = id;
      reply({ id, ...codingCapabilities(next), settings: channel.settings() });
    } catch {
      reply({ error: 'unavailable' });
    } finally {
      selecting = false;
    }
  }
  function stop(code = 1008, reason = '') {
    codingLifetime.abort();
    if (writer.socket === socket) writer.socket = null;
    void cancel(false);
    socket.close(code, reason);
  }
  function stopHost() {
    socket.close(1008);
  }
  const timeout = setTimeout(() => stop(), 5000).unref();
  async function acceptHost(token) {
    const granted = config.authorizeHost?.(token);
    const scope = granted?.context ?? config;
    if (!granted || scope.capture === undefined || scope.readRepository === undefined) return socket.close(1008);
    host = overlayChannel(scope.capture, send);
    hostLease = granted.lease;
    listener = addAbortListener(hostLease, stopHost);
    try {
      const identity = await scope.readRepository();
      send({ kind: 'ready', overlayHost: true, workbenchOrigin: granted.origin, repository: identity ?? null });
    } catch {
      stopHost();
    }
  }
  function ready() {
    if (socket.readyState !== WebSocket.OPEN || lease.aborted) return stop();
    context = config.projects ? undefined : config;
    channel = !config.codingDisabled && context ? createChannel(context) : undefined;
    if (config.projects) pendingModels = codingModelSettings(config, codingLifetime.signal, send);
    shell = terminal.connect(send, lease);
    folders = config.folders?.watch(send);
    screen = config.screen?.commands(send, lease, source);
    clearTimeout(timeout);
    socket.send(
      JSON.stringify({
        kind: 'ready',
        ...(!config.codingDisabled && { sessionRename: true, sessionSearch: true, sessionHistoryTail: true }),
        ...codingCapabilities(config),
        ...(config.projects && { projectSelection: true }),
        ...(config.historyRetained && { historyRetained: true }),
        /* 本机终端关着也声明：连接一直开着，本人随后开启时桌面不用重连。 */
        ...(config.shellRuntime && { [config.shellRuntime.available ? 'hostShell' : 'isolatedShell']: true }),
        ...(config.folders && { folders: true, ...(uploadLimit && { uploadLimit }) }),
        ...(config.screen && { screen: true }),
        ...(config.codingDisabled && { codingDisabled: true }),
        settings: channel?.settings() ?? pendingModels?.settings(),
        ...(config.worktreePath && { worktreePath: config.worktreePath })
      })
    );
  }
  socket.on('message', (bytes, binary) => {
    const frame = decode(bytes, binary);
    if (!frame || socket.readyState !== WebSocket.OPEN) return stop();
    if (authenticating) return stop();
    if (lease?.aborted) return stop();
    if (hostLease?.aborted) return stopHost();
    if (host) {
      if (HOST_FRAMES.includes(frame.kind)) return void host(frame);
      return stopHost();
    }
    if (frame.kind === 'auth_host') {
      clearTimeout(timeout);
      return void acceptHost(frame.token);
    }
    if (lease) {
      if (shell.command(frame)) return;
      if (frame.kind.startsWith('folders_')) {
        if (folders) folders.command(frame);
        else send({ kind: 'folders_error', error: 'disabled' });
        return;
      }
      if (frame.kind.startsWith('screen_')) {
        if (screen) screen.command(frame);
        else send({ kind: 'screen_error', requestId: frame.requestId ?? null, error: 'unsupported' });
        return;
      }
      if (frame.kind === 'coding_detach') {
        projectId = undefined;
        return swapCoding(config.projects || config.codingDisabled ? undefined : config);
      }
      if (config.projects && frame.kind === 'projects') return listProjects();
      if (config.projects && frame.kind === 'project_select') return void selectProject(frame);
      if (pendingModels && frame.kind === 'settings' && frame.project === undefined) return pendingModels.update(frame);
      if (selecting || retiring.size) return send({ kind: 'error', reason: 'turn_active' });
      if (!channel) return send({ kind: 'error', reason: config.projects ? 'project_required' : 'coding_disabled' });
      if (config.projects && frame.project !== projectId) return send({ kind: 'error', reason: 'project_required' });
      channel.command(frame);
      return;
    }
    if (frame.kind !== 'auth') return stop();
    lease = authorize(frame.token);
    if (!lease) return stop(1008, config.wasReplaced?.(frame.token) ? 'replaced' : '');
    authenticating = true;
    admit();
  });
  /** 说明配对为什么没了：到期可以自动重新配对，被另一个桌面顶替时不能，否则两边会来回抢。 */
  function unpaired() {
    if (lease.reason === UNREACHABLE) stop(1001);
    else stop(1008, leaseLoss(lease));
  }
  /**
   * 一次只接一个桌面，手里有同一份凭据的只会是它自己：断网后换了一条连接回来，旧的在这边还像连着。
   * 直接接手，不等心跳发现；旧的先收好，终端才接得上。
   */
  function admit() {
    if (lease.aborted) return unpaired();
    if (socket.readyState !== WebSocket.OPEN) return;
    if (writer.socket) {
      writer.socket.once('close', admit);
      return writer.socket.terminate();
    }
    writer.socket = socket;
    listener = addAbortListener(lease, unpaired);
    if (!config.resolveScope) {
      authenticating = false;
      return ready();
    }
    void config.resolveScope(source).then(
      scope => {
        config = { ...config, ...scope };
        authenticating = false;
        ready();
      },
      () => stop(1011)
    );
  }
  socket.on('error', () => socket.terminate());
  return new Promise(resolve =>
    socket.once('close', async code => {
      clearTimeout(timeout);
      listener?.[Symbol.dispose]();
      folders?.close();
      screen?.close();
      if (host) return resolve();
      codingLifetime.abort();
      if (writer.socket === socket) writer.socket = null;
      await cancel(code === 1006);
      resolve();
    })
  );
}

export function attachChat(server, allowed, authorize, config) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024, perMessageDeflate: false });
  const writer = { socket: null };
  const shell = shellChannel(config?.shellRuntime);
  const clients = new Set();
  const occupy = connectionSlots(8);
  const watch = heartbeat(sockets);
  server.on('upgrade', (req, socket, head) => {
    if (req.url === SCREEN_PATH && config?.screen?.upgrade(req, socket, head)) return;
    const from = config && req.url === '/chat' && !req.headers['sec-websocket-protocol'] ? allowed(req) : null;
    const leave = from && occupy(from);
    if (!leave) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    socket.once('close', leave);
    sockets.handleUpgrade(req, socket, head, client => {
      watch(client);
      const limit = from.external ? config.uploadLimit?.() : undefined;
      const closed = connect(client, req.headers.origin, token => authorize(req, token), config, writer, shell, limit);
      clients.add(closed);
      void closed.finally(() => clients.delete(closed));
    });
  });
  return async () => {
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
    await Promise.all([shell.close(), ...clients]);
  };
}
