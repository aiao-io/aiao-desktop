/**
 * 打开事件编辑器后把焦点交给它自己的标题输入框。只在编辑器内还没有焦点时才动：弹出层打开后会延迟一拍再聚焦，
 * 那时用户（或自动化）可能已经在填地点、备注，抢走焦点会让后面的键入落进标题。
 *
 * @param host 编辑器组件的宿主元素
 */
export function focusTitleUnlessEditing(host: HTMLElement): void {
  const active = host.ownerDocument.activeElement;
  if (active && active !== host && host.contains(active)) return;
  host.querySelector<HTMLElement>('.ce-name')?.focus();
}
