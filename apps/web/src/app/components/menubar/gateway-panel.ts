import { Component, computed, inject, input, signal } from '@angular/core';
import { Button } from '@ui-sdk/angular/button';
import { Field, FieldDescription, FieldLabel } from '@ui-sdk/angular/field';
import { Input } from '@ui-sdk/angular/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@ui-sdk/angular/select';

import { type GatewayApp, GatewayConnections, type GatewayState } from '../../services/gateway-connections';
import { GATEWAY_RESUME, GatewayPairings } from '../../services/gateway-pairings';
import { MICA_INSTALLERS } from '../../services/mica-installers';
import { type RemoteTarget, RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { Icon } from '../../shared/icon';
import { StatusPanel } from './status-panel';

/** 远程连接的统一入口（ADESK-US-220、ADESK-US-227）：下载 Mica、登记与配对、连接状态，以及打开 Mica 已授权的应用。 */
@Component({
  selector: 'app-gateway-panel',
  imports: [
    Button,
    Field,
    FieldDescription,
    FieldLabel,
    Icon,
    Input,
    Select,
    SelectContent,
    SelectItem,
    SelectItemIndicator,
    SelectLabel,
    SelectTrigger,
    SelectValue
  ],
  providers: [RemoteTargets],
  host: {
    class: 'panel',
    role: 'dialog',
    '[attr.aria-label]': "i18n.t('shell.gateway.name')",
    /* 下拉列表已经用掉的 Esc 不再往上传，否则桌面会把整个面板一起关掉。 */
    '(keydown.escape)': '$event.defaultPrevented && $event.stopPropagation()'
  },
  templateUrl: './gateway-panel.html',
  styleUrl: './gateway-panel.scss'
})
export class GatewayPanel extends StatusPanel {
  private readonly targets = inject(RemoteTargets);
  private readonly windows = inject(WindowManager);
  private readonly waiting = computed(() =>
    this.targetStatus()
      .filter(item => item.status?.state !== 'connected')
      .map(item => item.target)
  );
  private readonly targetStatus = computed(() => {
    const status = this.gateways.status();
    return this.targets
      .entries()
      .map(target => ({ target, status: status.find(item => item.address === target.address) }));
  });
  private readonly gateways = inject(GatewayConnections);
  protected readonly pairings = inject(GatewayPairings);
  protected readonly installers = [
    { arch: 'arm64', href: MICA_INSTALLERS.arm64, label: 'shell.gateway.apple' },
    { arch: 'x64', href: MICA_INSTALLERS.x64, label: 'shell.gateway.intel' }
  ] as const;
  protected readonly selected = signal('');
  protected readonly connected = computed(() =>
    this.targetStatus().flatMap(({ target, status }) => (status?.state === 'connected' ? [{ target, status }] : []))
  );
  /** 不用再输配对码：等它自动连上，或由本人决定怎么办。 */
  protected readonly remembered = computed(() =>
    this.waiting()
      .filter(target => this.pairings.remembers(target.address))
      .map(target => {
        const presence = this.pairings.presence(target.address);
        return { target, presence, resume: GATEWAY_RESUME[presence] };
      })
  );
  protected readonly available = computed(() =>
    this.waiting().filter(target => !this.pairings.remembers(target.address))
  );
  /** 只有一个可选，或刚连过其中一个时，不用再选；选过的那个已经连上就不算了。 */
  protected readonly choice = computed(() => {
    const available = this.available();
    const chosen =
      available.find(({ id }) => id === this.selected()) ??
      available.find(target => this.stateOf(target)) ??
      (available.length === 1 ? available[0] : undefined);
    return chosen?.id ?? '';
  });
  /** 下拉框收起时显示的文字；两台 Mac 可以同名，所以带上地址。 */
  protected readonly options = computed(() =>
    this.available().map(({ id, name, address }) => ({ value: id, label: `${name} · ${address}` }))
  );
  protected readonly state = computed(() => {
    const target = this.available().find(({ id }) => id === this.choice());
    return target && this.stateOf(target);
  });

  /** 在「远程窗口」里打开时，应用已经在窗口里列着，这里不再重复。 */
  readonly apps = input(true);

  protected connect(code: HTMLInputElement): void {
    const target = this.available().find(item => item.id === this.choice());
    if (target && this.pairings.connect(target.address, code.value.trim())) code.value = '';
  }

  protected forget(target: RemoteTarget): void {
    this.pairings.forget(target.address);
    this.gateways.disconnectDesktop(target.address);
  }

  protected openApp(target: RemoteTarget, app: GatewayApp): void {
    this.popover.close(false, 'command');
    this.windows.open('remote-window', { remoteWindow: { targetId: target.id, bundleId: app.id, name: app.name } });
  }

  private stateOf(target: RemoteTarget): GatewayState | undefined {
    return this.gateways.status().find(({ address }) => address === target.address)?.state;
  }
}
