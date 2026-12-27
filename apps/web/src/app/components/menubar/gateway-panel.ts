import { Component, computed, inject, signal } from '@angular/core';

import { type GatewayApp, GatewayConnections } from '../../services/gateway-connections';
import { type RemoteTarget, RemoteTargets } from '../../services/remote-targets';
import { WindowManager } from '../../services/window-manager';
import { StatusPanel } from './status-panel';

@Component({
  selector: 'app-gateway-panel',
  providers: [RemoteTargets],
  host: { class: 'panel', role: 'dialog', '[attr.aria-label]': "i18n.t('shell.gateway.name')" },
  styles: `
    :host {
      display: block;
      width: min(306px, calc(100vw - 24px));
    }
    form,
    .gateway-target {
      display: grid;
      gap: 8px;
    }
    input,
    select {
      max-width: 100%;
    }
    .gateway-app img {
      width: 28px;
      height: 28px;
      object-fit: contain;
    }
    .gateway-heading {
      margin: 0 0 8px;
    }
    .gateway-target {
      margin: 10px 0;
    }
    .slow {
      color: var(--blue);
    }
  `,
  template: `
    <h4 class="gateway-heading">{{ i18n.t('shell.gateway.name') }}</h4>
    @for (item of connected(); track item.target.id) {
      <section class="gateway-target" [attr.aria-label]="item.target.name">
        <div class="row">
          <strong>{{ item.target.name }}</strong>
          <span
            class="tail"
            [attr.data-gateway-latency]="item.status.latency"
            [class.slow]="(item.status.latency ?? 0) >= 150"
          >
            @if (item.status.latency === null) {
              {{ i18n.t('shell.gateway.noLatency') }}
            } @else if (item.status.latency !== undefined) {
              {{ i18n.t('shell.gateway.latency', { ms: item.status.latency }) }}
            } @else {
              {{ i18n.t('shell.gateway.connected') }}
            }
          </span>
        </div>
        @if (item.target.capabilities.includes('screen')) {
          @for (app of item.status.apps; track app.id) {
            <button class="row gateway-app" (click)="openApp(item.target, app)" tabindex="0" type="button">
              @if (app.icon) {
                <img [src]="app.icon" alt="" />
              }
              <span class="nm">{{ app.name }}</span>
            </button>
          } @empty {
            <p>{{ i18n.t('shell.gateway.shareHint') }}</p>
          }
        }
        <button class="row" (click)="gateways.disconnectDesktop(item.target.address)" tabindex="0" type="button">
          {{ i18n.t('shell.gateway.disconnect') }}
        </button>
      </section>
    }
    @if (available().length) {
      <form (submit)="$event.preventDefault(); connect(target.value, code)">
        <label for="gateway-target">{{ i18n.t('shell.gateway.target') }}</label>
        <select id="gateway-target" #target (change)="selected.set(target.value)" required tabindex="0">
          <option value="">{{ i18n.t('shell.gateway.select') }}</option>
          @for (item of available(); track item.id) {
            <option [value]="item.id">{{ item.name }} · {{ item.address }}</option>
          }
        </select>
        <label for="gateway-code">{{ i18n.t('shell.gateway.code') }}</label>
        <input id="gateway-code" #code autocomplete="off" required tabindex="0" type="password" />
        @if (state(); as current) {
          <p role="status">{{ i18n.t('shell.gateway.state.' + current) }}</p>
        }
        <button class="row" [disabled]="state() === 'connecting'" tabindex="0" type="submit">
          {{ i18n.t('shell.gateway.connect') }}
        </button>
      </form>
    }
    <div class="sep"></div>
    <button class="row" (click)="openSettings('remote-targets')" tabindex="0" type="button">
      {{ i18n.t('shell.gateway.settings') }}
    </button>
  `
})
export class GatewayPanel extends StatusPanel {
  private readonly targets = inject(RemoteTargets);
  private readonly windows = inject(WindowManager);
  private readonly targetStatus = computed(() => {
    const status = this.gateways.status();
    return this.targets
      .entries()
      .map(target => ({ target, status: status.find(item => item.address === target.address) }));
  });
  protected readonly gateways = inject(GatewayConnections);
  protected readonly selected = signal('');
  protected readonly connected = computed(() =>
    this.targetStatus().flatMap(({ target, status }) => (status?.state === 'connected' ? [{ target, status }] : []))
  );
  protected readonly available = computed(() =>
    this.targetStatus()
      .filter(item => item.status?.state !== 'connected')
      .map(item => item.target)
  );
  protected readonly state = computed(
    () =>
      this.targetStatus().find(item => item.target.id === this.selected() && item.status?.state !== 'connected')?.status
        ?.state
  );

  protected connect(id: string, code: HTMLInputElement): void {
    const target = this.available().find(item => item.id === id);
    if (target && this.gateways.connectDesktop(target.address, code.value.trim())) code.value = '';
  }

  protected openApp(target: RemoteTarget, app: GatewayApp): void {
    this.popover.close(false, 'command');
    this.windows.open('remote-window', { remoteWindow: { targetId: target.id, bundleId: app.id, name: app.name } });
  }
}
