/**
 * 占住恢复数据用的跨标签页锁，返回放开它的函数。恢复与抹除都先等这把锁，占住它就能让两者停在还没动数据的地方。
 *
 * @param {import('playwright').Page} page 同一来源下的另一个页面；它关掉时锁也随之放开
 */
export async function holdRestoreLock(page) {
  await page.evaluate(
    () =>
      new Promise(held => {
        void navigator.locks.request('aiao-desktop-restore', () => {
          held();
          return new Promise(release => (globalThis.__releaseRestore = release));
        });
      })
  );
  return () => page.evaluate(() => globalThis.__releaseRestore());
}
