import { DOCUMENT, DestroyRef, Service, computed, effect, inject, signal, untracked } from '@angular/core';

import { Preferences } from '../data/preferences';
import { GatewayConnections, type GatewayState, type PairingMemory } from './gateway-connections';
import { RemoteTargets, isLoopbackGatewayOrigin } from './remote-targets';

/** 只有这台桌面能用的配对码；和 `cladue.pairing.v1` 一样不进桌面备份（见 `DesktopBackup.export`）。 */
export const GATEWAY_PAIRINGS_KEY = 'gateway.pairings.v1';

/** 同一个浏览器里只有一个标签页自动连接：网关一次只接一个桌面，几个标签页会互相顶替。 */
const AUTO_CONNECT_LOCK = 'aiao-desktop-gateways';
const MAX_RETRY_MS = 60_000;
const CODE = /^[A-Za-z0-9_-]{16,64}$/u;
/** 连着、正在连，或被别的桌面接手时，都不自动去连。 */
const SETTLED: readonly (GatewayState | undefined)[] = ['connecting', 'connected', 'replaced'];

interface GatewayPairing {
  readonly targetId: string;
  readonly origin: string;
  readonly code: string;
}

/** 界面上怎么说一个目标：除了连接自己的状态，还有「由另一个标签页连着」和「还没有配对过」。 */
export type GatewayPresence = GatewayState | 'elsewhere' | 'unpaired';

/** 已经记住配对码的目标，能让本人做什么（文案键）；正在连接时什么都不用做。 */
export const GATEWAY_RESUME: Partial<Record<GatewayPresence, string>> = {
  replaced: 'shell.gateway.takeOver',
  elsewhere: 'shell.gateway.takeOver',
  unreachable: 'shell.gateway.retry',
  blocked: 'shell.gateway.retry',
  failed: 'shell.gateway.retry',
  rejected: 'shell.gateway.retry',
  disconnected: 'shell.gateway.connect'
};

function pairing(value: unknown): value is GatewayPairing {
  if (!value || typeof value !== 'object') return false;
  const { targetId, origin, code } = value as Partial<GatewayPairing>;
  return (
    typeof targetId === 'string' &&
    typeof origin === 'string' &&
    isLoopbackGatewayOrigin(origin) &&
    typeof code === 'string' &&
    CODE.test(code)
  );
}
type Update = (rows: readonly GatewayPairing[]) => readonly GatewayPairing[];
const present = (value: unknown): value is unknown => value !== undefined;
/** 读不懂的记录当作没有，重新配对一次就好。 */
const readRows = (value: unknown): readonly GatewayPairing[] => (Array.isArray(value) ? value.filter(pairing) : []);

/**
 * 配对一次，以后一直能连（ADESK-US-227，D-38）：网关说明配对码可以重复使用时记住它，桌面打开就自动连接，
 * 断线后自动重试。只记已登记的本机网关；目标删除、网关换了配对码，或本人选择忘记时清掉。
 */
@Service({ autoProvided: false })
export class GatewayPairings implements PairingMemory {
  private readonly preferences = inject(Preferences);
  private readonly targets = inject(RemoteTargets);
  private readonly gateways = inject(GatewayConnections);
  private readonly document = inject(DOCUMENT);
  private readonly stored = computed(() => readRows(this.preferences.get(GATEWAY_PAIRINGS_KEY, present)));
  /** 刚记下或刚忘记（`null`）的，要等写进本地库才读得到；这期间以这里为准，免得又用忘记了的码连上去。 */
  private readonly pending = signal<ReadonlyMap<string, string | null>>(new Map());
  /** 登记读不懂时由登记的界面去说；这里只当作没有，不连累别的连接。 */
  private readonly registered = computed(() => {
    try {
      return this.targets.entries();
    } catch {
      return [];
    }
  });
  private readonly valid = computed(() => {
    const targets = this.registered();
    return this.stored().filter(row =>
      targets.some(target => target.id === row.targetId && target.address === row.origin)
    );
  });
  private readonly codes = computed(() => {
    const codes = new Map(this.valid().map(row => [row.origin, row.code]));
    for (const [origin, code] of this.pending()) {
      if (code) codes.set(origin, code);
      else codes.delete(origin);
    }
    return codes;
  });
  private readonly leading = signal(false);
  private readonly visible = signal(!this.document.hidden);
  /** 本人在这个标签页里断开的：重新打开桌面才会再自动连。 */
  private readonly paused = signal<ReadonlySet<string>>(new Set());
  private readonly attempts = new Map<string, number>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor() {
    const lifetime = new AbortController();
    const detach = this.gateways.attachMemory(this);
    inject(DestroyRef).onDestroy(() => {
      detach();
      lifetime.abort();
      for (const timer of this.timers.values()) clearTimeout(timer);
    });
    this.document.addEventListener(
      'visibilitychange',
      () => {
        this.attempts.clear();
        this.visible.set(!this.document.hidden);
      },
      { signal: lifetime.signal }
    );
    void this.lead(lifetime.signal).catch(() => undefined);
    effect(() => {
      const connected = this.gateways.status().filter(({ state }) => state === 'connected');
      const wanted =
        this.leading() && this.visible() ? [...this.codes().keys()].filter(origin => this.idle(origin)) : [];
      untracked(() => this.follow(new Set(wanted), connected));
    });
    this.forgetRemoved();
  }

  remembers(origin: string): boolean {
    return this.codes().has(origin);
  }

  /** 本人在这个标签页里断开了，应用也不要自己连回去。 */
  held(origin: string): boolean {
    return this.paused().has(origin);
  }

  /** 这个目标现在是什么情况。 */
  presence(origin: string): GatewayPresence {
    const state = this.gateways.status().find(({ address }) => address === origin)?.state;
    if (state) return state;
    if (!this.remembers(origin)) return 'unpaired';
    if (this.paused().has(origin)) return 'disconnected';
    return this.leading() ? 'connecting' : 'elsewhere';
  }

  recall(origin: string): string | undefined {
    return untracked(this.codes).get(origin);
  }

  remember(origin: string, code: string): void {
    const target = untracked(this.registered).find(({ address }) => address === origin);
    if (!target || !isLoopbackGatewayOrigin(origin) || !CODE.test(code) || this.recall(origin) === code) return;
    void this.save(origin, code, rows => [
      { targetId: target.id, origin, code },
      ...rows.filter(row => row.origin !== origin)
    ]);
  }

  /** 网关不认这个码了：本人在 Mica 里换过。期间记下的新码不动。 */
  forget(origin: string, code?: string): void {
    const known = this.recall(origin);
    if (known === undefined || (code !== undefined && known !== code)) return;
    void this.save(origin, null, rows =>
      rows.filter(row => row.origin !== origin || (code !== undefined && row.code !== code))
    );
  }

  /** 本人要求连接：带着新配对码，或者接着用记住的。别的桌面正连着的话，由这里接手。 */
  connect(origin: string, code = ''): boolean {
    this.paused.update(paused => new Set([...paused].filter(item => item !== origin)));
    this.attempts.delete(origin);
    return this.gateways.connectDesktop(origin, code);
  }

  /** 断开后不自动重连；配对码还记着，再点「连接」就行。 */
  disconnect(origin: string): void {
    this.paused.update(paused => new Set(paused).add(origin));
    this.gateways.disconnectDesktop(origin);
  }

  /** 写不进本地库时，这个标签页里仍按改过的算。 */
  private async save(origin: string, code: string | null, update: Update): Promise<void> {
    this.pending.update(pending => new Map(pending).set(origin, code));
    if (!(await this.write(update))) return;
    this.pending.update(pending => {
      const next = new Map(pending);
      if (next.get(origin) === code) next.delete(origin);
      return next;
    });
  }

  private write(update: Update): Promise<boolean> {
    return this.preferences
      .update(GATEWAY_PAIRINGS_KEY, present, value => update(readRows(value)))
      .then(
        () => true,
        (error: unknown) => {
          console.warn('Gateway pairing could not be saved', error);
          return false;
        }
      );
  }

  private lead(signal: AbortSignal): Promise<void> {
    return navigator.locks.request(AUTO_CONNECT_LOCK, { signal }, () => {
      this.leading.set(true);
      return new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    });
  }

  private idle(origin: string): boolean {
    const state = this.gateways.status().find(({ address }) => address === origin)?.state;
    return !this.paused().has(origin) && !SETTLED.includes(state);
  }

  /** 第一次马上连，之后越隔越久；连上就从头算。 */
  private follow(wanted: ReadonlySet<string>, connected: readonly { readonly address: string }[]): void {
    for (const { address } of connected) this.attempts.delete(address);
    for (const [origin, timer] of this.timers) {
      if (wanted.has(origin)) continue;
      clearTimeout(timer);
      this.timers.delete(origin);
    }
    for (const origin of wanted) {
      if (this.timers.has(origin)) continue;
      const attempt = this.attempts.get(origin) ?? 0;
      const wait = attempt ? Math.min(MAX_RETRY_MS, 1000 * 2 ** attempt) : 0;
      this.timers.set(
        origin,
        setTimeout(() => {
          this.timers.delete(origin);
          this.attempts.set(origin, attempt + 1);
          this.gateways.connectDesktop(origin);
        }, wait)
      );
    }
  }

  /** 登记删掉了，配对码也删掉；别的标签页删的也一样。 */
  private forgetRemoved(): void {
    effect(() => {
      const valid = this.valid();
      const removed = this.stored().filter(row => !valid.includes(row));
      if (!removed.length) return;
      const gone = (row: GatewayPairing) =>
        removed.some(({ targetId, origin }) => targetId === row.targetId && origin === row.origin);
      void this.write(rows => rows.filter(row => !gone(row)));
    });
  }
}
