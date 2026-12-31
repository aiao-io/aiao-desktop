import { Component, computed, inject } from '@angular/core';

import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { type GatewayApp, GatewayConnections } from '../../services/gateway-connections';
import { GatewayPairings } from '../../services/gateway-pairings';
import { type RemoteTarget, RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { Icon } from '../../shared/icon';
import { TrafficLights } from '../../shared/traffic-lights';
import { RemoteGatewayButton } from './remote-gateway-button';

/**
 * 「远程窗口」自己的窗口（ADESK-US-227）：列出已连接的 Mac 开放的应用，点一个就在桌面上打开它的窗口。
 * 名单、图标都由那边的 Mica 提供；连接在工具栏右侧的网关按钮里管。
 */
@Component({
  selector: 'app-remote-launcher',
  imports: [Icon, RemoteGatewayButton, TrafficLights],
  providers: [RemoteTargets],
  templateUrl: './remote-launcher.html',
  styleUrls: ['./remote-window.scss', './remote-launcher.scss']
})
export class RemoteLauncher {
  private readonly registry = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly pairings = inject(GatewayPairings);
  private readonly wm = inject(WindowManager);

  protected readonly i18n = useRemoteWindowI18n();
  /** 配对过或正连着的目标，各占一节；登记了却从没连过的，在网关面板里连接。 */
  protected readonly sections = computed(() => {
    const status = this.gateways.status();
    return this.registry.entries().flatMap(target => {
      const presence = this.pairings.presence(target.address);
      if (presence === 'unpaired') return [];
      const { screen = null, apps = [] } = status.find(({ address }) => address === target.address) ?? {};
      const share = screen === 'unsupported' ? null : screen;
      return [
        {
          target,
          presence,
          apps,
          share,
          allowed: target.capabilities.includes('screen'),
          unsupported: screen === 'unsupported',
          until: share?.enabled && share.expiresAt ? this.until(share.expiresAt) : ''
        }
      ];
    });
  });

  protected openApp(target: RemoteTarget, app: GatewayApp): void {
    this.wm.open('remote-window', { remoteWindow: { targetId: target.id, bundleId: app.id, name: app.name } });
  }

  protected openSettings(): void {
    this.wm.open('settings', { section: 'remote-targets' });
  }

  private until(expiresAt: number): string {
    const time = new Intl.DateTimeFormat(this.i18n.locale(), { timeStyle: 'short' }).format(expiresAt);
    return this.i18n.t('apps.remoteWindow.share.until', { time });
  }
}
