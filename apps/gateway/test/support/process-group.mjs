import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

/**
 * 进程组组长：替父进程起一个网关模块，自己一直活到收尾。
 *
 * 网关单独崩溃后，它起的模型子进程还在组里跑。组长是父进程亲手起的、还没有退出，组号就不可能已被系统
 * 回收给别的程序，所以收尾时按组结束不会误伤；网关自己当组长，死后就证明不了这一点。
 * 父进程与网关的消息原样互转，只有 `crash` 由组长处理；网关退出时回 `{ exited: { code, signal } }`。
 */
const SELF = fileURLToPath(import.meta.url);
const WINDOWS = process.platform === 'win32';
/** 父进程断开后留给网关正常收尾的时间，过后按组结束。 */
const GRACE_MS = 20_000;

/** 被杀的进程要过一会儿才真正退出、放开文件锁；组长先走，不代表组里的网关也走了。 */
async function groupGone(pid) {
  const deadline = Date.now() + GRACE_MS;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      /* macOS 对只剩僵尸进程的组报 EPERM：等系统收走。 */
      if (error.code !== 'EPERM') throw error;
    }
    if (Date.now() > deadline) throw new Error(`Process group ${pid} is still running`);
    await delay(10);
  }
}

/** 在自己的进程组里起 `module`。 */
export function forkGroup(module, { env, stdio }) {
  const leader = fork(SELF, [module], { env, execArgv: [], stdio, detached: !WINDOWS });
  const left = once(leader, 'exit');
  const gone = WINDOWS ? left : left.then(() => groupGone(leader.pid));
  const exited = new Promise(resolve => {
    leader.on('message', message => message.exited && resolve(message.exited));
    void left.then(([code, signal]) => resolve({ code, signal }));
  });
  /** 断开后由组长收尾：先等网关退出，再结束整组。 */
  const end = async () => {
    if (leader.connected) leader.disconnect();
    await gone;
  };
  return {
    leader,
    exited,
    end,
    /** 只杀网关：模型子进程照常跑下去，与网关崩溃相同。 */
    async crash() {
      if (leader.connected) leader.send('crash');
      return exited;
    },
    /** 整组同时结束，与断电相同。Windows 没有进程组，只能先杀网关再收拾剩下的。 */
    async kill() {
      if (WINDOWS) {
        await this.crash();
        return end();
      }
      if (leader.exitCode === null && leader.signalCode === null) process.kill(-leader.pid, 'SIGKILL');
      await gone;
    }
  };
}

/**
 * Windows 没有进程组：父进程号会一直留在子进程上，创建时间又落在网关存活期内，才算它起的；
 * 只看进程号可能碰到后来重用同一个号的程序。
 */
function endOrphans(pid, from, to) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $in = $env:AIAO_GROUP_INPUT | ConvertFrom-Json
    function Get-Children($id, $from, $to) {
      Get-CimInstance Win32_Process -Filter ('ParentProcessId=' + $id) |
        Where-Object { $_.CreationDate -ge $from -and $_.CreationDate -le $to } |
        ForEach-Object { $_; Get-Children $_.ProcessId $_.CreationDate (Get-Date) }
    }
    $from = [DateTimeOffset]::FromUnixTimeMilliseconds($in.from).LocalDateTime
    $to = [DateTimeOffset]::FromUnixTimeMilliseconds($in.to).LocalDateTime
    foreach ($child in @(Get-Children $in.pid $from $to)) {
      Stop-Process -Id $child.ProcessId -Force -ErrorAction SilentlyContinue
      Wait-Process -Id $child.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
    }
    if (@(Get-Children $in.pid $from $to).Count -gt 0) { throw 'Some model processes are still running.' }
  `;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...process.env, AIAO_GROUP_INPUT: JSON.stringify({ pid, from, to }) },
    stdio: ['ignore', 'ignore', 'inherit']
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Ending the model processes failed (exit ${result.status})`);
}

async function lead(module) {
  const from = Date.now();
  const gateway = fork(module, [], { execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  let to;
  const exited = once(gateway, 'exit').then(([code, signal]) => {
    to = Date.now();
    if (process.connected) process.send({ exited: { code, signal } });
  });
  gateway.on('message', message => process.connected && process.send(message));
  process.on('message', message => {
    if (message === 'crash') gateway.kill('SIGKILL');
    else if (gateway.connected) gateway.send(message);
  });
  await once(process, 'disconnect');
  if (gateway.connected) gateway.disconnect();
  await Promise.race([exited, delay(GRACE_MS, undefined, { ref: false })]);
  if (!WINDOWS) return process.kill(-process.pid, 'SIGKILL');
  if (to === undefined) {
    gateway.kill('SIGKILL');
    await exited;
  }
  endOrphans(gateway.pid, from, to);
}

if (import.meta.main) await lead(process.argv[2]);
