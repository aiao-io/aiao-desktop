import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const bucket = 'aiao-gateway-downloads';
export const origin = 'https://pub-f153483b54324e1690d86beab82831e2.r2.dev';
export const root = join(import.meta.dirname, '../../..');
export const output = join(root, 'dist/apps/gateway-native');
export const version = readFileSync(new URL('./src-tauri/Cargo.toml', import.meta.url), 'utf8').match(
  /^version = "([\d.]+)"$/mu
)[1];
export const targets = { arm64: 'aarch64-apple-darwin', x64: 'x86_64-apple-darwin' };
export const installer = arch => `Aiao-Gateway-${version}-macos-${arch}.dmg`;
export const digest = async (stream, algorithm = 'sha256', format = 'hex') => {
  const hash = createHash(algorithm);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest(format);
};
