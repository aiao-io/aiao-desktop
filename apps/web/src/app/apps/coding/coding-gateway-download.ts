import { Component } from '@angular/core';
import { useCodingI18n } from '../../i18n/coding-catalog';

const release = 'https://pub-f153483b54324e1690d86beab82831e2.r2.dev/v0.2.0/Aiao-Gateway-0.2.0-macos-';

/** 只链接已发布的安装包，不在桌面加载网关或收集模型凭据。 */
@Component({
  selector: 'app-coding-gateway-download',
  template: `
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
    <details>
      <summary tabindex="0">{{ i18n.t('apps.coding.gatewayHelp') }}</summary>
      {{ i18n.t('apps.coding.gatewaySteps') }}
    </details>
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
    summary {
      color: var(--txt);
      cursor: pointer;
      text-underline-offset: 3px;
    }
    a {
      text-decoration: underline;
    }
    summary:hover {
      text-decoration: underline;
    }
    span,
    details {
      color: var(--muted);
    }
    details[open] summary {
      margin-bottom: 5px;
    }
  `
})
export class CodingGatewayDownload {
  protected readonly i18n = useCodingI18n();
  protected readonly installers = [
    { arch: 'arm64', href: release + 'arm64.dmg', label: 'apps.coding.gatewayApple' },
    { arch: 'x64', href: release + 'x64.dmg', label: 'apps.coding.gatewayIntel' }
  ] as const;
}
