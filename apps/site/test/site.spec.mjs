import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { deployConfig } from '../../../scripts/deploy/config.mjs';

const site = path.resolve(import.meta.dirname, '..');
const read = relative => readFile(path.join(site, relative), 'utf8');
const values = (html, attribute) =>
  [...html.matchAll(new RegExp(`\\s${attribute}="([^"]*)"`, 'g'))].map(match => match[1]);

const desktop = `https://${deployConfig.customDomains[0]}/`;
const pages = await Promise.all(['index.html', '404.html'].map(async name => [name, await read(`public/${name}`)]));
const [, home] = pages[0];

test('每个「进入桌面」都指向桌面的正式地址', () => {
  const links = [...home.matchAll(/<a\s[^>]*href="([^"]*)"[^>]*>\s*进入桌面\s*<\/a>/g)].map(match => match[1]);
  assert.ok(links.length >= 2);
  assert.deepEqual([...new Set(links)], [desktop]);
});

test('介绍页不占用桌面的地址：用户的文件按那个地址保存在浏览器里（D-42）', async () => {
  const config = (await read('wrangler.jsonc')).replace(/^\s*\/\/.*$/gm, '');
  for (const domain of deployConfig.customDomains) assert.ok(!config.includes(domain), domain);
  assert.notEqual(JSON.parse(config).name, deployConfig.projectName);
});

test('页内锚点、样式和图片都存在，图片写明尺寸和替代文字', async () => {
  for (const [name, html] of pages) {
    const ids = values(html, 'id');
    assert.equal(new Set(ids).size, ids.length, `${name}：id 重复`);
    for (const target of [...values(html, 'href'), ...values(html, 'src')]) {
      if (target.startsWith('#')) assert.ok(ids.includes(target.slice(1)), `${name}：${target}`);
      else if (target.startsWith('/') && target !== '/') await access(path.join(site, 'public', target));
    }
    for (const image of html.match(/<img\s[^>]*>/g) ?? []) {
      for (const attribute of ['alt', 'height', 'width']) assert.equal(values(image, attribute).length, 1, image);
    }
  }
});

test('页面没有脚本、内联样式和外部资源，与响应头里的内容安全策略一致', async () => {
  const css = await read('public/style.css');
  assert.match(
    await read('public/_headers'),
    /Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'/
  );
  for (const [name, html] of pages) {
    assert.doesNotMatch(html, /<script|<style|\sstyle="|\son[a-z]+="/, name);
    for (const source of values(html, 'src')) assert.match(source, /^\//, name);
  }
  for (const [, source] of css.matchAll(/url\(['"]?([^'")]+)/g)) await access(path.join(site, 'public', source));
});
