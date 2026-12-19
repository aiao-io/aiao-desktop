import { Component, computed, signal } from '@angular/core';
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from '@ui-sdk/angular/collapsible';
import { Field, FieldDescription, FieldError, FieldLabel } from '@ui-sdk/angular/field';
import { Input } from '@ui-sdk/angular/input';
import { useCodingI18n } from '../../i18n/coding-catalog';
import { isLoopbackGatewayOrigin } from '../../services/remote-targets';

const release = 'https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.4.0/Mica-0.4.0-macos-';

function configurationLink(value: string): string | null {
  const url = URL.parse(value);
  if (!url || url.username || url.password || /[?#]/u.test(url.href)) return null;
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) return null;
  const base = url.href.replace(/\/+$/u, '');
  return base.length <= 2048 ? `aiao-mica://configure?base=${encodeURIComponent(base)}` : null;
}

/** 仅交接公开的服务地址，不在桌面加载网关或收集模型凭据。 */
@Component({
  selector: 'app-coding-gateway-download',
  imports: [Collapsible, CollapsiblePanel, CollapsibleTrigger, Field, FieldLabel, FieldDescription, FieldError, Input],
  template: `
    @if (localOrigin) {
      <div uiField>
        <label uiFieldLabel>
          {{ i18n.t('apps.coding.gatewayDesktopOrigin') }}
          <input #origin [value]="localOrigin" (focus)="origin.select()" readonly tabindex="0" uiInput />
        </label>
        <span uiFieldDescription>{{ i18n.t('apps.coding.gatewayOriginHint') }}</span>
      </div>
    }
    <strong>{{ i18n.t('apps.coding.downloadGateway') }}</strong>
    <div class="downloads">
      @for (item of installers; track item.arch) {
        <a
          #link
          [attr.aria-label]="i18n.t('apps.coding.downloadGateway') + ' · ' + i18n.t(item.label)"
          [href]="item.href"
          (keydown.space)="$event.preventDefault(); link.click()"
          rel="noopener noreferrer"
          tabindex="0"
          target="_blank"
          >{{ i18n.t(item.label) }}</a
        >
      }
    </div>
    <span>{{ i18n.t('apps.coding.gatewayPreview') }}</span>
    <div uiCollapsible>
      <button tabindex="0" type="button" uiCollapsibleTrigger>{{ i18n.t('apps.coding.gatewayHelp') }}</button>
      <div class="panel" uiCollapsiblePanel>{{ i18n.t('apps.coding.gatewaySteps') }}</div>
    </div>
    <div uiCollapsible>
      <button tabindex="0" type="button" uiCollapsibleTrigger>{{ i18n.t('apps.coding.gatewayConfigure') }}</button>
      <div class="panel" keepMounted uiCollapsiblePanel>
        <div [invalid]="!configuration()" uiField>
          <label uiFieldLabel>
            Base URL
            <input [(value)]="baseUrl" autocomplete="off" maxlength="2048" spellcheck="false" type="url" uiInput />
          </label>
          <span uiFieldDescription>{{ i18n.t('apps.coding.gatewayBaseHint') }}</span>
          <span *uiFieldError role="alert">{{ i18n.t('apps.coding.gatewayBaseError') }}</span>
        </div>
        @if (configuration(); as href) {
          <a
            #configure
            [href]="href"
            (keydown.space)="$event.preventDefault(); configure.click()"
            rel="noreferrer"
            tabindex="0"
          >
            {{ i18n.t('apps.coding.gatewayConfirm') }}
          </a>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: grid;
      gap: 6px;
      padding: 12px 14px;
      border-block-start: 1px solid var(--rule);
      font-size: 12px;
      line-height: 1.5;
    }
    .downloads {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 18px;
    }
    a,
    button {
      color: var(--txt);
      cursor: pointer;
      text-underline-offset: 3px;
    }
    a {
      text-decoration: underline;
    }
    button:hover {
      text-decoration: underline;
    }
    span,
    .panel {
      color: var(--muted);
    }
    button {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 2px 0;
      border: 0;
      background: transparent;
      font: inherit;
    }
    button::before {
      content: '';
      width: 5px;
      height: 5px;
      border-inline-end: 1.5px solid;
      border-block-end: 1.5px solid;
      transform: rotate(-45deg);
    }
    button[aria-expanded='true']::before {
      transform: rotate(45deg);
    }
    .panel {
      padding-top: 5px;
    }
    [role='alert'] {
      display: block;
      color: var(--txt);
    }
    label {
      color: var(--txt);
    }
    input {
      display: block;
      width: 100%;
      box-sizing: border-box;
      margin: 4px 0;
      padding: 6px 8px;
      border: 1px solid var(--rule);
      border-radius: 6px;
      background: var(--win);
      color: inherit;
      font: inherit;
    }
    .panel a {
      display: block;
      width: fit-content;
      margin-top: 4px;
    }
  `
})
export class CodingGatewayDownload {
  protected readonly i18n = useCodingI18n();
  protected readonly localOrigin = isLoopbackGatewayOrigin(location.origin) ? location.origin : null;
  protected readonly baseUrl = signal('https://api.anthropic.com');
  protected readonly configuration = computed(() => configurationLink(this.baseUrl()));
  protected readonly installers = [
    { arch: 'arm64', href: release + 'arm64.dmg', label: 'apps.coding.gatewayApple' },
    { arch: 'x64', href: release + 'x64.dmg', label: 'apps.coding.gatewayIntel' }
  ] as const;
}
