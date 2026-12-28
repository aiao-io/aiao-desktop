import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 临时 HOME 下的虚构 Console 开发者配置，仅供内置 CLI 与回环模型替身测试。 */
export async function consoleFixture(home) {
  const profile = join(home, '.config/anthropic');
  const config = {
    version: '1.0',
    authentication: { type: 'user_oauth' },
    organization_id: '00000000-0000-0000-0000-000000000000',
    workspace_id: 'default'
  };
  const credentials = {
    type: 'oauth_token',
    access_token: 'fixture-not-a-credential',
    expires_at: Math.floor(Date.now() / 1000) + 3600
  };
  for (const [name, data] of Object.entries({ configs: config, credentials })) {
    await mkdir(join(profile, name), { recursive: true });
    await writeFile(join(profile, name, 'default.json'), JSON.stringify(data), { mode: 0o600 });
  }
  return profile;
}
