import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';

/** PWA 图标表：文件名、边长与编码。源文件是同目录的 `desktop.svg`。 */
export const ICONS = Object.freeze([
  { name: 'icon-192.webp', size: 192, format: 'webp' },
  { name: 'icon-512.webp', size: 512, format: 'webp' },
  { name: 'icon-maskable-512.webp', size: 512, format: 'webp' },
  { name: 'apple-touch-icon.png', size: 180, format: 'png' }
]);

/** 从 SVG 生成图标表里的全部文件到 `outDir`。 */
export async function writePwaIcons(source, outDir) {
  for (const { name, size, format } of ICONS) {
    const resized = sharp(source).resize(size, size);
    const encoded = format === 'webp' ? resized.webp({ lossless: true, effort: 6 }) : resized.png();
    await encoded.toFile(join(outDir, name));
  }
}

async function pixels(file) {
  // 读成字节再解码：按文件名交给 sharp 时 libvips 会缓存同一路径的解码结果，读不到刚改写的文件。
  const { data, info } = await sharp(await readFile(file))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * 两个目录里同名图标解码后像素不同的文件名。只比像素、不比字节：编码器版本不同时压缩结果会变，画面不变。
 *
 * @throws 任一文件不是能解码的图片时
 */
export async function diffPwaIcons(committedDir, freshDir) {
  const changed = [];
  for (const { name } of ICONS) {
    const [a, b] = await Promise.all([pixels(join(committedDir, name)), pixels(join(freshDir, name))]);
    if (a.width !== b.width || a.height !== b.height || !a.data.equals(b.data)) changed.push(name);
  }
  return changed;
}

// 用法：node generate-pwa-icons.mjs        重新生成并写回 public/icons
//       node generate-pwa-icons.mjs --check 只核对已签入的图标与 desktop.svg 的渲染结果一致
if (import.meta.main) {
  const icons = resolve(import.meta.dirname, '../public/icons');
  const source = await readFile(join(icons, 'desktop.svg'));
  if (process.argv.includes('--check')) {
    const fresh = await mkdtemp(join(tmpdir(), 'aiao-pwa-icons-'));
    try {
      await writePwaIcons(source, fresh);
      const changed = await diffPwaIcons(icons, fresh);
      if (changed.length) {
        process.stderr.write(
          `❌ 这些 PWA 图标与 desktop.svg 不一致，运行 pnpm nx run aiao-desktop-web:pwa-icons 重新生成：${changed.join('、')}\n`
        );
        process.exitCode = 1;
      } else process.stdout.write(`✅ ${ICONS.length} 个 PWA 图标与 desktop.svg 一致\n`);
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  } else await writePwaIcons(source, icons);
}
