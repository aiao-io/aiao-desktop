import { JSDOM } from 'jsdom';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInContext } from 'node:vm';

const script = await readFile(new URL('./wkwebview/backup.js', import.meta.url), 'utf8');

function backupProbe(t) {
  const dom = new JSDOM(
    `<div class="win" data-app="finder"><div class="finder-layout"></div></div>
     <div id="dock"><button class="di" data-app="launchpad"></button></div>
     <div id="lpad"><input data-lq><button class="app" data-app="diskutil"></button></div>
     <app-backup-panel>
       <input type="file">
       <div data-restore-confirm>http://127.0.0.1:8000<button class="pri" disabled></button></div>
       <div role="status">Restoring</div><div role="alert"></div>
     </app-backup-panel>`,
    { url: 'http://127.0.0.1:8001/?restoreFrom=http://127.0.0.1:8000', runScripts: 'outside-only' }
  );
  const { window } = dom;
  t.after(() => window.close());
  let now = 0;
  let report;
  window.performance.now = () => now;
  window.performance.getEntriesByType = () => [];
  window.webkit = { messageHandlers: { probe: { postMessage: message => (report = message) } } };
  runInContext(script, dom.getInternalVMContext());
  return {
    document: window.document,
    poll(ms) {
      now = ms;
      window.__aiaoNativeDesktopProbe();
      return report;
    }
  };
}

test('WKWebView 恢复从确认时单独计时，覆盖 Worker 的 120 秒，持续轮询不会续期', t => {
  const { document, poll } = backupProbe(t);
  assert.equal(poll(0), undefined);
  document.querySelector('.pri').disabled = false;
  assert.equal(poll(19_000), undefined);
  assert.equal(poll(20_000), undefined);
  assert.equal(poll(19_000 + 120_000), undefined);
  const timeout = poll(19_000 + 130_050);
  assert.equal(timeout.completed, false);
  assert.equal(timeout.step, 'restoring');
  assert.equal(timeout.status, 'Restoring');
  assert.equal(timeout.timeoutMs, 130_000);
  assert.equal(timeout.elapsedMs, 130_050);
});

test('WKWebView 未确认恢复时仍按原来的 20 秒超时', t => {
  const { poll } = backupProbe(t);
  assert.equal(poll(0), undefined);
  assert.equal(poll(20_000).step, 'confirm');
});

test('WKWebView 恢复中遇到错误立即报告，不等恢复超时', t => {
  const { document, poll } = backupProbe(t);
  document.querySelector('.pri').disabled = false;
  assert.equal(poll(0), undefined);
  document.querySelector('[role="alert"]').textContent = 'Restore failed';
  assert.equal(poll(21_000).error, 'Restore failed');
});
