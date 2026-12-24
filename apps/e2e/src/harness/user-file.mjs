import { expect as playwrightExpect } from 'playwright/test';

const expect = playwrightExpect.configure({ timeout: 15_000 });

/** 经真实终端复制非空文件，作为域名隔离与旧库升级的用户文件；等命令结束再 open，避免忙碌的 shell 丢掉后续输入。 */
export async function copyUserFile(page, helpers, name) {
  await helpers.closeAll();
  await helpers.openTerminal();
  const command = `cp ~/Desktop/prasenx.txt ~/Desktop/${name}`;
  await helpers.runInShell(command);
  await page.waitForFunction(input => {
    const text = document.querySelector('.win[data-app="terminal"] .xterm-rows')?.textContent ?? '';
    return text.includes(input) && /~\$\s*$/.test(text);
  }, command);
  await helpers.desktopIcon(name).waitFor();
  await helpers.runInShell(`open ~/Desktop/${name}`);
  const editor = helpers.win('textedit').locator('[data-te-doc]');
  await expect(editor).toContainText('Scratchpad');
  const body = await editor.innerText();
  await helpers.closeAll();
  return body;
}

/** 从桌面重开验收用的非空文本文件，验证文件体可被应用读回。 */
export async function readUserFile(page, helpers, name) {
  await helpers.closeAll();
  await helpers.desktopIcon(name).dblclick();
  const editor = helpers.win('textedit').locator('[data-te-doc]');
  await expect(editor).not.toBeEmpty();
  return editor.innerText();
}

/**
 * 等 `target` 能接收本机文件。桌面一次只收一批（`FileImport`），条目出现时上一批可能还没收尾，这时再导入会被拒绝。
 * 真实拖放有禁止光标、浏览器也不派发 drop；Playwright 的合成 drop 与 `setInputFiles` 没有这层反馈，要自己等。
 */
export async function acceptsFiles(target) {
  const highlighted = target.page().locator('.file-drop-active');
  await expect(async () => {
    await target.evaluate(node => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([], 'probe.txt'));
      node.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    });
    await expect(highlighted).toHaveCount(1, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
  await target.dispatchEvent('dragleave');
  await expect(highlighted).toHaveCount(0);
}

/** 等 `target` 能接收之后，把本机文件拖放上去。会被拒绝的落点（只读目录）直接用 `target.drop`。 */
export async function dropFiles(target, files, options) {
  await acceptsFiles(target);
  await target.drop({ files }, options);
}
