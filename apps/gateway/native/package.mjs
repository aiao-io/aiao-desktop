import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { cp, glob, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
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

// 安装包只带 JS、许可与固定的下载清单。构建机从受锁文件约束的归档提取二进制，
// 核验签名和架构并计算解压后摘要；原生宿主也据此验证每次缓存命中。
async function component(arch, url, file, member, version, checksum, ...integrity) {
  const source = await archive(url, checksum, ...integrity);
  const directory = join(output, 'cache', arch);
  await mkdir(directory, { recursive: true });
  run('tar', '-xf', source, '-C', directory, '--strip-components=' + (member.split('/').length - 1), member);
  const executable = join(directory, file);
  run('lipo', executable, '-verify_arch', arch === 'x64' ? 'x86_64' : 'arm64');
  run('codesign', '--verify', '--strict', executable);
  return {
    url,
    member,
    version,
    size: (await stat(source)).size,
    sha256: await digest(createReadStream(source)),
    executable: await digest(createReadStream(executable))
  };
}

async function stageRuntime(runtime, arch) {
  await mkdir(runtime, { recursive: true });
  /* 除了命令行版的入口和管理页都带上：漏掉一个，安装后服务就起不来。 */
  const modules = (await readdir(gateway)).filter(
    name => name.endsWith('.mjs') && !['cli.mjs', 'admin.mjs'].includes(name)
  );
  for (const name of [...modules, 'core', 'LICENSE']) {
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
  const node = `node-v${nodeVersion}-darwin-${arch}`;
  const { claudeCodeVersion } = JSON.parse(
    await readFile(join(runtime, 'node_modules/@anthropic-ai/claude-agent-sdk/package.json'), 'utf8')
  );
  const manifest = {
    node: await component(
      arch,
      `https://nodejs.org/dist/v${nodeVersion}/${node}.tar.xz`,
      'node',
      `${node}/bin/node`,
      nodeVersion,
      nodeChecksums[arch]
    ),
    claude: await component(
      arch,
      `https://registry.npmjs.org/@anthropic-ai/${sdk}/-/${sdk}-${version}.tgz`,
      'claude',
      'package/claude',
      claudeCodeVersion,
      integrity,
      'sha512',
      'base64'
    )
  };
  await writeFile(join(runtime, 'runtime.json'), JSON.stringify(manifest));
  for (const [item, license, destination] of [
    [manifest.node, `${node}/LICENSE`, 'NODE-LICENSE'],
    [manifest.claude, 'package/LICENSE.md', 'CLAUDE-LICENSE.md']
  ]) {
    const source = join(output, 'cache', new URL(item.url).pathname.split('/').at(-1));
    await writeFile(join(runtime, destination), execFileSync('tar', ['-xOf', source, license]));
  }
}

/** 放在应用包里由网关启动的程序，编译后各自签名。 */
function helper(app, name, arch, ...compiler) {
  const path = join(app, 'Contents/MacOS', name);
  const triple = `${arch === 'x64' ? 'x86_64' : 'arm64'}-apple-macosx13.5`;
  run('xcrun', ...compiler, '-target', triple, '-o', path);
  run('strip', '-x', path);
  run('codesign', '--force', '--sign', '-', path);
}

/** 远程窗口的采集程序（ADESK-US-220）：macOS 把屏幕录制授权记在 Mica 名下。 */
async function screenHelper(app, arch) {
  const sources = await Array.fromAsync(glob('screen/*.swift'));
  helper(app, 'mica-screen', arch, 'swiftc', '-O', '-swift-version', '5', ...sources.sort());
}

/** 远程终端的程序（ADESK-US-229）：开伪终端，并保证终端里的进程不会留在后台。 */
const shellHelper = (app, arch) =>
  helper(app, 'mica-shell', arch, 'clang', '-std=c17', '-O2', '-Wall', '-Wextra', '-Werror', 'shell/main.c');

async function build(arch, target) {
  const staging = join(output, arch);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  run('tauri', 'build', '--ci', '--no-sign', '--target', target, '--bundles', 'app', '--', '--locked');
  const app = join(staging, 'Mica.app');
  run('ditto', `src-tauri/target/${target}/release/bundle/macos/Mica.app`, app);
  const resources = join(app, 'Contents/Resources');
  for (const name of ['core', 'web']) {
    await cp(join(root, 'node_modules/@ui-sdk', name, 'LICENSE'), join(resources, `ui-sdk-${name}-LICENSE`));
  }
  await stageRuntime(join(resources, 'runtime'), arch);
  await screenHelper(app, arch);
  shellHelper(app, arch);
  run('codesign', '--force', '--sign', '-', app);
  run('codesign', '--verify', '--deep', '--strict', app);
  await symlink('/Applications', join(staging, 'Applications'));
  const file = join(output, installer(arch));
  run('hdiutil', 'create', '-ov', '-volname', 'Mica', '-srcfolder', staging, '-format', 'UDZO', file);
  run('hdiutil', 'verify', file);
  if ((await stat(file)).size > 30 * 1024 * 1024) throw new Error('轻量安装包超过 30 MiB，请检查是否误装运行环境。');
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
