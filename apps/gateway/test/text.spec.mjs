import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { en } from '../native/ui/en.js';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const chinese = /\p{Script=Han}/u;
/** 暂停了的 Claude 编码（ADESK-US-226）只有中文，恢复时再补。 */
const coding = /Claude|Console|API Key|Base URL|模型|额度|认证|Git 项目/u;

/** 源码里带中文的字符串，去掉注释；`${}` 换成 {0}、{1}，写死的上限换成数字。都写在一行里，逐行找。 */
function sentences(source, limits) {
  const found = [];
  for (const line of source.replace(/\/\*.*?\*\/|^\s*\/\/[^\n]*/gmsu, '').split('\n'))
    for (const [, single, template] of line.matchAll(/'([^']*)'|`([^`]*)`/gu)) {
      let index = 0;
      const inner = [];
      const text = template?.replace(/\$\{(.*?)\}(?!\))/gu, (_, value) => {
        inner.push(value);
        return limits[value] ?? `{${index++}}`;
      });
      found.push(text ?? single, ...inner.flatMap(value => sentences(value, limits)));
    }
  return found.filter(text => chinese.test(text) && !coding.test(text));
}

test('Mica 的界面、宿主和服务里，每句中文都有英文，占位对得上', async () => {
  const [settings, folders, native, lan, external] = await Promise.all(
    ['settings', 'folders', 'native', 'lan', 'external'].map(name => read(`src/${name}.mts`))
  );
  const limits = Object.fromEntries(
    [...(settings + folders).matchAll(/const (MAX_\w+) = (\d+)/gu)].map(([, name, value]) => [name, value])
  );
  assert.deepEqual(limits, { MAX_APPS: '64', MAX_FOLDERS: '32' });
  const scripts = await Promise.all(
    ['app', 'bridge', 'drop', 'external', 'folders', 'lan', 'pairing', 'terminal', 'webdav', 'windows'].map(name =>
      read(`native/ui/${name}.js`)
    )
  );
  const rust = await Promise.all(['main', 'runtime'].map(name => read(`native/src-tauri/src/${name}.rs`)));
  const used = [...scripts, folders, native, lan, external].flatMap(source => sentences(source, limits));
  /* 菜单栏的两种语言都在 main.rs 里，不经过这份对照表。 */
  const host = rust
    .flatMap(source => [...source.split('#[cfg(test)]')[0].matchAll(/"([^"\n]*。)"/gu)].map(([, text]) => text))
    .filter(text => !coding.test(text));
  assert.ok(used.length > 80 && host.length > 10);
  assert.deepEqual(
    [...used, ...host].filter(text => !Object.hasOwn(en, text)),
    []
  );
  const page = (await read('native/ui/index.html')).replace(/\s+/gu, ' ');
  const known = text => used.includes(text) || host.includes(text) || page.includes(text);
  assert.deepEqual(
    Object.keys(en).filter(text => chinese.test(text) && !coding.test(text) && !known(text)),
    [],
    '对照表里多出来的'
  );
  const slots = text => (text.match(/\{\d\}/gu) ?? []).sort();
  for (const [zh, text] of Object.entries(en)) {
    assert.deepEqual(slots(text), slots(zh), zh);
    assert.doesNotMatch(text, chinese);
  }
});
