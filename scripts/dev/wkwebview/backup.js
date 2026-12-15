(() => {
  const report = details =>
    window.webkit.messageHandlers.probe.postMessage({
      origin: location.origin,
      language: document.documentElement.lang,
      ...details
    });
  const params = new URL(location.href).searchParams;
  // 期限与 360cc87 相同：每次页面加载 20 秒（含开机）。另外不越过进程级的 28 秒（probe.mjs 外层 30 秒时限之前），
  // 恢复后的重载页在这之前也能自己报告，而不是被外层一声不响地杀掉。
  const probeStart = Number(params.get('probeStart')) || Date.now();
  const deadline = Math.min(performance.now() + 20000, performance.now() + (probeStart + 28000 - Date.now()));
  const zh = navigator.language.startsWith('zh');
  // 恢复计时：各事件距进程开始的毫秒数，存进 sessionStorage，恢复后的重载页接着记，报告时一并带上。
  const TIMELINE = `aiao-probe-timeline:${probeStart}`;
  const timeline = JSON.parse(sessionStorage.getItem(TIMELINE) ?? '[]');
  const mark = (event, detail) => {
    if (timeline.some(entry => entry.event === event && entry.page === performance.timeOrigin)) return;
    timeline.push({ event, at: Date.now() - probeStart, page: performance.timeOrigin, ...(detail ? { detail } : {}) });
    sessionStorage.setItem(TIMELINE, JSON.stringify(timeline));
  };
  const timelineReport = () =>
    timeline.map(({ page, ...entry }) => ({ ...entry, load: Math.round(page - probeStart) }));
  mark('script');
  addEventListener('pagehide', () => mark('pagehide'));
  // 恢复在专用 Worker 里做：记下它被创建和回复的时刻，回复里带着 Worker 内各阶段（读归档、写库、校验……）的计时。
  const NativeWorker = window.Worker;
  window.Worker = class extends NativeWorker {
    constructor(url, options) {
      super(url, options);
      const name = options?.name ?? '';
      if (!name.startsWith('aiao-desktop-restore')) return;
      mark(`${name}:created`);
      this.addEventListener('message', event => mark(`${name}:replied`, event.data?.timings ?? event.data));
    }
  };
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
      mark('choose');
      input.click();
    }
    if (step === 'confirm') {
      const confirm = confirmation();
      const button = confirm?.querySelector('.pri');
      if (!confirm?.textContent.includes(restoreFrom) || !button || button.disabled) return;
      step = 'wait';
      mark('confirm');
      button.click();
    }
    if (step === 'verify' && finderReady()) {
      const names = [...document.querySelectorAll('.win[data-app="finder"] [data-rename-anchor]')].map(node =>
        node.textContent.trim()
      );
      if (!names.includes(folder) || names.includes(absent)) return;
      mark('verified');
      report({ completed: true, reload, restoredFolder: folder, timeline: timelineReport() });
    }
  }

  globalThis.__aiaoNativeDesktopProbe = () => {
    if (finderReady()) mark('finder');
    if (performance.now() >= deadline) {
      report({
        completed: false,
        step,
        booting: !finderReady(),
        status: document.querySelector(`${panel} [role="status"]`)?.textContent,
        timeline: timelineReport()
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
