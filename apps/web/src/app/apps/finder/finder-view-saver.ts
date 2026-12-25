import type { FinderViewSettings } from './finder-model';

/** 拖滑块时等停下来再写的毫秒数。 */
const SLIDER_SAVE_DELAY = 250;

/**
 * 决定目录的视图设置什么时候写进偏好库。
 *
 * 换视图、换排序是一次点选，马上写：晚写的话，点完就关窗或刷新页面，这次改动就没了。
 * 拖滑块会连着改很多次，等停下来只写最后一次；关窗前由 {@link flush} 把还没写的写掉。
 */
export class FinderViewSaver {
  private pending: { readonly key: string; readonly settings: FinderViewSettings } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly write: (key: string, settings: FinderViewSettings) => void) {}

  /** 马上写。同一个目录还没写的旧值作废，别的目录的先写掉。 */
  save(key: string, settings: FinderViewSettings): void {
    this.hold(key, settings);
    this.flush();
  }

  /** 等停下来再写，只写最后一次。 */
  saveSoon(key: string, settings: FinderViewSettings): void {
    this.hold(key, settings);
    this.timer = setTimeout(() => this.flush(), SLIDER_SAVE_DELAY);
  }

  /** 把还没写的写掉；没有就什么都不做。 */
  flush(): void {
    clearTimeout(this.timer);
    const pending = this.pending;
    this.pending = null;
    if (pending) this.write(pending.key, pending.settings);
  }

  private hold(key: string, settings: FinderViewSettings): void {
    if (this.pending && this.pending.key !== key) this.flush();
    clearTimeout(this.timer);
    this.pending = { key, settings };
  }
}
