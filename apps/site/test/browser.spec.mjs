// 介绍页的浏览器检查：不起服务器，用请求拦截按 `_headers` 托管 public/，桌面用替身页面，外网请求一律算失败。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { deployConfig } from '../../../scripts/deploy/config.mjs';

const root = path.resolve(import.meta.dirname, '../public');
const origin = 'https://site.test';
const desktop = `https://${deployConfig.customDomains[0]}/`;
const types = { '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const headers = Object.fromEntries(
  [...(await readFile(path.join(root, '_headers'), 'utf8')).matchAll(/^ {2}([\w-]+): (.*)$/gm)].map(match => [
    match[1],
    match[2]
  ])
);

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

/** 打开首页；`problems` 收集控制台错误（含内容安全策略拦截）、页面错误和意外的外网请求。 */
async function open(t, viewport) {
  const context = await browser.newContext({ viewport, reducedMotion: 'reduce' });
  t.after(() => context.close());
  const problems = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.href === desktop) return route.fulfill({ contentType: 'text/html', body: '<title>desktop</title>' });
    if (url.origin !== origin) {
      problems.push(`外网请求 ${url.href}`);
      return route.abort();
    }
    const file = path.join(root, url.pathname === '/' ? 'index.html' : url.pathname);
    return route.fulfill({
      body: await readFile(file),
      headers: { ...headers, 'Content-Type': types[path.extname(file)] }
    });
  });
  const page = await context.newPage();
  page.on('console', message => message.type() === 'error' && problems.push(message.text()));
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(origin);
  return { page, problems };
}

for (const [name, viewport] of Object.entries({
  电脑: { width: 1440, height: 900 },
  平板: { width: 820, height: 1180 },
  手机: { width: 360, height: 740 }
})) {
  test(`${name}宽度：图片都能显示，不横向滚动，没有错误`, async t => {
    const { page, problems } = await open(t, viewport);
    for (const image of await page.locator('img').all()) {
      await image.scrollIntoViewIfNeeded();
      await image.evaluate(element => element.decode());
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(problems, []);
  });
}

test('首屏不用滚动就能看到「进入桌面」，点击后打开桌面', async t => {
  const { page } = await open(t, { width: 1280, height: 720 });
  const enter = page.locator('.intro').getByRole('link', { name: '进入桌面' });
  const box = await enter.boundingBox();
  assert.ok(box.y + box.height <= 720);
  await enter.click();
  await page.waitForURL(desktop);
  assert.equal(await page.title(), 'desktop');
});

test('只用键盘也能切换功能截图、展开常见问题', async t => {
  const { page } = await open(t, { width: 1280, height: 800 });
  const visible = () =>
    page
      .locator('.screens img')
      .evaluateAll(images =>
        images.filter(image => getComputedStyle(image).visibility === 'visible').map(image => image.className)
      );
  await page.getByRole('radio', { name: /整理文件/ }).focus();
  assert.deepEqual(await visible(), ['files']);
  for (const expected of ['terminal', 'code', 'apps']) {
    await page.keyboard.press('ArrowDown');
    assert.deepEqual(await visible(), [expected]);
  }
  const question = page.locator('summary').first();
  await question.focus();
  await page.keyboard.press('Enter');
  assert.ok(await page.locator('details').first().locator('p').isVisible());
});
