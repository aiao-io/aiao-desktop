/** 现在离开页面会不会先询问：派发一次离开事件，看有没有应用拦它；页面不会真的离开。 */
export const asksBeforeLeaving = page =>
  page.evaluate(() => !globalThis.dispatchEvent(new Event('beforeunload', { cancelable: true })));

/** 记下 `action` 期间浏览器弹出的对话框，一律同意；没有监听时 Playwright 会悄悄同意离开，看不出弹过。 */
export async function dialogsDuring(page, action) {
  const dialogs = [];
  const accept = dialog => {
    dialogs.push(dialog.type());
    return dialog.accept();
  };
  page.on('dialog', accept);
  await action();
  page.off('dialog', accept);
  return dialogs;
}

/** 让下一次抹除或恢复在动数据之前失败：两者都先取 6 个随机字节作新一代数据的编号。 */
export const failNextGeneration = page =>
  page.evaluate(() => {
    const draw = crypto.getRandomValues;
    crypto.getRandomValues = function (array) {
      if (array.length !== 6) return draw.call(this, array);
      delete crypto.getRandomValues;
      throw new Error('Injected generation failure');
    };
  });
