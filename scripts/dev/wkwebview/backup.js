(() => {
  const report = details =>
    window.webkit.messageHandlers.probe.postMessage({
      origin: location.origin,
      language: document.documentElement.lang,
      ...details
    });
  const BOOT_MS = 30_000;
  const ACTION_MS = 20_000;
  // 确认后单独计时：恢复 Worker 自身有 120 秒，另留 10 秒给校验、切换和重载。
  const RESTORE_MS = 130_000;
  let startedAt = null;
  const zh = navigator.language.startsWith('zh');
  const params = new URL(location.href).searchParams;
  const restoreFrom = params.get('restoreFrom');
  const folder = params.get('folder');
  const absent = params.get('absent');
  const reload = performance.getEntriesByType('navigation')[0]?.type === 'reload';
  const finderReady = () => document.querySelector('.win[data-app="finder"] .finder-layout');
  const panel = 'app-backup-panel';
  const confirmation = () => document.querySelector(`${panel} [data-restore-confirm]`);
  let step = restoreFrom && reload ? 'verify' : 'launchpad';

  function restore() {
    if (step === 'choose') {
      const input = document.querySelector(`${panel} input[type="file"]`);
      if (!input || input.disabled) return;
      step = 'confirm';
      input.click();
    }
    if (step === 'confirm') {
      const confirm = confirmation();
      const button = confirm?.querySelector('.pri');
      if (!confirm?.textContent.includes(restoreFrom) || !button || button.disabled) return;
      step = 'restoring';
      startedAt = performance.now();
      button.click();
    }
    if (step === 'verify' && finderReady()) {
      const names = [...document.querySelectorAll('.win[data-app="finder"] [data-rename-anchor]')].map(node =>
        node.textContent.trim()
      );
      if (!names.includes(folder) || names.includes(absent)) return;
      report({ completed: true, reload, restoredFolder: folder });
    }
  }

  globalThis.__aiaoNativeDesktopProbe = () => {
    const now = performance.now();
    if (startedAt === null && finderReady()) startedAt = now;
    if (startedAt === null) {
      if (now >= BOOT_MS) report({ completed: false, step, booting: true, reload, title: document.title });
      return;
    }
    const timeoutMs = step === 'restoring' ? RESTORE_MS : ACTION_MS;
    if (now - startedAt >= timeoutMs) {
      report({
        completed: false,
        step,
        elapsedMs: Math.round(now - startedAt),
        timeoutMs,
        status: document.querySelector(`${panel} [role="status"]`)?.textContent
      });
      return;
    }
    if (step === 'launchpad') {
      const launcher = document.querySelector('#dock .di[data-app="launchpad"]');
      if (!launcher || !finderReady()) return;
      launcher.click();
      step = 'search';
    }
    if (step === 'search') {
      const search = document.querySelector('#lpad [data-lq]');
      if (!search) return;
      search.value = zh ? '磁盘工具' : 'Disk Utility';
      search.dispatchEvent(new InputEvent('input', { bubbles: true }));
      step = 'open';
    }
    if (step === 'open') {
      const tile = document.querySelector('#lpad .app[data-app="diskutil"]');
      if (!tile) return;
      tile.click();
      step = restoreFrom ? 'choose' : 'export';
    }
    if (step === 'export') {
      const button = [...document.querySelectorAll(`${panel} button`)].find(node =>
        ['导出备份', 'Export Backup'].includes(node.textContent.trim())
      );
      if (!button || button.disabled) return;
      button.click();
      step = 'wait';
    }
    if (restoreFrom) restore();
    const error = document.querySelector(`${panel} [role="alert"]`);
    if (error?.textContent)
      report({ completed: false, step, confirmationVisible: Boolean(confirmation()), error: error.textContent.trim() });
  };
})();
