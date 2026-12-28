(() => {
  const params = new URL(location.href).searchParams;
  const phase = params.get('nativeProbe');
  const folder = params.get('folder') ?? 'Native Desktop Smoke';
  const absent = params.get('absent');
  const errors = [];
  const finder = '.win[data-app="finder"]';
  const entries = () => [...document.querySelectorAll(`${finder} [role="option"] [data-rename-anchor]`)];
  // 每一步（新建、改名、读回）各有 15 秒；从 Finder 出现才开始计时，桌面开机的时间不算在里面。
  const STEP_MS = 15000;
  // 开机（到 Finder 出现）另有 30 秒，从页面加载算起；到时还没出现就报告卡在开机。
  const BOOT_MS = 30000;
  let deadline = null;
  let state = phase === 'write' ? 'create' : 'verify';
  const advance = next => {
    state = next;
    deadline = performance.now() + STEP_MS;
  };
  const report = details =>
    window.webkit.messageHandlers.probe.postMessage({
      phase,
      state,
      ...details,
      sharedArrayBuffer: typeof SharedArrayBuffer,
      isolated: globalThis.crossOriginIsolated === true,
      errors
    });

  addEventListener('error', event => {
    if (event.message) errors.push(event.message);
  });
  addEventListener('unhandledrejection', event => errors.push(String(event.reason)));

  async function verify() {
    const disk = await navigator.storage.getDirectory();
    const stored = localStorage.getItem('aiao-desktop:data-location');
    const active = stored === null ? null : JSON.parse(stored).active;
    if (active !== null && !/^[a-f0-9]{12}$/u.test(active)) throw new Error('Invalid active desktop generation');
    const suffix = active === null ? '' : `-${active}`;
    const entries = new Map();
    for await (const [name, handle] of disk.entries()) entries.set(name, handle.kind);
    const sqlite = [...entries].find(
      ([name, kind]) => kind === 'file' && name.startsWith(`aiao-desktop${suffix}@`) && name.endsWith('.sqlite')
    );
    report({
      ok: true,
      folder,
      sqlite: sqlite?.[0] ?? null,
      storageEntries: [...entries.keys()].sort(),
      filesDirectory: entries.get(`aiao-desktop-files${suffix}`) === 'directory',
      language: document.documentElement.lang
    });
  }

  globalThis.__aiaoNativeDesktopProbe = () => {
    if (state === 'done') return;
    if (deadline !== null && performance.now() >= deadline) {
      report({
        ok: false,
        visibleEntries: entries().map(node => node.textContent.trim()),
        toast: document.querySelector('#toast')?.textContent.trim() || null
      });
      return;
    }
    const ready = entries().length > 0 && document.querySelector('#dock .di[data-app="finder"]') !== null;
    if (!ready && deadline === null && performance.now() >= BOOT_MS) {
      report({
        ok: false,
        booting: true,
        title: document.title,
        toast: document.querySelector('#toast')?.textContent.trim() || null
      });
      return;
    }
    if (!ready) return;
    deadline ??= performance.now() + STEP_MS;
    if (state === 'create') {
      advance('rename');
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'N',
          code: 'KeyN',
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true
        })
      );
      return;
    }
    if (state === 'rename') {
      const editor = document.querySelector(`${finder} [data-rename-input]`);
      if (!editor) return;
      advance('verify');
      editor.value = folder;
      editor.dispatchEvent(new InputEvent('input', { data: folder, bubbles: true }));
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return;
    }
    const names = entries().map(node => node.textContent.trim());
    if (!names.includes(folder) || (absent && names.includes(absent))) return;
    state = 'done';
    verify().catch(error => report({ ok: false, error: String(error) }));
  };
})();
