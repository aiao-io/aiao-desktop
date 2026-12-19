import { execFileSync } from 'node:child_process';
import { chmod, copyFile, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { dirname } = import.meta;
const root = join(dirname, '../..');
const out = join(root, 'dist/apps/gateway');
/** 网关代码实际导入的运行时依赖。仓库根 package.json 还装着 web、e2e 的依赖，安装包只带这三个，版本取根里固定的那份。 */
const runtimeDependencies = ['@anthropic-ai/claude-agent-sdk', 'ws', 'zod'];

await rm(out, { recursive: true, force: true });
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', join(dirname, 'tsconfig.json')], {
  stdio: 'inherit'
});
const core = join(dirname, 'src/core');
const coreOut = join(out, 'core');
await mkdir(coreOut);
const runtimeFiles = (await readdir(core)).filter(name => /\.(mjs|html)$/u.test(name) && !name.endsWith('.spec.mjs'));
await Promise.all(runtimeFiles.map(name => copyFile(join(core, name), join(coreOut, name))));
await cp(join(dirname, 'web'), join(out, 'web'), { recursive: true });
await cp(join(dirname, 'deploy'), join(out, 'deploy'), { recursive: true });
await copyFile(join(dirname, 'README.md'), join(out, 'README.md'));
await copyFile(join(root, 'LICENSE'), join(out, 'LICENSE'));
await chmod(join(out, 'cli.mjs'), 0o755);
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const { license, repository } = manifest;
const missing = runtimeDependencies.filter(name => !manifest.dependencies?.[name]);
if (missing.length) throw new Error(`package.json 没有固定网关运行时依赖的版本：${missing.join('、')}`);
const dependencies = Object.fromEntries(runtimeDependencies.map(name => [name, manifest.dependencies[name]]));
await writeFile(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name: '@aiao-desktop/gateway',
      version: '0.2.0',
      description: 'Aiao Desktop Gateway with a local configuration page',
      license,
      repository,
      engines: { node: '>=26' },
      bin: { 'aiao-gateway': './cli.mjs' },
      files: ['admin.mjs', 'cli.mjs', 'config.mjs', 'core', 'web', 'deploy'],
      dependencies
    },
    null,
    2
  ) + '\n'
);
