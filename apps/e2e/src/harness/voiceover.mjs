import { execFile, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** 按键之后最多等多久才算没有播报；开口之后静默多久算说完；一次最多听多久。 */
const FIRST_PHRASE_SECONDS = 3;
const QUIET_SECONDS = 0.7;
const LISTEN_SECONDS = 9;
/** 焦点停留约 5 秒后 VoiceOver 会补一句操作提示；最多等它这么久。 */
const HINT_SECONDS = 6.5;
const SEPARATOR = '\u001e';

/** 美式键盘的虚拟键码：按键经 System Events 走系统事件，不是浏览器协议。 */
const KEY_CODES = Object.freeze({
  Tab: 48,
  Enter: 36,
  Space: 49,
  Escape: 53,
  ArrowLeft: 123,
  ArrowRight: 124,
  ArrowDown: 125,
  ArrowUp: 126,
  Backquote: 50
});
const MODIFIERS = Object.freeze({
  Shift: 'shift down',
  Meta: 'command down',
  Control: 'control down',
  Alt: 'option down'
});

async function osascript(script, { language, timeout = 30_000 } = {}) {
  const { stdout } = await run('/usr/bin/osascript', [...(language ? ['-l', language] : []), '-e', script], {
    timeout
  });
  return stdout.replace(/\n$/, '');
}

/** `Shift+Tab` → System Events 的按键语句。 */
export function keyStatement(combination) {
  const parts = combination.split('+');
  const key = parts.pop();
  if (!(key in KEY_CODES)) throw new Error(`没有登记键码：${key}`);
  const using = parts.map(name => {
    if (!(name in MODIFIERS)) throw new Error(`不认识的修饰键：${name}`);
    return MODIFIERS[name];
  });
  return `key code ${KEY_CODES[key]}${using.length ? ` using {${using.join(', ')}}` : ''}`;
}

/**
 * 发一次输入，再把 VoiceOver 随后播报的短语按先后记下来，直到静默。`last phrase` 只给内容，分不出「同一句又说了一遍」，
 * 那种情况返回空数组，由调用方用 {@link VoiceOver.describe} 复读确认。
 * VoiceOver 开口前常先换成一个空短语，它不算播报，也不能当成已经开口。
 */
const listenScript = statement => `
use framework "Foundation"
use scripting additions
on now()
  return (current application's NSDate's timeIntervalSinceReferenceDate()) as real
end now
set spoken to ""
tell application "VoiceOver" to set previous to content of last phrase
${statement}
set startedAt to my now()
set lastChange to startedAt
set heard to false
repeat
  delay 0.03
  tell application "VoiceOver" to set phrase to content of last phrase
  set moment to my now()
  if phrase is not equal to previous then
    set previous to phrase
    if phrase is not "" then
      set spoken to spoken & phrase & (character id 30)
      set lastChange to moment
      set heard to true
    end if
  end if
  if heard and moment - lastChange > ${QUIET_SECONDS} then exit repeat
  if not heard and moment - startedAt > ${FIRST_PHRASE_SECONDS} then exit repeat
  if moment - startedAt > ${LISTEN_SECONDS} then exit repeat
end repeat
return spoken`;

/** 驱动取回的原文 → 逐条短语。 */
export const phrasesOf = output =>
  output
    .split(SEPARATOR)
    .map(phrase => phrase.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/**
 * 真实的 VoiceOver：启动、按键、逐条取回播报。只在 macOS 上可用；调用方负责先允许 AppleScript 控制 VoiceOver
 * （VOICEOVER.md「在托管 runner 上运行」）。
 */
export class VoiceOver {
  static isRunning() {
    try {
      return execFileSync('/usr/bin/pgrep', ['-x', 'VoiceOver'], { encoding: 'utf8' }).trim().length > 0;
    } catch {
      return false;
    }
  }

  async start() {
    /* 与 ⌘F5 相同的启动请求；直接打开 VoiceOver.app 会多等约 9 秒。 */
    await osascript(
      `ObjC.bindFunction('dlopen', ['void *', ['char *', 'int']]);
       $.dlopen('/usr/lib/libScreenReader.dylib', 1);
       ObjC.bindFunction('_ScreenReaderStart', ['void', ['int']]);
       $._ScreenReaderStart(0);`,
      { language: 'JavaScript' }
    );
    for (let attempt = 0; attempt < 60; attempt++) {
      const answered = await this.lastPhrase().then(
        () => true,
        () => false
      );
      if (answered) return;
      await delay(1_000);
    }
    throw new Error('VoiceOver 启动后 60 秒内没有响应 AppleScript');
  }

  lastPhrase() {
    return osascript('tell application "VoiceOver" to return content of last phrase');
  }

  /** 等最后一句播报满足条件；到时仍不满足也返回（有些元素没有操作提示）。 */
  async waitForPhrase(matches) {
    const deadline = Date.now() + HINT_SECONDS * 1_000;
    while (Date.now() < deadline && !matches(await this.lastPhrase())) await delay(200);
  }

  /** 按一次键并听完播报。 */
  async press(combination) {
    return phrasesOf(await osascript(listenScript(`tell application "System Events" to ${keyStatement(combination)}`)));
  }

  /** 按一次键，不听：只为到达下一个要听的位置。 */
  async tap(combination) {
    await osascript(`tell application "System Events" to ${keyStatement(combination)}`);
  }

  async type(text) {
    if (!/^[\w ]+$/.test(text)) throw new Error('只支持字母、数字与空格');
    return phrasesOf(await osascript(listenScript(`tell application "System Events" to keystroke "${text}"`)));
  }

  /**
   * 复读键盘焦点所在的项，等同 VO + F4。直接下 VoiceOver 的命令，不按组合键：连按两次 Control 会弹出系统的听写提示，
   * 抢走焦点。
   */
  async describe() {
    const command =
      'tell application "VoiceOver" to tell commander to perform command "describe item with keyboard focus"';
    return phrasesOf(await osascript(listenScript(command)));
  }

  async stop() {
    await osascript('tell application "VoiceOver" to quit').catch(() => undefined);
    for (let attempt = 0; attempt < 20 && VoiceOver.isRunning(); attempt++) await delay(500);
    if (VoiceOver.isRunning()) throw new Error('VoiceOver 没有退出');
  }
}
