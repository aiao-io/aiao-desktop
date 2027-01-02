import { isLoopbackGatewayOrigin } from './remote-targets';

/** 同一项授权在不同版本的 Chrome 里名字不同：先问新的，不认识再问旧的。 */
const permissions = (origin: string) => [
  isLoopbackGatewayOrigin(origin) ? 'loopback-network' : 'local-network',
  'local-network-access'
];

/**
 * 本人是不是拒绝过让这个网页访问本地网络。Tailscale 和局域网的地址都要这项授权，
 * 拒绝以后请求直接失败，和连不上看起来一样（ADESK-US-230）。没有这项授权的浏览器算没有拒绝。
 */
export async function localNetworkDenied(origin: string): Promise<boolean> {
  for (const name of permissions(origin)) {
    try {
      return (await navigator.permissions.query({ name: name as PermissionName })).state === 'denied';
    } catch {
      // 不认识这个名字，换下一个。
    }
  }
  return false;
}
