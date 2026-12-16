import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const indexName = 'index.html';
const chunkName = /^chunk-[A-Za-z0-9_-]+\.js$/u;
const starterName = /^initial-workspace\/volume-([a-f0-9]{64})\.bin\.gz$/u;
const maxStarterBytes = 8 * 1024 * 1024;

// 注释分支排在 script 之前：匹配器从左到右扫描，注释被整体消费，
// 注释里的假 <script> 标签不会落在第二次匹配里，无需事后剥离。
const scriptClaim = /<!--[\s\S]*?-->|<script\b(?=[^>]*\stype="module")(?=[^>]*\ssrc="(main-[A-Z0-9]+\.js)")[^>]*>/gu;

function indexReferences(index) {
  const html = index.toString('utf8');
  const entries = [...html.matchAll(scriptClaim)].filter(match => !match[0].startsWith('<!--'));
  const styles = [
    ...html.matchAll(/<link\b(?=[^>]*\srel="stylesheet")(?=[^>]*\shref="(styles-[A-Z0-9]+\.css)")[^>]*>/gu)
  ];
  if (entries.length !== 1 || styles.length !== 1) return null;
  return { entry: entries[0][1], stylesheet: styles[0][1] };
}

function matchAsset(packed, { maxBytes, matches }) {
  if (matches(packed)) return { decoded: packed, encoding: 'identity' };
  let decoded;
  try {
    decoded = brotliDecompressSync(packed, { maxOutputLength: maxBytes });
  } catch {
    return null;
  }
  return matches(decoded) ? { decoded, encoding: 'br' } : null;
}

/**
 * Cargo build 目录里本 crate 每个构建单元的目录。两种布局都认：
 * - Cargo 新的 build-dir 布局（1.100 起默认）：`<包名>/<构建单元哈希>/out`。run 49353668359 的 Windows 候选
 *   下没有任何 `<包名>-<哈希>` 目录；
 * - 此前的布局：`<包名>-<哈希>/out`。
 */
function buildUnits(cargoBuild) {
  const entries = readdirSync(cargoBuild, { withFileTypes: true }).filter(entry => entry.isDirectory());
  const legacy = entries.filter(entry => entry.name.startsWith('aiao-desktop-')).map(entry => entry.name);
  const current =
    entries.some(entry => entry.name === 'aiao-desktop') ?
      readdirSync(join(cargoBuild, 'aiao-desktop'), { withFileTypes: true })
        .filter(entry => entry.isDirectory())
        .map(entry => join('aiao-desktop', entry.name))
    : [];
  return { units: [...legacy, ...current], names: entries.map(entry => entry.name) };
}

/** 本 crate 的 tauri-codegen 资产：`<构建单元>/out/tauri-codegen-assets/<摘要>.<扩展名>`，逐层 readdir 列出。 */
function codegenAssets(cargoBuild, type) {
  const { units, names } = buildUnits(cargoBuild);
  const assetDirs = units
    .map(unit => join(unit, 'out', 'tauri-codegen-assets'))
    .filter(dir => existsSync(join(cargoBuild, dir)));
  const paths = assetDirs.flatMap(dir =>
    readdirSync(join(cargoBuild, dir), { withFileTypes: true })
      .filter(entry => entry.isFile() && entry.name.endsWith(`.${type}`))
      .map(entry => join(dir, entry.name))
  );
  return { paths, units: units.length, assetDirs: assetDirs.length, names };
}

function candidates(cargoBuild, spec) {
  const type = spec.name.split('.').at(-1);
  const { paths, units, assetDirs, names } = codegenAssets(cargoBuild, type);
  const unique = new Map();
  const misses = [];
  for (const path of paths) {
    const packed = readFileSync(join(cargoBuild, path));
    const match = matchAsset(packed, spec);
    if (match) unique.set(sha256(packed), { packed, ...match });
    else if (spec.describe) misses.push(`${path}: ${describeMiss(packed, spec)}`);
  }
  if (unique.size === 0)
    throw new assert.AssertionError({
      message: [
        `${spec.name}: no matching Web asset in the Cargo build directory（扫描 ${paths.length} 个 .${type}（构建单元目录 ${units} 个，其中带 out/tauri-codegen-assets 的 ${assetDirs} 个；Cargo build 目录下的条目：${names.slice(0, 20).join('、') || '无'}））`,
        ...(spec.expected ? [`期望 ${spec.expected}`] : []),
        ...misses.slice(0, 10)
      ].join('\n  ')
    });
  return unique;
}

/** 对不上的候选解出了什么：原样或 brotli 解压后交给 `spec.describe`，解不开就说明原因。 */
function describeMiss(packed, spec) {
  let decoded;
  try {
    decoded = brotliDecompressSync(packed, { maxOutputLength: spec.maxBytes });
  } catch (error) {
    if (spec.describe(packed) !== null) return `原样：${spec.describe(packed)}`;
    return `brotli 解不开（${error.code ?? error.message}），${packed.length} 字节`;
  }
  return `brotli 解压 ${decoded.length} 字节：${spec.describe(decoded) ?? '没有唯一的入口脚本与样式表引用'}`;
}

function describeLinkedAsset(binary, candidates, label) {
  const matches = [...candidates].filter(([, { packed }]) => binary.includes(packed));
  assert.equal(matches.length, 1, `${label}: expected one matching linked asset, got ${matches.length}.`);
  const [[packedSha256, { packed, decoded, encoding }]] = matches;
  return {
    decodedSha256: sha256(decoded),
    decodedBytes: decoded.length,
    packedSha256,
    packedBytes: packed.length,
    encoding
  };
}

function verifyStarterArchive(name, bytes) {
  const starter = starterName.exec(name);
  if (!starter) return;
  let volume;
  try {
    volume = gunzipSync(bytes, { maxOutputLength: maxStarterBytes });
  } catch {
    throw new Error('The initial workspace archive gzip is invalid or exceeds the supported size.');
  }
  assert.equal(sha256(volume), starter[1], 'The initial workspace archive digest does not match its path.');
}

function buildAdditionalAssets(web, names, cargoBuild) {
  const unique = new Set(names);
  assert(
    unique.size === names.length && names.every(name => chunkName.test(name) || starterName.test(name)),
    'Invalid or duplicate Web asset name.'
  );
  return new Map(
    names.map(name => {
      const bytes = readFileSync(join(web, name));
      verifyStarterArchive(name, bytes);
      return [name, { digest: sha256(bytes), candidates: exactAsset(cargoBuild, name, bytes) }];
    })
  );
}

function exactAsset(cargoBuild, name, bytes) {
  assert(bytes.length > 0, `${name}: empty Web asset.`);
  return candidates(cargoBuild, { name, maxBytes: bytes.length, matches: value => value.equals(bytes) });
}

export function verifyEmbeddedWeb(web, cargoBuild, binaries, assetNames = []) {
  assert(binaries.length > 0, 'At least one native executable is required.');
  const index = readFileSync(join(web, indexName));
  const refs = indexReferences(index);
  assert(refs, 'Web index must identify one hashed module entry and one hashed stylesheet.');
  const { entry, stylesheet } = refs;
  const files = { entry: readFileSync(join(web, entry)), stylesheet: readFileSync(join(web, stylesheet)) };
  const indexes = candidates(cargoBuild, {
    name: indexName,
    maxBytes: index.length + 16 * 1024,
    expected: `${entry} + ${stylesheet}`,
    matches: value => {
      const linked = indexReferences(value);
      return linked?.entry === entry && linked?.stylesheet === stylesheet;
    },
    describe: value => {
      const linked = indexReferences(value);
      return linked && `${linked.entry} + ${linked.stylesheet}`;
    }
  });
  const assets = [
    ['index', indexName, indexes],
    ['entry', entry, exactAsset(cargoBuild, entry, files.entry)],
    ['stylesheet', stylesheet, exactAsset(cargoBuild, stylesheet, files.stylesheet)]
  ];
  const additional = buildAdditionalAssets(web, assetNames, cargoBuild);
  return {
    source: {
      indexSha256: sha256(index),
      entry,
      entrySha256: sha256(files.entry),
      stylesheet,
      stylesheetSha256: sha256(files.stylesheet),
      ...(additional.size && {
        additionalAssets: Object.fromEntries([...additional].map(([name, value]) => [name, value.digest]))
      })
    },
    executables: binaries.map(path => {
      const binary = readFileSync(path);
      const filename = basename(path);
      const linked = assets.map(([key, name, values]) => [
        key,
        describeLinkedAsset(binary, values, `${filename}: ${name}`)
      ]);
      const additionalAssets = Object.fromEntries(
        [...additional].map(([name, value]) => [
          name,
          describeLinkedAsset(binary, value.candidates, `${filename}: ${name}`)
        ])
      );
      return {
        filename,
        executableSha256: sha256(binary),
        assets: Object.fromEntries(linked),
        ...(additional.size && { additionalAssets })
      };
    })
  };
}

if (import.meta.main) {
  try {
    const [web, cargoBuild, ...rest] = process.argv.slice(2);
    assert(
      web && cargoBuild,
      'Usage: verify-embedded-web.mjs <browser-dist> <cargo-build> <executable> [...] [--asset=<chunk or starter archive>]'
    );
    const binaries = [];
    const assetNames = [];
    for (const arg of rest) {
      if (arg.startsWith('--asset=')) assetNames.push(arg.slice('--asset='.length));
      else binaries.push(arg);
    }
    console.log(JSON.stringify(verifyEmbeddedWeb(web, cargoBuild, binaries, assetNames), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
