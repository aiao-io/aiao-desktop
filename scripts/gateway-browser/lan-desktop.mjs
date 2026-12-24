import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright/test';
import { contentTypes, outputRoot } from '../../apps/e2e/src/desktop-server.mjs';
import { desktopHeaders } from '../../apps/e2e/src/fixtures/artifact-server.mjs';
import { createHelpers } from '../../apps/e2e/src/harness/helpers.mjs';
import { DESKTOP, pinHash } from './lan-support.mjs';

/** 桌面正式构建顶替 desktop.aiao.io；响应头与 artifact server / 生产 _headers 一致。 */
export function serveDesktopDist(route) {
  const request = route.request();
  const pathname = decodeURIComponent(new URL(request.url()).pathname);
  const candidate = normalize(join(outputRoot, pathname.endsWith('/') ? `${pathname}index.html` : pathname));
  const found = candidate.startsWith(`${outputRoot}/`) && existsSync(candidate) && statSync(candidate).isFile();
  if (!found && request.resourceType() !== 'document') return route.fulfill({ status: 404 });
  const file = found ? candidate : join(outputRoot, 'index.html');
  return route.fulfill({
    path: file,
    headers: {
      'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      ...desktopHeaders
    }
  });
}

/**
 * A 机的受验桌面：以生产来源打开本机的正式构建，只钉住 B 机这一张证书，除桌面与网关外的请求一律拦下。
 *
 * 公共 https 页面访问局域网受本地网络访问（LNA）检查约束：真实用户会看到一次性授权提示，
 * 无头环境没有提示，用特性开关放行（见 requirements/plans/lan-acceptance-kit.md）。
 */
export async function openLanDesktop({ gatewayUrl, certPath }) {
  const browser = await chromium.launch({
    args: [
      '--disable-gpu',
      `--ignore-certificate-errors-spki-list=${pinHash(certPath)}`,
      '--disable-features=LocalNetworkAccessChecks'
    ]
  });
  const page = await browser.newPage({
    locale: 'en-US',
    serviceWorkers: 'block',
    viewport: { width: 1440, height: 900 }
  });
  /* Playwright 路由按注册逆序匹配：过滤器先注册，桌面的顶替路由后注册才能拿到请求。 */
  await page.route('**/*', route =>
    [DESKTOP, gatewayUrl].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort()
  );
  await page.route(`${DESKTOP}/**`, serveDesktopDist);
  return { browser, page, ...createHelpers(page) };
}
