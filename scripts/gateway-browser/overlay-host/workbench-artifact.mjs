import { existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

export const VSCODE = 'https://vscode.aiao.io';

/**
 * aiao-vscode 正式构建的 `dist/browser`。aiao-vscode 在独立仓库 aiao-io/aiao-vscode，必须用 `AIAO_VSCODE_DIST` 指向构建好的产物。
 *
 * @param env 读取 `AIAO_VSCODE_DIST` 的环境变量表
 * @throws 未设置变量或目录里没有 `index.html` 时
 */
export function workbenchDist(env = process.env) {
  if (!env.AIAO_VSCODE_DIST)
    throw new Error(
      '需要 aiao-vscode 的构建产物：设置 AIAO_VSCODE_DIST=<aiao-io/aiao-vscode 检出>/apps/aiao-vscode/dist/browser'
    );
  const dist = resolve(env.AIAO_VSCODE_DIST);
  if (!existsSync(join(dist, 'index.html')))
    throw new Error(`AIAO_VSCODE_DIST=${env.AIAO_VSCODE_DIST} 里没有 index.html，不是 aiao-vscode 的 dist/browser`);
  return dist;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
};

/** 本地构建产物顶替 vscode.aiao.io；响应头与 Pages 的 _headers 一致（跨源隔离 + CORP）。 */
function serveLocalVscode(vscodeDist, route) {
  const request = route.request();
  const pathname = decodeURIComponent(new URL(request.url()).pathname);
  const candidate = normalize(join(vscodeDist, pathname.endsWith('/') ? `${pathname}index.html` : pathname));
  const found = candidate.startsWith(`${vscodeDist}/`) && existsSync(candidate) && statSync(candidate).isFile();
  if (!found && request.resourceType() !== 'document') return route.fulfill({ status: 404 });
  const file = found ? candidate : join(vscodeDist, 'index.html');
  const shared = /^\/(browser-workbench-assets|sqlite-wasm)\//.test(pathname);
  return route.fulfill({
    path: file,
    headers: {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...(shared ? { 'Access-Control-Allow-Origin': '*' } : {})
    }
  });
}

/**
 * 顶替 vscode.aiao.io 的 Playwright 路由处理器。取处理器时就校验 `AIAO_VSCODE_DIST`，缺产物在用例开头报错，
 * 而不是等到第一个请求进路由回调。
 *
 * @param env 读取 `AIAO_VSCODE_DIST` 的环境变量表
 */
export function localVscodeRoute(env = process.env) {
  const vscodeDist = workbenchDist(env);
  return route => serveLocalVscode(vscodeDist, route);
}
