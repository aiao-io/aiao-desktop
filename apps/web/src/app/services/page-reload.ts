import { DOCUMENT } from '@angular/common';
import { inject, Injectable } from '@angular/core';

/**
 * 重新载入页面，不再询问未保存的内容。只在用户已经对全部内容答复过之后用：每个窗口都问过了，或刚确认抹掉全部数据。
 * 这时窗口可能还没拆完，它们的离开确认会再问一次，还可能把用户留在一个已经没有数据的桌面上。
 * 还有窗口没问过时用普通的重新载入。
 *
 * 同一事件的监听按登记先后触发，所以由桌面外壳在创建时注入，早于任何应用窗口登记自己的离开确认。
 */
@Injectable({ providedIn: 'root' })
export class PageReload {
  private readonly view = inject(DOCUMENT).defaultView;
  private answered = false;

  constructor() {
    this.view?.addEventListener('beforeunload', event => {
      if (this.answered) event.stopImmediatePropagation();
      this.answered = false;
    });
  }

  withoutAsking(): void {
    this.answered = true;
    this.view?.location.reload();
  }
}
