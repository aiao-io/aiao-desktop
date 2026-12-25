import { execFileSync } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile } from 'node:fs/promises';
import { createServer, get as httpGet } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileTool } from '../../apps/gateway/src/core/workspace-file.mjs';
import {
  defaultListModels,
  startReply,
  textReply,
  thinkingSummary,
  toolReply
} from '../../apps/gateway/test/support/model-fixture.mjs';
import { conservativeLatency } from './clock-calibration.mjs';

/** 受验桌面的来源：网关只信任它，TLS 网关也要求桌面是 https。 */
export const DESKTOP = 'https://desktop.aiao.io';

/** A 机桌面自签证书（回环），SPKI 指纹供浏览器钉扎。 */
export async function loopbackTls() {
  const dir = await mkdtemp(join(tmpdir(), 'adesk-lan-desktop-'));
  const cert = join(dir, 'cert.pem');
  const key = join(dir, 'key.pem');
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=localhost',
      '-addext',
      'subjectAltName=IP:127.0.0.1,DNS:localhost'
    ],
    { stdio: 'ignore' }
  );
  const certificate = await readFile(cert);
  return {
    server: { cert: certificate, key: await readFile(key) },
    hash: createHash('sha256')
      .update(new X509Certificate(certificate).publicKey.export({ format: 'der', type: 'spki' }))
      .digest('base64')
  };
}

/** 网关地址属于本机就只是同机演练；只有地址在另一台设备上，结果才可能算局域网验收。 */
export function acceptanceScope(gatewayUrl, interfaces = networkInterfaces()) {
  const { hostname } = new URL(gatewayUrl);
  const own = Object.values(interfaces).flatMap(entries => (entries ?? []).map(({ address }) => address));
  return hostname === 'localhost' || hostname.startsWith('127.') || own.includes(hostname) ?
      'same-machine'
    : 'two-devices';
}

/** 从 PEM 证书文件算出 SPKI 指纹（--ignore-certificate-errors-spki-list 的钉扎值）。 */
export function pinHash(certPath) {
  const certificate = execFileSync('openssl', ['x509', '-in', certPath, '-outform', 'DER']);
  return createHash('sha256')
    .update(new X509Certificate(certificate).publicKey.export({ format: 'der', type: 'spki' }))
    .digest('base64');
}

export const p95 = values => {
  if (values.length !== 30) throw new Error(`Expected 30 samples, got ${values.length}`);
  if (Array.from(values).some(value => !Number.isFinite(value) || value < 0)) throw new Error('Invalid latency sample');
  return values.toSorted((a, b) => a - b)[28];
};

export function overBudget(p95Ms, thresholdMs) {
  const values = typeof p95Ms === 'number' ? [p95Ms] : [p95Ms.key, p95Ms.output];
  return values.some(value => !Number.isFinite(value) || value < 0 || value > thresholdMs);
}

/** 按受控操作顺序或唯一探针标识核对完整样本，不截掉缺失或重复记录。 */
export function latencySamples(started, rendered, bounds, identify) {
  if (started.length !== 30 || rendered.length !== 30)
    throw new Error(`Expected 30 samples at both ends, got ${started.length} starts and ${rendered.length} ends`);
  const ends = identify ? new Map(rendered) : null;
  const ids = identify ? started.map(identify) : null;
  if (identify && (ends.size !== 30 || new Set(ids).size !== 30 || ids.some(id => !ends.has(id))))
    throw new Error('Missing or duplicate latency probe IDs');
  return started.map(({ at }, index) => {
    const end = identify ? ends.get(ids[index]) : rendered[index];
    if (!Number.isSafeInteger(at) || !Number.isFinite(end)) throw new Error('Invalid latency timestamp');
    return conservativeLatency(at, end, bounds);
  });
}

/** 订阅 B 机时间戳端点，按 kind 分桶缓存（起算点= B 机时间戳）。 */
export function subscribeEvents(tsUrl, kinds) {
  const events = Object.fromEntries(kinds.map(kind => [kind, []]));
  const stream = httpGet(new URL('/events', tsUrl));
  const ready = once(stream, 'response').then(([response]) => {
    if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('text/event-stream')) {
      response.resume();
      throw new Error('Gateway timestamp stream unavailable');
    }
    let buffer = '';
    response.setEncoding('utf8');
    response.on('data', chunk => {
      buffer += chunk;
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const line = block.split('\n').find(item => item.startsWith('data: '));
        if (!line) continue;
        try {
          const event = JSON.parse(line.slice(6));
          if (Object.hasOwn(events, event.kind)) events[event.kind].push(event);
        } catch {
          events.invalid = true;
        }
      }
    });
    response.on('close', () => (events.disconnected = true));
    response.on('error', () => (events.disconnected = true));
  });
  stream.on('error', () => (events.disconnected = true));
  stream.setTimeout(120_000, () => stream.destroy());
  events.ready = ready;
  events.close = () => stream.destroy();
  return events;
}

/** 恢复替身认得的提示：`hold` 停在半路不再结束；`late` 先送一半，网关被停掉以后才说完。 */
export const RECOVERY = Object.freeze({
  complete: 'LAN recovery: complete',
  hold: 'LAN recovery: hold',
  late: 'LAN recovery: finish after stop'
});
/** 受验目标停掉网关后，在模型替身上发这个事件，放出 `late` 的后一半。 */
export const GATEWAY_STOPPED = 'gateway-stopped';

/** 真实崩溃里模型不知道网关已经没了，会把回复照常送完。 */
async function lateReply(body, res, stopped) {
  const send = startReply(body, res);
  const append = text => send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  append('桌面');
  await stopped;
  append('恢复');
  send({ type: 'content_block_stop', index: 0 });
  send({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 4 }
  });
  send({ type: 'message_stop' });
  res.end();
}

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123';

/** 模型替身：text 段流 30 个增量；permission 段回文件工具；工具结果后续一律纯文本。 */
export async function lanModelServer(port, mode) {
  if (mode !== '--latency-model' && mode !== '--recovery-model') {
    throw new Error('Use --latency-model or --recovery-model.');
  }
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/v1/models') return defaultListModels(req, res);
    if (req.method !== 'POST' || pathname !== '/v1/messages') {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const last = body.messages.findLast(message => message.role === 'user');
    if (last?.content?.some?.(block => block.type === 'tool_result')) return textReply(body, res);
    const content = last?.content;
    const text =
      typeof content === 'string' ? content : (
        content?.flatMap?.(block => (block.type === 'text' ? [block.text] : [])).join('\n')
      );
    if (mode === '--recovery-model') {
      const prompt = text?.trim();
      if (prompt === RECOVERY.late) return lateReply(body, res, once(server, GATEWAY_STOPPED));
      return textReply(body, res, prompt !== RECOVERY.hold);
    }
    const created = /^Create ([\w.-]+)$/mu.exec(text ?? '');
    if (created) return toolReply(body, res, fileTool, { name: created[1], content: 'const value = 1;' });
    const send = startReply(body, res);
    thinkingSummary(send);
    send({ type: 'content_block_start', index: 2, content_block: { type: 'text', text: '' } });
    for (const letter of alphabet) {
      send({ type: 'content_block_delta', index: 2, delta: { type: 'text_delta', text: letter } });
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    send({ type: 'content_block_stop', index: 2 });
    send({
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 30 }
    });
    send({ type: 'message_stop' });
    res.end();
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

if (import.meta.main) {
  const mode = process.argv.length === 3 ? process.argv[2] : undefined;
  const server = await lanModelServer(Number(process.env.LAN_MODEL_PORT ?? 4599), mode);
  console.log(`${mode} fixture: http://127.0.0.1:${server.address().port}`);
}
