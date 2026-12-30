/**
 * 按住 `from` 拖到 (dx, dy) 之外再松手。窗口拖动松手带惯性滑行，最后一步放慢（先停一下再挪一个像素），
 * 松手时指针速度为零，窗口才停在指针到的地方。滑行距离取决于最后两次移动隔了多久：机器一卡能滑出三百多像素，
 * 把窗口带出屏幕，后面按坐标操作的步骤就会落空。
 */
export async function dragBy(page, from, dx, dy) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 10 });
  await page.waitForTimeout(150);
  await page.mouse.move(from.x + dx - Math.sign(dx), from.y + dy - Math.sign(dy));
  await page.mouse.up();
  await page.waitForTimeout(250);
}
