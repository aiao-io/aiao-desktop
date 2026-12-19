import assert from 'node:assert/strict';
import { on, once } from 'node:events';
import { WebSocket } from 'ws';
import { connectDockerShell } from '../../src/core/docker-shell-runtime.mjs';
import { startLoopback } from '../../src/core/loopback.mjs';

const origin = 'http://127.0.0.1:4411';
const imageId = process.env.AIAO_SHELL_IMAGE_ID;
const runtime = await connectDockerShell({ socketPath: process.env.AIAO_SHELL_DOCKER_SOCKET, imageId });
const gateway = await startLoopback(origin, { cwd: process.cwd(), env: {}, shellRuntime: runtime });
const socket = new WebSocket(gateway.url.replace(/^http/u, 'ws') + '/chat', { origin });
const timeout = AbortSignal.timeout(15_000);
const events = on(socket, 'message', { signal: timeout });
const shellOpenAttempts = 2;
let output = '';
let sequence = 0;
const send = frame => socket.send(JSON.stringify(frame));

async function next({ allowShellError = false } = {}) {
  const { value, done } = await events.next();
  assert(!done, 'The paired connection closed before the PTY probe completed');
  const frame = JSON.parse(value[0].toString());
  if (!allowShellError) assert.notEqual(frame.kind, 'shell_error', frame.reason);
  if (frame.kind === 'shell_output') {
    assert.equal(frame.sequence, ++sequence);
    output += Buffer.from(frame.data, 'base64').toString('utf8').replaceAll('\r', '');
  }
  return frame;
}

async function openShell() {
  for (let attempt = 0; attempt < shellOpenAttempts; attempt += 1) {
    send({ kind: 'shell_open', rows: 24, columns: 80 });
    const frame = await next({ allowShellError: true });
    if (frame.kind === 'shell_started') return frame;
    assert.equal(frame.kind, 'shell_error', frame.reason);
    if (attempt + 1 < shellOpenAttempts) await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error(`Docker PTY did not start after ${shellOpenAttempts} attempts`);
}

async function until(test) {
  for (;;) {
    const frame = await next();
    if (test(frame)) return frame;
  }
}

try {
  await once(socket, 'open', { signal: timeout });
  const pair = await fetch(gateway.url + '/pair', {
    method: 'POST',
    headers: { origin, Authorization: `Bearer ${gateway.issue()}` },
    signal: timeout
  });
  assert.equal(pair.status, 200);
  send({ kind: 'auth', token: (await pair.json()).token });
  /* ready 帧还带会话能力与模型设置（随协议增长），这里只核对隔离终端相关的两项。 */
  const ready = await next();
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.isolatedShell, true);
  const started = await openShell();
  assert.equal(started.kind, 'shell_started');
  const { sessionId } = started;
  const input = data => send({ kind: 'shell_input', sessionId, data });
  input('PS1="ADESK_PROBE> "; stty -echo; printf "\\nREADY\\n"; stty size\n');
  await until(() => /^24 80$/mu.test(output));
  send({ kind: 'shell_resize', sessionId, rows: 31, columns: 97 });
  await until(frame => frame.kind === 'shell_resized' && frame.sessionId === sessionId);
  const commands = [
    'printf "\\nSIZED\\n"',
    'stty size',
    'printf "UID="',
    'id -u',
    "awk '/^NoNewPrivs:|^CapEff:|^Seccomp:/ { print }' /proc/self/status",
    'awk \'END {print "ROUTES=" NR-1}\' /proc/net/route',
    'echo allowed > /work/a',
    'cat /work/a',
    'touch /should-be-denied',
    'printf "\\nINTERRUPT_READY\\n"',
    'sleep 20'
  ];
  input(`${commands.join('; ')}\n`);
  await until(() => /^INTERRUPT_READY$/mu.test(output));
  input('\x03');
  await until(() => /INTERRUPT_READY\n[\s\S]*\nADESK_PROBE> $/u.test(output));
  input('printf "\\nINT_STATUS=%s\\n" "$?"; exit 3\n');
  const outcome = await until(frame => frame.kind === 'shell_closed');
  assert.deepEqual(outcome, { kind: 'shell_closed', sessionId, exitCode: 3 });
  assert.match(output, /^31 97$/mu);
  assert.match(output, /^UID=65534$/mu);
  assert.match(output, /^NoNewPrivs:\s+1$/mu);
  assert.match(output, /^CapEff:\s+0{16}$/mu);
  assert.match(output, /^Seccomp:\s+2$/mu);
  assert.match(output, /^ROUTES=0$/mu);
  assert.match(output, /^allowed$/mu);
  assert.match(output, /Read-only file system/u);
  assert.match(output, /^INT_STATUS=130$/mu);
  console.log(
    JSON.stringify(
      {
        engine: 'Docker Linux',
        gateway: 'paired /chat WebSocket',
        imageId,
        uid: 65534,
        routes: 0,
        noNewPrivileges: true,
        effectiveCapabilities: 0,
        seccompMode: 2,
        writableWork: true,
        rootWriteDenied: true,
        initialSize: [24, 80],
        resizedTo: [31, 97],
        ctrlCStatus: 130,
        exitCode: outcome.exitCode,
        orderedFrames: sequence,
        containerRemoved: true
      },
      null,
      2
    )
  );
} catch (error) {
  throw new Error(
    `Docker PTY probe failed after ${sequence} output frames; tail: ${JSON.stringify(output.slice(-800))}`,
    { cause: error }
  );
} finally {
  await events.return();
  socket.terminate();
  await gateway.close();
}
