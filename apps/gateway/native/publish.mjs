import { execFileSync } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { bucket, digest, installer, origin, output, targets, version } from './release.mjs';

export async function artifacts(directory) {
  const files = [];
  let sums = '';
  for (const name of [...Object.keys(targets).map(installer), 'SHA256SUMS']) {
    const path = join(directory, name);
    const { size } = await stat(path);
    const hash = await digest(createReadStream(path));
    if (name === 'SHA256SUMS') {
      if ((await readFile(path, 'utf8')) !== sums) throw new Error('安装包校验失败，请重新构建。');
    } else {
      sums += `${hash}  ${name}\n`;
    }
    const key = `v${version}/${name}`;
    files.push({ name, path, size, hash, key, url: `${origin}/${key}` });
  }
  return files;
}

export async function matches(file, get = fetch, partSize = 8 * 1024 * 1024) {
  const failure = `R2 下载校验失败或版本已被使用，拒绝覆盖：${file.url}`;
  const ranged = file.size > partSize;
  async function read(start) {
    const end = Math.min(start + partSize, file.size) - 1;
    const response = await get(file.url, {
      redirect: 'error',
      signal: AbortSignal.timeout(300000),
      headers: ranged ? { Range: `bytes=${start}-${end}` } : {}
    });
    if (!start && response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    const valid =
      ranged ?
        response.status === 206 && response.headers.get('content-range') === `bytes ${start}-${end}/${file.size}`
      : response.status === 200;
    if (!valid || Number(response.headers.get('content-length')) !== end - start + 1) {
      await response.body?.cancel();
      throw new Error(failure);
    }
    return response.bytes();
  }
  // 大 DMG 逐批回读，超时按段计算。只允许首段 404 触发上传，整包摘要仍按字节顺序核对。
  const first = await read(0);
  if (!first) return false;
  async function* chunks() {
    yield first;
    for (let start = partSize; start < file.size;) {
      const batch = [];
      for (let i = 0; i < 4 && start < file.size; i++, start += partSize) batch.push(read(start));
      yield* await Promise.all(batch);
    }
  }
  if ((await digest(chunks())) !== file.hash) throw new Error(failure);
  return true;
}

async function upload(file) {
  if (await matches(file)) return;
  execFileSync(
    'wrangler',
    [
      'r2',
      'object',
      'put',
      `${bucket}/${file.key}`,
      '--remote',
      '--file',
      file.path,
      '--content-type',
      file.name.endsWith('.dmg') ? 'application/x-apple-diskimage' : 'text/plain',
      '--content-disposition',
      `attachment; filename="${file.name}"`
    ],
    { stdio: 'inherit' }
  );
  if (!(await matches(file))) throw new Error(`上传后无法下载：${file.url}`);
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--dry-run')) throw new Error('仅支持 --dry-run');
  for (const file of await artifacts(output)) {
    if (!args.includes('--dry-run')) await upload(file);
    console.log(file.hash, file.url);
  }
}
