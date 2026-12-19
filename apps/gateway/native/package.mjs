import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { cp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, installer, output, root, targets } from './release.mjs';

const gateway = join(root, 'dist/apps/gateway');
const { dependencies } = JSON.parse(await readFile(join(gateway, 'package.json'), 'utf8'));
const lock = await readFile(join(root, 'pnpm-lock.yaml'), 'utf8');
const nodeVersion = '26.13.0';
const nodeChecksums = {
  arm64: '6f5b3187d9df9fc007e881167905bc7d69ad26450ddc377c83d63256a2495b6e',
  x64: '8bd636bc981a92e1ab930c02340eece2076eb1aaf94d14e421cdeeddc1292298'
};
const run = (file, ...args) => execFileSync(file, args, { stdio: 'inherit' });

async function archive(url, checksum, algorithm = 'sha256', format = 'hex') {
  const path = join(output, 'cache', new URL(url).pathname.split('/').at(-1));
  if (!existsSync(path)) {
    run('curl', '--fail', '--silent', '--show-error', '--retry', '3', '--output', path + '.tmp', url);
    await rename(path + '.tmp', path);
  }
  if ((await digest(createReadStream(path), algorithm, format)) !== checksum) {
    await rm(path);
    throw new Error(`校验失败：${url}`);
  }
  return path;
}

async function stageRuntime(runtime, arch) {
  await mkdir(runtime, { recursive: true });
  const node = `node-v${nodeVersion}-darwin-${arch}`;
  const bin = await archive(`https://nodejs.org/dist/v${nodeVersion}/${node}.tar.xz`, nodeChecksums[arch]);
  run('tar', '-xf', bin, '-C', runtime, '--strip-components=2', `${node}/bin/node`);
  run('tar', '-xf', bin, '-C', runtime, '--strip-components=1', `${node}/LICENSE`);
  await rename(join(runtime, 'LICENSE'), join(runtime, 'NODE-LICENSE'));
  for (const name of ['native.mjs', 'config.mjs', 'core', 'LICENSE']) {
    await cp(join(gateway, name), join(runtime, name), { recursive: true });
  }
  for (const [name, version] of Object.entries(dependencies)) {
    const source = await realpath(join(root, 'node_modules', name));
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
    if (manifest.version !== version) throw new Error(`依赖版本不符：${name}`);
    await cp(source, join(runtime, 'node_modules', name), { recursive: true });
  }
  const sdk = `claude-agent-sdk-darwin-${arch}`;
  const version = dependencies['@anthropic-ai/claude-agent-sdk'];
  const integrity = lock
    .split(`  '@anthropic-ai/${sdk}@${version}':\n`)[1]
    ?.match(/^ {4}resolution: \{integrity: sha512-([^}]+)\}/u)?.[1];
  if (!integrity) throw new Error(`锁文件缺少 ${sdk} 的校验值`);
  const cli = await archive(
    `https://registry.npmjs.org/@anthropic-ai/${sdk}/-/${sdk}-${version}.tgz`,
    integrity,
    'sha512',
    'base64'
  );
  const platform = join(runtime, 'node_modules/@anthropic-ai', sdk);
  await mkdir(platform);
  run('tar', '-xf', cli, '-C', platform, '--strip-components=1');
  for (const executable of [join(runtime, 'node'), join(platform, 'claude')]) {
    run('lipo', executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64');
    run('codesign', '--verify', '--strict', executable);
  }
}

async function build(arch, target) {
  const staging = join(output, arch);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  run('tauri', 'build', '--ci', '--no-sign', '--target', target, '--bundles', 'app', '--', '--locked');
  const app = join(staging, 'Aiao Gateway.app');
  run('ditto', `src-tauri/target/${target}/release/bundle/macos/Aiao Gateway.app`, app);
  const resources = join(app, 'Contents/Resources');
  await stageRuntime(join(resources, 'runtime'), arch);
  run('codesign', '--force', '--sign', '-', app);
  run('codesign', '--verify', '--deep', '--strict', app);
  await symlink('/Applications', join(staging, 'Applications'));
  const file = join(output, installer(arch));
  run('hdiutil', 'create', '-ov', '-volname', 'Aiao Gateway', '-srcfolder', staging, '-format', 'UDZO', file);
  run('hdiutil', 'verify', file);
  return `${await digest(createReadStream(file))}  ${installer(arch)}\n`;
}

if (process.platform !== 'darwin') throw new Error('请在 macOS 上构建 DMG。');
await mkdir(join(output, 'cache'), { recursive: true });
const checksums = join(output, 'SHA256SUMS');
await rm(checksums, { force: true });
let hashes = '';
for (const [arch, target] of Object.entries(targets)) hashes += await build(arch, target);
await writeFile(checksums, hashes);
console.log(hashes);
