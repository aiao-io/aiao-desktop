import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { artifacts, matches } from '../native/publish.mjs';
import { digest, installer, origin, version } from '../native/release.mjs';

test('R2 只发布两个已校验的 DMG 与校验表；远端同版本内容不同或不可读时拒绝覆盖', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'gateway-publish-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let sums = '';
  for (const arch of ['arm64', 'x64']) {
    const name = installer(arch);
    await writeFile(join(directory, name), arch);
    sums += `${await digest([arch])}  ${name}\n`;
  }
  await writeFile(join(directory, 'SHA256SUMS'), sums);
  await writeFile(join(directory, 'private.env'), 'fixture');
  const files = await artifacts(directory);
  assert.deepEqual(
    files.map(file => file.name),
    [installer('arm64'), installer('x64'), 'SHA256SUMS']
  );
  const [file] = files;
  assert.equal(file.url, `${origin}/v${version}/${installer('arm64')}`);
  const get =
    (text, status = 200) =>
    async () =>
      new Response(text, { status, headers: { 'Content-Length': String(text.length) } });
  assert.equal(await matches(file, get('arm64')), true);
  assert.equal(await matches(file, get('', 404)), false);
  await assert.rejects(matches(file, get('', 403)), /拒绝覆盖/u);
  await assert.rejects(matches(file, get('arm63')), /拒绝覆盖/u);
  await writeFile(file.path, 'changed');
  await assert.rejects(artifacts(directory), /校验失败/u);
});

test('大安装包分段回读按位置计算完整摘要，任一段缺失、内容或范围不符都拒绝覆盖', async () => {
  const body = 'apple-silicon';
  const file = { url: `${origin}/test.dmg`, hash: await digest([body]), size: body.length };
  const read =
    (bad = '') =>
    async (url, { headers }) => {
      assert.equal(url, file.url);
      const [start, end] = headers.Range.slice(6).split('-').map(Number);
      if (bad === 'absent' || (bad === 'missing' && start > 0)) return new Response(null, { status: 404 });
      const chunk = body.slice(start, end + 1);
      return new Response(bad === 'modified' && start ? chunk.toUpperCase() : chunk, {
        status: 206,
        headers: {
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${start}-${end}/${bad === 'range' && start ? 99 : body.length}`
        }
      });
    };
  assert.ok(await matches(file, read(), 3));
  assert.equal(await matches(file, read('absent'), 3), false);
  for (const bad of ['missing', 'modified', 'range']) await assert.rejects(matches(file, read(bad), 3), /拒绝覆盖/u);
});
