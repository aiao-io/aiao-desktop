import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * aiao-vscode（Aiao Code）正式构建的 `dist/browser` 目录。aiao-vscode 在独立仓库 aiao-io/aiao-vscode，
 * 本仓库不含它的源码与产物：调用方必须用 `AIAO_VSCODE_DIST` 指向一份构建好的产物（CI 的 e2e job 现检出现构建）。
 *
 * @param env 读取 `AIAO_VSCODE_DIST` 的环境变量表
 * @returns 产物目录的绝对路径
 * @throws 未设置变量或目录里没有 `index.html` 时
 */
export function aiaoVscodeDist(env = process.env) {
  const configured = env.AIAO_VSCODE_DIST;
  if (!configured)
    throw new Error(
      '需要 aiao-vscode 的构建产物：设置 AIAO_VSCODE_DIST=<aiao-io/aiao-vscode 检出>/apps/aiao-vscode/dist/browser（先 pnpm nx build aiao-vscode）'
    );
  const dist = resolve(configured);
  if (!existsSync(join(dist, 'index.html')))
    throw new Error(`AIAO_VSCODE_DIST=${configured} 里没有 index.html，不是 aiao-vscode 的 dist/browser`);
  return dist;
}
