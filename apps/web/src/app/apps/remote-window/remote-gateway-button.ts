import { Component, computed, inject, signal } from '@angular/core';

import { useRemoteWindowI18n } from '../../i18n/remote-window-catalog';
import { GatewayConnections } from '../../services/gateway-connections';
import { PopoverService, RETURNS_FOCUS } from '../../services/popover';
import { RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';

const PANEL = { load: () => import('../../components/menubar/gateway-panel').then(module => module.GatewayPanel) };

/** 远程窗口工具栏右侧的网关按钮（ADESK-US-227）：看连着哪台 Mac，配对、断开都在它展开的面板里。 */
@Component({
  selector: 'app-remote-gateway-button',
  providers: [RemoteTargets],
  styles: `
    :host {
      flex: none;
      min-width: 0;
    }
    button {
      max-width: 220px;
    }
    .name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .dot {
      flex: none;
      width: 8px;
      height: 8px;
      background: currentColor;
      border-radius: 50%;
      opacity: 0.38;
    }
    .dot.online {
      background: #299b57;
      opacity: 1;
    }
  `,
  template: `
    <button
      class="btn"
      [attr.aria-expanded]="open()"
      [attr.aria-label]="description()"
      (click)="toggle($event)"
      aria-haspopup="dialog"
      data-nodrag
      data-remote-window-gateway
      tabindex="0"
      type="button"
    >
      <span class="dot" [class.online]="connected().length" aria-hidden="true"></span>
      <span class="name">{{ label() }}</span>
    </button>
  `
})
export class RemoteGatewayButton {
  private readonly gateways = inject(GatewayConnections);
  private readonly targets = inject(RemoteTargets);
  private readonly popover = inject(PopoverService);
  private readonly wm = inject(WindowManager);

  protected readonly i18n = useRemoteWindowI18n();
  protected readonly open = signal(false);
  protected readonly connected = computed(() => {
    const live = new Set(this.gateways.status().flatMap(item => (item.state === 'connected' ? [item.address] : [])));
    return this.targets.entries().filter(target => live.has(target.address));
  });
  protected readonly label = computed(() => {
    const connected = this.connected();
    return connected.length === 1 ? connected[0].name : this.i18n.t('shell.gateway.short');
  });
  protected readonly description = computed(() => {
    const names = this.connected().map(target => target.name);
    const state = this.i18n.t(names.length ? 'shell.gateway.connected' : 'shell.gateway.name');
    return [state, ...names].join(' · ');
  });

  protected toggle(event: MouseEvent): void {
    const button = event.currentTarget as HTMLElement;
    const { right, bottom } = button.getBoundingClientRect();
    this.open.set(true);
    this.popover.openComponent(
      PANEL,
      {
        x: right + 6,
        y: bottom + 4,
        right: true,
        origin: 'top right',
        focus: event.detail === 0,
        onClose: reason => {
          this.open.set(false);
          if (!RETURNS_FOCUS.has(reason)) return;
          // 连上时窗口会撤下工具栏直接打开应用，原来的按钮可能已经不在了。
          if (!button.isConnected) this.wm.focusFront();
          else if (event.detail === 0) button.focus();
        }
      },
      { apps: false }
    );
  }
}
