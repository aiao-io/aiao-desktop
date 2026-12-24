import { execFile, execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
/** 一次按键之后，播报静默多久算说完；以及最多等多久。 */
const QUIET_SECONDS = 0.9;
const LISTEN_SECONDS = 8;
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
const MODIFIERS = Object.freeze({ Shift: 'shift down', Meta: 'command down', Control: 'control down', Alt: 'option down' });

async function osascript(script, { language, timeout = 20_000 } = {}) {
  const { stdout } = await run('/usr/bin/osascript', [...(language ? ['-l', language] : []), '-e', script], { timeout });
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
 * 发一次输入，再把 VoiceOver 随后播报的短语按先后记下来，直到静默。与输入前相同的短语也算（`last phrase` 只给内容，
 * 分不出「又说了一遍」），这时返回空数组，由调用方按没有新播报处理。
 */
const listenScript = statement => `
set spoken to ""
tell application "VoiceOver" to set previous to content of last phrase
tell application "System Events" to ${statement}
set quietSince to current date
set quietFor to 0
set elapsed to 0
repeat while elapsed < ${LISTEN_SECONDS} and quietFor < ${QUIET_SECONDS}
  delay 0.05
  set elapsed to elapsed + 0.05
  set quietFor to quietFor + 0.05
  tell application "VoiceOver" to set phrase to content of last phrase
  if phrase is not equal to previous then
    set spoken to spoken & phrase & (character id 30)
    set previous to phrase
    set quietFor to 0
  end if
end repeat
return spoken`;

const phrasesOf = output =>
  output
    .split(SEPARATOR)
    .map(phrase => phrase.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** 真实的 VoiceOver：启动、按键、逐条取回播报。只在 macOS 上可用，调用方负责先开启「允许用 AppleScript 控制」。 */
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
      if (await this.lastPhrase().then(() => true, () => false)) return;
      await delay(1_000);
    }
    throw new Error('VoiceOver 启动后 60 秒内没有响应 AppleScript');
  }

  lastPhrase() {
    return osascript('tell application "VoiceOver" to return content of last phrase');
  }

  /** VoiceOver 光标所在项的文字：核对它跟上了键盘焦点。 */
  itemText() {
    return osascript('tell application "VoiceOver" to return text under cursor of vo cursor');
  }

  async press(combination) {
    return phrasesOf(await osascript(listenScript(keyStatement(combination))));
  }

  async type(text) {
    if (!/^[\w ]+$/.test(text)) throw new Error('只支持字母、数字与空格');
    return phrasesOf(await osascript(listenScript(`keystroke "${text}"`)));
  }

  async stop() {
    await osascript('tell application "VoiceOver" to quit').catch(() => undefined);
    for (let attempt = 0; attempt < 20 && VoiceOver.isRunning(); attempt++) await delay(500);
    if (VoiceOver.isRunning()) throw new Error('VoiceOver 没有退出');
  }
}
