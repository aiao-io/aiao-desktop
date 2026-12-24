import { focusDocumentStart, focusInfo, focusReaches } from '../harness/a11y.mjs';
import { content, missingFrom, regionsOf } from './judge.mjs';

/** V08 的长列表：Downloads 里要有多于一屏的条目。 */
export const LONG_LIST = 60;
const MAX_STOPS = 120;

const inDock = name => focus => focus.region === 'dock' && focus.name === name;
const inMenubar = name => focus => focus.region === 'menubar' && focus.name === name;
const inWindow = app => focus => focus.region === 'window' && focus.app === app;
const isOption = focus => focus.region === 'window' && focus.role === 'option';
const place = focus => (focus ? `${focus.region}/${focus.role ?? focus.tag}/${focus.name}` : '页面之外');
const unless = (passed, message) => (passed ? [] : [message]);

/** 带着 VoiceOver 走页面：按键、听播报、记焦点。一步里的每次按键都留下原文。 */
export class Walk {
  entries = [];

  constructor(page, voice) {
    this.page = page;
    this.voice = voice;
  }

  async record(input, spoken) {
    const focus = await this.focus();
    const entry = {
      input,
      spoken,
      focus: focus && { region: focus.region, app: focus.app, role: focus.role, tag: focus.tag, name: focus.name }
    };
    const missing = missingFrom(entry.focus, spoken);
    if (missing.length) {
      entry.missing = missing;
      entry.reread = await this.voice.describe();
      entry.unread = missingFrom(entry.focus, entry.reread);
    }
    this.entries.push(entry);
    return entry;
  }

  /** 键盘焦点；焦点在组合框上而当前项由 aria-activedescendant 指定时，读屏念的是那一项。 */
  async focus() {
    const focus = await focusInfo(this.page);
    const active = await this.page.evaluate(() => {
      const id = document.activeElement?.getAttribute('aria-activedescendant');
      const option = id ? document.getElementById(id) : null;
      return (
        option && { role: option.getAttribute('role'), name: option.getAttribute('aria-label') ?? option.textContent }
      );
    });
    return focus && active ? { ...focus, role: active.role, name: active.name.replace(/\s+/g, ' ').trim() } : focus;
  }

  press = async key => this.record(key, await this.voice.press(key));

  /** 输入时读屏回显的是字符，不会再念一遍输入框，所以只留原文，不按名称与角色判定。 */
  async type(text) {
    const entry = { input: `输入 ${text}`, spoken: await this.voice.type(text), focus: await this.focus() };
    this.entries.push(entry);
    return entry;
  }

  /** 不听途中的播报，走到满足条件的停靠点；到了之后退一步再进，把这一个完整听下来。 */
  async travel(reached, key = 'Tab') {
    const back = key === 'Tab' ? 'Shift+Tab' : 'Tab';
    for (let stop = 0; stop < MAX_STOPS; stop++) {
      await this.move(key);
      const focus = await focusInfo(this.page);
      if (!focus || !reached(focus)) continue;
      await this.move(back);
      return this.press(key);
    }
    throw new Error(`按了 ${MAX_STOPS} 次 ${key} 仍没有到达目标，停在 ${place(await focusInfo(this.page))}`);
  }

  async move(key) {
    const before = place(await focusInfo(this.page));
    await this.voice.tap(key);
    const deadline = Date.now() + 600;
    while (Date.now() < deadline && place(await focusInfo(this.page)) === before) await this.page.waitForTimeout(20);
  }

  /** 逐个停靠点听过去，直到满足条件。 */
  async listenUntil(reached, key = 'Tab') {
    for (let stop = 0; stop < MAX_STOPS; stop++) {
      const entry = await this.press(key);
      if (entry.focus && reached(entry.focus)) return entry;
    }
    throw new Error(`按了 ${MAX_STOPS} 次 ${key} 仍没有到达目标`);
  }

  fromStart = () => focusDocumentStart(this.page);

  /** 从菜单栏选一条命令：到标题、向下打开、逐条向下、回车。 */
  async choose(menu, command) {
    await this.fromStart();
    await this.travel(inMenubar(menu));
    await this.listenUntil(focus => focus.name.startsWith(command), 'ArrowDown');
    return this.press('Enter');
  }

  /** 前台窗口、菜单栏上的应用名、所有没关的窗口。 */
  desktop() {
    return this.page.evaluate(() => {
      const windows = [...document.querySelectorAll('.win:not(.closing)')];
      const front = windows.find(
        node => node.classList.contains('front') && node.getAttribute('aria-hidden') !== 'true'
      );
      return {
        front: front?.dataset.app ?? null,
        title: front?.getAttribute('aria-label') ?? null,
        menubar: document.querySelectorAll('#menubar [role="menuitem"]')[1]?.textContent.trim() ?? null,
        count: windows.length,
        overlay:
          document.querySelector('#lpad:not(.out)') ? 'launchpad'
          : document.querySelector('#spot') ? 'spotlight'
          : null
      };
    });
  }

  /** 等桌面到达某个状态；返回最后看到的状态，由调用方判断。 */
  async settle(reached) {
    const deadline = Date.now() + 5_000;
    let state = await this.desktop();
    while (!reached(state) && Date.now() < deadline) {
      await this.page.waitForTimeout(100);
      state = await this.desktop();
    }
    return state;
  }
}

const heard = entry => content([...entry.spoken, ...(entry.reread ?? [])]);
const says = (entry, pattern, what) => unless(pattern.test(heard(entry)), `播报里没有${what}：${heard(entry)}`);
const lands = (entry, reached, where) =>
  unless(Boolean(entry.focus) && reached(entry.focus), `焦点应在${where}，实际 ${place(entry.focus)}`);

/** 从 Dock 打开（或调到前台）一个应用。 */
async function fromDock(walk, name, app) {
  await walk.travel(inDock(name));
  const entry = await walk.press('Enter');
  return { entry, state: await walk.settle(({ front }) => front === app) };
}

/**
 * 从 Dock 图标打开启动台。`last phrase` 只留最后一句，开场播报偶尔还没取到就被随后的操作提示替换，复读又只念焦点所在的
 * 输入框；只取到提示时收起再打开一次，按第二次判定，两次的原文都留在回执里。
 */
async function openLaunchpad(walk) {
  const first = await walk.press('Enter');
  if (!first.spoken.length || content(first.spoken)) return first;
  first.note = '开场播报被操作提示替换，没有取到；收起启动台再打开一次';
  await walk.press('Escape');
  /* 关闭动画期间不接受再次打开，等节点移除。 */
  await walk.page.locator('#lpad').waitFor({ state: 'detached' });
  return walk.press('Enter');
}

/** 循环切换：先试快捷键，没有到达页面就走菜单里的同一命令。 */
async function cycleWindows(walk, from) {
  const changed = ({ title }) => title !== from;
  const shortcut = await walk.press('Meta+Backquote');
  const state = await walk.settle(changed);
  if (changed(state)) return { entry: shortcut, state };
  /* 按键没有到达页面，没有播报是应当的，不算漏报。 */
  delete shortcut.missing;
  delete shortcut.unread;
  shortcut.note = '⌘` 没有让页面切换窗口（被系统或浏览器占用），改走 Window 菜单里的同一命令';
  const entry = await walk.choose('Window', 'Cycle Through Windows');
  return { entry, state: await walk.settle(changed) };
}

async function closeFinderWindow(walk) {
  const { count } = await walk.desktop();
  const entry = await walk.choose('File', 'Close Window');
  return { entry, state: await walk.settle(state => state.count === count - 1) };
}

/** VOICEOVER.md 的 V01～V14。`run` 返回问题清单；每次按键的名称与角色另由 {@link Walk.record} 判定。 */
export const STEPS = [
  {
    id: 'V01',
    title: 'Tab 进入菜单栏',
    async run(walk) {
      await walk.fromStart();
      return [
        ...lands(await walk.press('Tab'), inMenubar('Apple'), 'Apple 菜单'),
        ...lands(await walk.press('Tab'), inMenubar('Finder'), '当前应用菜单')
      ];
    }
  },
  {
    id: 'V02',
    title: '左右切换菜单标题，向下打开，Esc 回到标题',
    async run(walk) {
      const title = await walk.press('ArrowRight');
      const opened = await walk.press('ArrowDown');
      const next = await walk.press('ArrowRight');
      const closed = await walk.press('Escape');
      return [
        ...lands(title, inMenubar('File'), 'File 菜单标题'),
        ...says(opened, /menu File|File expanded/, '打开的是 File 菜单'),
        ...unless(/expanded/.test([opened, next].map(heard).join(' ')), '两次打开菜单都没有念展开状态'),
        ...lands(closed, inMenubar('Edit'), 'Edit 菜单标题'),
        ...says(closed, /collapsed/, '收起状态')
      ];
    }
  },
  {
    id: 'V03',
    title: 'Tab 走完菜单栏、Finder 窗口，到 Dock',
    async run(walk) {
      await walk.fromStart();
      await walk.listenUntil(inDock('Launchpad'));
      const regions = regionsOf(walk.entries).join(' → ');
      const titled = walk.entries.some(entry => /Steve Jobs.*dialog/.test(heard(entry)));
      return [
        ...unless(regions === 'menubar → window → dock', `经过的区域是 ${regions}`),
        ...unless(titled, '走进 Finder 窗口时没有念窗口标题与对话框角色')
      ];
    }
  },
  {
    id: 'V04',
    title: '从 Dock 打开启动台',
    async run(walk) {
      const opened = await openLaunchpad(walk);
      const walked = [opened];
      for (const key of ['Tab', 'Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab'])
        walked.push(await walk.press(key));
      return [
        ...says(opened, /Launchpad.*dialog/, '启动台对话框'),
        ...unless(regionsOf(walked).join() === 'launchpad', `Tab 离开了启动台：${regionsOf(walked).join(' → ')}`)
      ];
    }
  },
  {
    id: 'V05',
    title: '在启动台输入 Notes 并打开',
    async run(walk) {
      await walk.type('Notes');
      const opened = await walk.press('Enter');
      const state = await walk.settle(({ front, overlay }) => front === 'notes' && !overlay);
      return [
        ...unless(state.front === 'notes' && !state.overlay, `前台是 ${state.front}，浮层 ${state.overlay}`),
        ...lands(opened, inWindow('notes'), 'Notes 窗口里'),
        ...says(opened, /Notes dialog/, 'Notes 窗口的标题与对话框角色')
      ];
    }
  },
  {
    id: 'V06',
    title: '从菜单栏打开 Spotlight，输入 Finder，Esc 回到入口',
    async run(walk) {
      await walk.fromStart();
      await walk.travel(inMenubar('Spotlight'));
      const opened = await walk.press('Enter');
      const typed = await walk.type('Finder');
      const moved = await walk.press('ArrowDown');
      const back = await walk.press('ArrowUp');
      const closed = await walk.press('Escape');
      return [
        ...says(opened, /expanded combo box/, '搜索框的展开状态'),
        ...says(typed, /Finder.*Application/, '第一条结果的名称与类别'),
        ...says(moved, /selected/, '结果的选中状态'),
        ...says(back, /Finder, Application/, '移回来的 Finder 结果'),
        ...lands(closed, inMenubar('Spotlight'), 'Spotlight 入口按钮')
      ];
    }
  },
  {
    id: 'V07',
    title: '从 Dock 打开 Finder',
    async run(walk) {
      const { entry: opened, state } = await fromDock(walk, 'Finder', 'finder');
      return [
        ...unless(
          state.front === 'finder' && state.menubar === 'Finder',
          `前台是 ${state.front}，菜单栏是 ${state.menubar}`
        ),
        ...lands(opened, inWindow('finder'), 'Finder 窗口里'),
        ...says(opened, /Steve Jobs/, '当前位置')
      ];
    }
  },
  {
    id: 'V08',
    title: '目录列表：移动、改名、取消、打开，越过首屏',
    async run(walk) {
      await walk.fromStart();
      await walk.travel(isOption);
      await walk.press('ArrowRight');
      const downloads = await walk.press('ArrowRight');
      const renaming = await walk.press('Enter');
      const cancelled = await walk.press('Escape');
      const entered = await walk.press('Meta+ArrowDown');
      const state = await walk.settle(({ title }) => title === 'Downloads');
      const found = [
        ...lands(downloads, focus => isOption(focus) && focus.name.startsWith('Downloads'), 'Downloads 条目'),
        ...says(renaming, /edit text/, '名字输入框'),
        ...lands(cancelled, isOption, '条目'),
        ...unless(state.title === 'Downloads', `⌘↓ 之后窗口标题是 ${state.title}`),
        ...lands(entered, isOption, '新目录的条目')
      ];
      const last = [];
      /* 图标视图一行 6 个，从第 1 个往下 9 行到第 55 个，早已越过首屏。 */
      for (let row = 0; row < 9; row++) last.push(await walk.press('ArrowDown'));
      const total = new RegExp(`\\(\\d+ of ${LONG_LIST}\\)`);
      return [...found, ...last.flatMap(entry => says(entry, total, `「第几项，共 ${LONG_LIST} 项」`))];
    }
  },
  {
    id: 'V09',
    title: 'Go 菜单选 Desktop',
    async run(walk) {
      const chosen = await walk.choose('Go', 'Desktop');
      const state = await walk.settle(({ title }) => title === 'Desktop');
      return [
        ...unless(state.title === 'Desktop', `选中 Desktop 之后窗口标题是 ${state.title}`),
        ...lands(chosen, inWindow('finder'), 'Finder 窗口里')
      ];
    }
  },
  {
    id: 'V10',
    title: '用菜单关闭 Finder 窗口',
    async run(walk) {
      const { entry, state } = await closeFinderWindow(walk);
      return [
        ...unless(
          state.front === 'notes' && state.menubar === 'Notes',
          `前台是 ${state.front}，菜单栏是 ${state.menubar}`
        ),
        ...lands(entry, inWindow('notes'), '下一个窗口（Notes）里')
      ];
    }
  },
  {
    id: 'V11',
    title: '同一应用的两个窗口之间循环切换',
    async run(walk) {
      await fromDock(walk, 'Finder', 'finder');
      await walk.choose('Go', 'Desktop');
      await walk.settle(({ title }) => title === 'Desktop');
      await walk.choose('File', 'New Finder Window');
      const opened = await walk.settle(({ title }) => title === 'Steve Jobs');
      const { entry, state } = await cycleWindows(walk, opened.title);
      return [
        ...unless(opened.title === 'Steve Jobs', `新窗口的标题是 ${opened.title}`),
        ...unless(
          state.title === 'Desktop' && state.menubar === 'Finder',
          `前台是 ${state.title}，菜单栏是 ${state.menubar}`
        ),
        ...lands(entry, inWindow('finder'), '新的前台窗口里'),
        ...says(entry, /Desktop/, '新前台窗口的标题')
      ];
    }
  },
  {
    id: 'V12',
    title: '最小化前台窗口，再从 Dock 还原',
    async run(walk) {
      await fromDock(walk, 'Notes', 'notes');
      const minimized = await walk.choose('Window', 'Minimize');
      const handed = await walk.settle(({ front }) => front === 'finder');
      const icon = await walk.travel(inDock('Notes'));
      const restored = await walk.press('Enter');
      const state = await walk.settle(({ front }) => front === 'notes');
      /* 还原有动画，窗口到了前台之后焦点才进去。 */
      await focusReaches(walk.page, inWindow('notes'), 3_000);
      const restoredTo = { focus: await walk.focus() };
      return [
        ...unless(handed.front === 'finder', `最小化之后前台是 ${handed.front}`),
        ...lands(minimized, inWindow('finder'), '接手的 Finder 窗口里'),
        ...says(icon, /Running/i, 'Dock 图标的运行状态'),
        ...unless(state.front === 'notes', `还原之后前台是 ${state.front}`),
        ...lands(restoredTo, inWindow('notes'), '还原的窗口里'),
        ...says(restored, /Notes/, '还原后的窗口标题')
      ];
    }
  },
  {
    id: 'V13',
    title: '关闭最后一个窗口，再重新打开',
    async run(walk) {
      await walk.choose('Notes', 'Quit Notes');
      await walk.settle(({ front }) => front === 'finder');
      await closeFinderWindow(walk);
      const { entry, state } = await closeFinderWindow(walk);
      const reopened = await walk.press('Enter');
      const after = await walk.settle(({ count }) => count === 1);
      return [
        ...unless(state.count === 0, `还有 ${state.count} 个窗口`),
        ...lands(entry, inDock('Finder'), '所属应用的 Dock 图标'),
        ...unless(after.front === 'finder', `Enter 之后前台是 ${after.front}`),
        ...lands(reopened, inWindow('finder'), '重新打开的窗口里')
      ];
    }
  },
  {
    id: 'V14',
    title: 'Shift+Tab 从 Dock 反向走回菜单栏',
    async run(walk) {
      await walk.travel(inDock('Launchpad'));
      await walk.listenUntil(inMenubar('Apple'), 'Shift+Tab');
      const regions = regionsOf(walk.entries).join(' → ');
      return unless(regions === 'dock → window → menubar', `经过的区域是 ${regions}`);
    }
  }
];

/** 跑一步：自己的断言，加上每次按键都要念出名称与角色。 */
export async function runStep(step, page, voice) {
  const walk = new Walk(page, voice);
  const problems = [];
  let interrupted = false;
  try {
    problems.push(...(await step.run(walk)));
  } catch (error) {
    interrupted = true;
    problems.push(`中途出错：${error.message}`);
  }
  const unread = walk.entries.filter(entry => entry.unread?.length);
  problems.push(...unread.map(entry => `${entry.input} → ${place(entry.focus)}：${entry.unread.join('，')}`));
  return {
    id: step.id,
    title: step.title,
    passed: problems.length === 0,
    interrupted,
    problems,
    rereads: walk.entries.filter(entry => entry.missing).length,
    entries: walk.entries
  };
}
