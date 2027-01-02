const release = 'https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.10.0/Mica-0.10.0-macos-';

/** 开发服务器下载开发导航提供的本机安装包，正式构建下载已发布的版本。地址由 scripts/dev/services.spec.mjs 校验。 */
const installerLink = (arch: 'arm64' | 'x64') =>
  import.meta.env.DEV ? `http://127.0.0.1:4412/mica/${arch}` : `${release}${arch}.dmg`;

/** Mica 的安装包地址，顶栏「网关」和 cladue 共用（ADESK-US-213、ADESK-US-220）。 */
export const MICA_INSTALLERS = { arm64: installerLink('arm64'), x64: installerLink('x64') } as const;
