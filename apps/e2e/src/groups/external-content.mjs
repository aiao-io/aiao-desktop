import { expect } from 'playwright/test';

/** 地名搜索和 GitHub 授权由用户触发，说明页里必须列出对应主机。 */
const NAMED_HOSTS = ['nominatim.openstreetmap.org', 'github.com'];

/** 触发方式的两种取值：打开就请求，或用户操作后才请求。 */
const TRIGGERS = ['on-open', 'on-action'];

/**
 * 在页面里执行：这块内容里有没有会向外网取资源的东西——加载资源的元素、指向外网的地址、外网的背景图。
 * 说明页只该有文字；这是静态的结构检查，不看网络时序（桌面自己的天气请求要等本地库就绪后才发出，
 * 落在哪一刻不定，所以不拿「期间有没有外网请求」当判据）。
 */
function reachesOutside(root) {
  const elements = [root, ...root.querySelectorAll('*')];
  const remote = /(?:https?:)?\/\/[^\s'")]+/;
  const loaders = root.querySelectorAll('img, iframe, video, audio, source, object, embed, link, script');
  const addresses = elements.flatMap(element =>
    ['src', 'href', 'srcset', 'poster', 'data', 'style'].map(name => element.getAttribute(name) ?? '')
  );
  const backgrounds = elements.map(element => getComputedStyle(element).backgroundImage);
  return loaders.length > 0 || [...addresses, ...backgrounds].some(value => remote.test(value));
}

/**
 * 外网内容说明（ADESK-US-007）：「桌面帮助」里的 External Content 页列出清单里的每个外网主机，
 * Safari 直接加载原站，不再请求阅读代理；外网全拦截时说明页照样打得开。
 *
 * e2e 不 import web 的源码，所以不在这里写主机清单：主机列表从页面的行里读出来，
 * 数量对照页面容器的 `data-external-count`（它绑定的是源码里的清单条数），点名会发送搜索词的地名服务。
 * 依赖的页面钩子：
 * - 桌面帮助：`app-desktop-help` 里的「外部内容」按钮；
 * - 说明页：`[data-external-content]`（`data-external-count`）、`[data-external-host]`（`data-external-trigger`，
 *   行内 `b`、`[data-external-purpose]`、`[data-external-sends]`、`[data-external-apps]`）、`[data-external-notice]`；
 * - Safari：`.win[data-app="safari"]` 里的 `[data-url]`、`iframe.sf-frame`。
 * 外网请求由会话统一拦截，页面错误由运行器统一判定。
 */
export const externalContent = {
  name: 'external-content',
  description: '外网内容说明：桌面帮助逐项列出外网主机，Safari 直接访问网站，外网全拦截下说明页可达',
  keys: [
    'externalContent.pageListsEveryHost',
    'externalContent.reachableOffline',
    'safari.noReader',
    'safari.liveWebsite',
    'safari.formsWork',
    'safari.findScope',
    'safari.navigation',
    'safari.credentialless',
    'safari.isolationPreserved',
    'safari.noBrowserToolbar'
  ],
  async run(session) {
    const { page } = session;
    const { closeAll, shows } = session.helpers;
    await session.openDesktop();
    await closeAll();

    await page.getByRole('menubar').getByRole('menuitem', { name: 'Help', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Desktop Help', exact: true }).click();
    const help = page.getByRole('dialog', { name: 'Desktop Help', exact: true });
    await help.getByRole('button', { name: 'External Content', exact: true }).click();
    const content = help.locator('[data-external-content]');
    const visible = await shows(content);
    const rows =
      visible ?
        await content.locator('[data-external-host]').evaluateAll(nodes =>
          nodes.map(node => ({
            host: node.getAttribute('data-external-host') ?? '',
            label: node.querySelector('b')?.textContent?.trim() ?? '',
            trigger: node.getAttribute('data-external-trigger') ?? '',
            purpose: node.querySelector('[data-external-purpose]')?.textContent?.trim() ?? '',
            sends: node.querySelector('[data-external-sends]')?.textContent?.trim() ?? '',
            apps: node.querySelector('[data-external-apps]')?.textContent?.trim() ?? ''
          }))
        )
      : [];
    const notices = visible ? await content.locator('[data-external-notice]').allTextContents() : [];
    for (const host of ['api.anthropic.com', 'pub-f153483b54324e1690d86beab82831e2.r2.dev']) {
      await expect(content.locator(`[data-link-host="${host}"]`)).toContainText('Mica');
    }
    const declared = visible ? Number(await content.getAttribute('data-external-count')) : -1;
    const selfContained = visible && !(await content.evaluate(reachesOutside));

    const hosts = rows.map(row => row.host);
    const pageListsEveryHost =
      visible &&
      rows.length > 0 &&
      rows.length === declared &&
      new Set(hosts).size === hosts.length &&
      NAMED_HOSTS.every(host => hosts.includes(host)) &&
      !hosts.includes('r.jina.ai') &&
      rows.every(
        row => row.label === row.host && row.purpose && row.sends && row.apps && TRIGGERS.includes(row.trigger)
      ) &&
      notices.some(text => /\bIP\b/.test(text));
    const reachableOffline = visible && rows.length > 0 && selfContained;

    await help.getByRole('button', { name: 'Back to Help', exact: true }).click();
    await expect(content).toHaveCount(0);
    await help.getByRole('button', { name: 'Done', exact: true }).click();
    const safari = await verifySafari(session);
    return { externalContent: { pageListsEveryHost, reachableOffline }, safari };
  }
};

/** 在每个页面里执行：记下最近的鼠标与提交事件落在哪个元素、什么坐标，出错时用来看点击去了哪里。 */
function recordInput() {
  const trail = (window.__inputTrail = []);
  for (const type of ['mousedown', 'mouseup', 'click', 'submit'])
    addEventListener(
      type,
      ({ target, clientX, clientY }) => {
        const name = target.id ? `${target.tagName}#${target.id}` : target.tagName;
        trail.push(clientX === undefined ? `${type} ${name}` : `${type} ${name}@${clientX},${clientY}`);
        if (trail.length > 8) trail.shift();
      },
      true
    );
}

/** 取一项现场信息；页面没有回应时写明没取到，不再等，也不盖住原来的错误。 */
const glimpse = read =>
  Promise.race([
    read().catch(error => `没取到：${String(error.message).split('\n')[0]}`),
    new Promise(resolve => setTimeout(resolve, 3_000, '没取到：3 秒没有回应'))
  ]);

/**
 * 等鼠标真的能到网页里的这个元素。网页框刚移动过时，浏览器派发鼠标事件用的可能还是它的旧位置，事件会落到外层桌面的
 * iframe 元素上，网页里一个也收不到；Playwright 在网页里没收到事件时照样算点完，点击就无声地丢了。
 * 所以先移动鼠标，等元素自己收到移动事件再点。移动鼠标不会触发页面上的操作，点击仍然只有一次。
 */
async function pointerReaches(target) {
  await target.evaluate(element => {
    window.__pointerReached = false;
    element.addEventListener('mousemove', () => (window.__pointerReached = true), { once: true });
  });
  const reached = async () => {
    await target.hover();
    return target.evaluate(() => window.__pointerReached);
  };
  await expect.poll(reached, { message: '鼠标移动要能到网页里的按钮', timeout: 10_000 }).toBe(true);
}

/**
 * 点网页里的 Search，等带着搜索词的请求发出。等不到时在报错里写明现场：点击有没有完成、事件落在网页里还是外层桌面、
 * 按钮与 iframe 的位置、按钮中心最上面的元素、输入框的字、查找条与提示条在不在、网页框发过哪些导航（填的字丢了会提交成空的 `wd=`）。
 */
async function submitSearch(page, safari, query, navigations) {
  const frame = safari.locator('iframe.sf-frame');
  const content = frame.contentFrame();
  const button = content.getByRole('button', { name: 'Search', exact: true });
  const began = Date.now();
  let click = '一直没有完成';
  try {
    await pointerReaches(button);
    await Promise.all([
      page.waitForRequest(request => new URL(request.url()).searchParams.get('wd') === query),
      button.click().then(() => (click = `${Date.now() - began} 毫秒时完成`))
    ]);
  } catch (error) {
    const [buttonBox, frameBox, inside, outside, typed, bars] = await Promise.all([
      glimpse(() => button.boundingBox({ timeout: 2_000 })),
      glimpse(() => frame.boundingBox({ timeout: 2_000 })),
      glimpse(() => content.locator('html').evaluate(() => window.__inputTrail, null, { timeout: 2_000 })),
      glimpse(() => page.evaluate(() => window.__inputTrail)),
      glimpse(() => content.getByRole('textbox', { name: 'Search web' }).inputValue({ timeout: 2_000 })),
      glimpse(() =>
        page.evaluate(() => {
          const toast = document.querySelector('#toast');
          return {
            find: document.querySelectorAll('[data-sf-find]').length,
            toast: toast && {
              text: toast.textContent.trim(),
              class: toast.className,
              opacity: getComputedStyle(toast).opacity
            }
          };
        })
      )
    ]);
    const top =
      typeof buttonBox?.x === 'number' ?
        await glimpse(() =>
          page.evaluate(({ x, y, width, height }) => {
            const element = document.elementFromPoint(x + width / 2, y + height / 2);
            return element && `${element.tagName}#${element.id}.${element.className}`;
          }, buttonBox)
        )
      : null;
    const scene = {
      click,
      inside,
      outside,
      button: buttonBox,
      frame: frameBox,
      top,
      typed,
      bars,
      loaded: navigations.map(entry => entry.url)
    };
    error.message = `${error.message}；现场 ${JSON.stringify(scene)}`;
    throw error;
  }
}

async function verifySafari(session) {
  const { context, page } = session;
  const { win, closeAll, shows } = session.helpers;
  const first = 'https://www.baidu.com/';
  const second = 'https://news.example.test/story?from=safari';
  const navigations = [];
  const requests = [];
  context.on('request', request => requests.push(request.url()));
  await context.addCookies([{ name: 'existing-session', value: 'private', url: first }]);
  await context.route(
    url => ['www.baidu.com', 'news.example.test'].includes(url.hostname),
    async route => {
      const request = route.request();
      if (request.isNavigationRequest()) navigations.push({ url: request.url(), headers: await request.allHeaders() });
      await route.fulfill({
        contentType: 'text/html',
        body: '<h1>Live website</h1><form action="/s"><label>Search web<input name="wd"></label><button>Search</button></form>'
      });
    }
  );
  await context.addInitScript(recordInput);
  await page.evaluate(recordInput);
  await closeAll();
  await page.locator('#dock .di[data-app="safari"]').click();
  const safari = win('safari');
  const address = safari.locator('[data-url]');
  await expect(address).toBeVisible();
  const open = async url => {
    await address.fill(url);
    await address.press('Enter');
  };
  const find = safari.getByRole('textbox', { name: 'Find on page' });
  const showFind = async () => {
    await page.getByRole('menubar').getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Find…/ }).click();
    await expect(find).toBeFocused();
  };
  await showFind();
  await find.fill('Favourites');
  await expect(safari.locator('[data-page] mark')).toHaveText('Favourites');
  await expect(safari.locator('[data-sf-findcount]')).toHaveText('1 of 1');
  await find.fill('absent-query-89268');
  await expect(safari.locator('[data-page] mark')).toHaveCount(0);
  await find.press('Escape');
  await expect(find).toHaveCount(0);
  const pagesBefore = context.pages().length;
  await open(first);
  const result = {
    noReader: (await safari.locator('[data-reader], [data-reader-disclosure], .rdr').count()) === 0,
    liveWebsite: false,
    formsWork: false,
    findScope: false,
    navigation: false,
    credentialless: false,
    isolationPreserved: await page.evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'),
    noBrowserToolbar: false
  };
  const frame = safari.locator('iframe.sf-frame');
  if (!(await shows(frame))) return result;
  const content = frame.contentFrame();
  await content.getByRole('heading', { name: 'Live website' }).waitFor();
  result.liveWebsite = (await frame.getAttribute('src')) === first && context.pages().length === pagesBefore;
  result.credentialless = (await frame.getAttribute('credentialless')) !== null && !navigations[0].headers.cookie;
  await showFind();
  await find.fill('Live website');
  await expect(page.locator('#toast')).toHaveText('Find works on the Start Page and local pages only.');
  await expect(safari.locator('[data-page] mark')).toHaveCount(0);
  await find.press('Escape');
  /* 查找条在页面上方占一行：它收起前点表单，网页随布局上移，点击会落到按钮下方的空白处。 */
  await expect(find).toHaveCount(0);
  result.findScope = true;
  await content.getByRole('textbox', { name: 'Search web' }).fill('aiao desktop');
  await submitSearch(page, safari, 'aiao desktop', navigations);
  await content.getByRole('heading', { name: 'Live website' }).waitFor();
  result.formsWork = navigations.some(entry => new URL(entry.url).searchParams.get('wd') === 'aiao desktop');
  await open(second);
  await content.getByRole('heading', { name: 'Live website' }).waitFor();
  await Promise.all([page.waitForRequest(first), safari.locator('[data-back]').click()]);
  const back = (await frame.getAttribute('src')) === first;
  await Promise.all([page.waitForRequest(second), safari.locator('[data-fwd]').click()]);
  const forward = (await frame.getAttribute('src')) === second;
  const beforeReload = navigations.filter(entry => entry.url === second).length;
  const reloaded = page.waitForRequest(second);
  await safari.locator('[data-reload]').click();
  await reloaded;
  await content.getByRole('heading', { name: 'Live website' }).waitFor();
  result.navigation = back && forward && navigations.filter(entry => entry.url === second).length > beforeReload;
  if (!result.navigation) console.error({ back, forward, beforeReload, urls: navigations.map(entry => entry.url) });
  const browserToolbar = safari
    .locator('.sf-web-actions')
    .or(safari.getByRole('link', { name: 'Open in Browser', exact: true }));
  result.noBrowserToolbar = (await browserToolbar.count()) === 0;
  result.noReader &&= !requests.some(url => new URL(url).hostname === 'r.jina.ai');
  return result;
}
