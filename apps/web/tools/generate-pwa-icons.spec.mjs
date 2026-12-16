import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import sharp from 'sharp';
import { ICONS, diffPwaIcons, writePwaIcons } from './generate-pwa-icons.mjs';

const svg = color =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="${color}"/></svg>`
  );

test('按图标表从 SVG 生成全部尺寸', async t => {
  const out = await mkdtemp(join(tmpdir(), 'pwa-icons-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  await writePwaIcons(svg('#123456'), out);
  for (const { name, size } of ICONS) {
    const { width, height } = await sharp(join(out, name)).metadata();
    assert.deepEqual([width, height], [size, size], name);
  }
});

test('只比较解码后的像素：同一 SVG 重新生成算一致，SVG 改了没重新生成算不一致', async t => {
  const committed = await mkdtemp(join(tmpdir(), 'pwa-icons-committed-'));
  const fresh = await mkdtemp(join(tmpdir(), 'pwa-icons-fresh-'));
  t.after(() => Promise.all([committed, fresh].map(dir => rm(dir, { recursive: true, force: true }))));
  await writePwaIcons(svg('#123456'), committed);
  await writePwaIcons(svg('#123456'), fresh);
  assert.deepEqual(await diffPwaIcons(committed, fresh), []);
  await writePwaIcons(svg('#abcdef'), fresh);
  assert.deepEqual(
    await diffPwaIcons(committed, fresh),
    ICONS.map(icon => icon.name)
  );
  await writeFile(join(fresh, ICONS[0].name), 'not an image');
  await assert.rejects(diffPwaIcons(committed, fresh));
});
