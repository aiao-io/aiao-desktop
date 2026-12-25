import { expect as playwrightExpect } from 'playwright/test';

import { surgery } from '../harness/database.mjs';

const expect = playwrightExpect.configure({ timeout: 15_000 });
const TABLE = 'desktop$note';
const WRITE_LOCK = 'aiao-desktop-data-write';
const TYPED = 'abcd efgh ijkl';
/** macOS 上 End 只滚动、不移动光标。 */
const LINE_END = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';

/**
 * 新建备忘录后马上打字，一个字都不能丢，也不能打进别的笔记（ADESK-US-116）。
 * 按键与组字都走浏览器的输入管线，发送前不等光标就位：用户点完「新建」就开始打字，不会等。
 */
export const noteTyping = {
  name: 'note-typing',
  description: '新建备忘录后立刻打字、组字与撤销，连着新建几条，以及旧笔记或新笔记没存成时两边的内容',
  keys: [
    'noteTyping.typedAfterClick',
    'noteTyping.typedAfterShortcut',
    'noteTyping.undoStaysInNewNote',
    'noteTyping.compositionSurvivesSaving',
    'noteTyping.newAgainKeepsNotesApart',
    'noteTyping.doubleClickMakesOneNote',
    'noteTyping.keptWhenOldNoteFails',
    'noteTyping.keptWhenCreateFails',
    'noteTyping.keptWhenBothFail',
    'noteTyping.failureLeavesFocusElsewhere'
  ],
  async run(session) {
    const { page, helpers } = session;
    const result = {};
    const sql = (statement, bindings) => surgery(session, db => db.shell.execute(statement, bindings));
    const rows = (statement, bindings) => surgery(session, db => db.shell.rows(statement, bindings));
    const win = helpers.win('notes');
    const doc = win.getByRole('textbox', { name: 'Note content', exact: true });
    const title = doc.locator('h1').first();
    const alert = win.getByRole('alert');
    const button = name => win.getByRole('button', { name, exact: true });
    const newNote = () => win.locator('[data-new2]').click();
    const type = text => page.keyboard.type(text);
    const count = async () => (await rows(`SELECT COUNT(*) FROM "${TABLE}"`))[0][0];
    const stored = text => rows(`SELECT id FROM "${TABLE}" WHERE title = ?`, [text]);
    /** 等标题为 `text` 的笔记写进库，恰好一条；`id` 给了就必须是它。 */
    const expectStored = (text, id) => expect.poll(() => stored(text)).toEqual([[id ?? playwrightExpect.any(String)]]);
    const failWhen = (name, when) =>
      sql(`CREATE TRIGGER ${name} BEFORE ${when} BEGIN SELECT RAISE(ABORT, 'Note storage unavailable'); END`);
    const mayUnload = () => page.evaluate(() => dispatchEvent(new Event('beforeunload', { cancelable: true })));
    /** 选中一条已有的笔记，把光标放到标题末尾。 */
    const editExisting = async id => {
      await win.locator(`[data-id="${id}"]`).click();
      await expect(win.locator('.nt-i.on')).toHaveAttribute('data-id', id);
      await expect(doc).toBeEditable();
      await title.click();
      await page.keyboard.press(LINE_END);
    };
    /** 占着写锁执行 `act`：写库要等放手才开始，打字和写库谁先完成不看机器快慢。 */
    const whileWritesWait = async act => {
      await page.evaluate(
        lock =>
          new Promise(resolve => {
            void navigator.locks.request(
              lock,
              () =>
                new Promise(release => {
                  globalThis.__releaseNoteLock = release;
                  resolve();
                })
            );
          }),
        WRITE_LOCK
      );
      await act();
      await page.evaluate(() => globalThis.__releaseNoteLock());
    };

    /** 等到自动保存的计时器（420 毫秒）已经触发：在页面里计时，页面再忙，先设的也先到。 */
    const autosaveQueued = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 600)));

    await session.openDesktop();
    await helpers.closeAll();
    await helpers.launch('Notes');
    await expect(doc).toBeEditable();
    await newNote();
    await expectStored('New Note');
    const [[oldId]] = await stored('New Note');
    await editExisting(oldId);
    await type(' old');
    await expectStored('New Note old', oldId);

    const before = await count();
    await newNote();
    await type(TYPED);
    await expect(title).toHaveText(`New Note${TYPED}`);
    await expectStored(`New Note${TYPED}`);
    expect(await count()).toBe(before + 1);
    await expectStored('New Note old', oldId);
    result.typedAfterClick = true;

    /* 旧笔记还有没存的改动时用快捷键新建：两条各留各的字。 */
    await editExisting(oldId);
    await type(' edited');
    await page.keyboard.press('Meta+n');
    await type('shortcut');
    await expect(title).toHaveText('New Noteshortcut');
    await expectStored('New Noteshortcut');
    await expectStored('New Note old edited', oldId);
    result.typedAfterShortcut = true;

    /* 撤销只退新笔记里打的字，不会退出旧笔记的内容。慢机器会把一次输入分成几组，所以按到头为止。 */
    await expect(win.locator('.nt-i.on')).toContainText('New Noteshortcut');
    for (let step = 0; step < 12; step++) await page.keyboard.press('ControlOrMeta+z');
    await expect(title).toHaveText('New Note');
    await expect(doc).toBeFocused();
    /* 按住 Shift 时真实键盘送出的是大写 Z；写成小写的话，Linux 上重做到头后会再撤销一步。 */
    for (let step = 0; step < 12; step++) await page.keyboard.press('ControlOrMeta+Shift+Z');
    await expect(title).toHaveText('New Noteshortcut');
    result.undoStaysInNewNote = true;

    /* 组字从新建那一刻开始，跨过写库和列表刷新再上屏：组字被打断会多出一次 compositionend，或者留下拼音。 */
    const cdp = await session.context.newCDPSession(page);
    await page.evaluate(() => {
      globalThis.__composition = [];
      for (const type of ['compositionstart', 'compositionend'])
        addEventListener(type, () => globalThis.__composition.push(type), true);
    });
    const items = await win.locator('.nt-i').count();
    await whileWritesWait(async () => {
      await newNote();
      await cdp.send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 });
    });
    await expect(win.locator('.nt-i')).toHaveCount(items + 1);
    await expect(win.locator('.nt-i').first()).toBeEnabled();
    await cdp.send('Input.imeSetComposition', { text: 'nihao', selectionStart: 5, selectionEnd: 5 });
    await cdp.send('Input.insertText', { text: '你好' });
    await expect(title).toHaveText('New Note你好');
    expect(await page.evaluate(() => globalThis.__composition)).toEqual(['compositionstart', 'compositionend']);
    await expectStored('New Note你好');
    await cdp.detach();
    result.compositionSurvivesSaving = true;

    /* 前一条还在写库就接着新建：打过字的各成一条，字不串到别的笔记里。 */
    await editExisting(oldId);
    const apart = await count();
    await whileWritesWait(async () => {
      await type(' again');
      await page.keyboard.press('Meta+n');
      await type('first');
      await page.keyboard.press('Meta+n');
      await type('second');
      await newNote();
      await type('third');
      await expect(title).toHaveText('New Notethird');
    });
    await expectStored('New Notefirst');
    await expectStored('New Notesecond');
    await expectStored('New Notethird');
    await expectStored('New Note old edited again', oldId);
    expect(await count()).toBe(apart + 3);
    await type(' more');
    await expectStored('New Notethird more');
    result.newAgainKeepsNotesApart = true;

    /* 双击「新建」：第一条还空着，第二下继续用它，光标仍在里面。 */
    const single = await count();
    await whileWritesWait(async () => {
      await win.locator('[data-new2]').dblclick();
      await type('double');
      await expect(title).toHaveText('New Notedouble');
    });
    await expectStored('New Notedouble');
    expect(await count()).toBe(single + 1);
    result.doubleClickMakesOneNote = true;

    /* 旧笔记没存上：新笔记留在屏幕上接着打，提示指出是哪一条，点一下就回到它。 */
    await failWhen('fail_old_note', `UPDATE ON "${TABLE}" WHEN NEW.title LIKE '%broken%'`);
    await editExisting(oldId);
    await whileWritesWait(async () => {
      await type(' broken');
      await page.keyboard.press('Meta+n');
      await type('kept');
    });
    await expect(alert).toContainText('New Note old edited again broken');
    await type(' going');
    await expect(title).toHaveText('New Notekept going');
    await expectStored('New Notekept going');
    await expect(alert).toContainText('New Note old edited again broken');
    expect(await mayUnload()).toBe(false);
    await newNote();
    await type('next');
    await expect(title).toHaveText('New Notenext');
    await expectStored('New Notenext');
    await expectStored('New Notekept going');
    /* 刚打完就回去处理旧笔记：这条不等自动保存也写进库。双击时第二下不能点到别的按钮上。 */
    await type(' end');
    await button('Show Unsaved Note').dblclick();
    await expect(title).toHaveText('New Note old edited again broken');
    await expect(alert).toContainText('Local storage could not complete this change');
    await expectStored('New Notenext end');
    await expect(doc).toBeFocused();
    /* 窄窗口里按钮会换行，双击的第二下可能落在「放弃更改」上：不能当成放弃。 */
    await button('Discard Changes').dispatchEvent('click', { detail: 2 });
    await page.waitForTimeout(300);
    await expect(title).toHaveText('New Note old edited again broken');
    /* 屏幕上这条已经报过存不上：新建后照样马上能打字，存储恢复后两条都写进库。 */
    await sql('DROP TRIGGER fail_old_note');
    await whileWritesWait(async () => {
      await newNote();
      await type('recovered');
      await expect(title).toHaveText('New Noterecovered');
    });
    await expectStored('New Noterecovered');
    await expectStored('New Note old edited again broken', oldId);
    await expect(alert).toHaveCount(0);
    expect(await mayUnload()).toBe(true);
    result.keptWhenOldNoteFails = true;

    /* 新笔记没建成：字留在编辑区，重试后写进库。 */
    const unsaved = await count();
    await failWhen('fail_new_note', `INSERT ON "${TABLE}"`);
    await whileWritesWait(async () => {
      await newNote();
      await type('retry');
      /* 停手 0.42 秒后会自动保存一次：等它也排进来、一起失败，否则存储一恢复它就先存好了，没有「重试」可点。 */
      await autosaveQueued();
    });
    await expect(alert).toContainText('Local storage could not complete this change');
    await expect(title).toHaveText('New Noteretry');
    expect(await count()).toBe(unsaved);
    await sql('DROP TRIGGER fail_new_note');
    await button('Retry Save').click();
    await expectStored('New Noteretry');
    await expect(alert).toHaveCount(0);
    await expect(win.locator('.nt-i.on')).toContainText('New Noteretry');

    /* 打过字的那条没建成，后面又开的一条还空着：回到打过字的那条，不留下空笔记。 */
    await failWhen('fail_new_note', `INSERT ON "${TABLE}" WHEN NEW.title LIKE '%rejected%'`);
    await editExisting(oldId);
    await whileWritesWait(async () => {
      await type(' slow');
      await page.keyboard.press('Meta+n');
      await type('rejected');
      await page.keyboard.press('Meta+n');
      await expect(title).toHaveText('New Note');
    });
    await expect(alert).toContainText('Local storage could not complete this change');
    await expect(title).toHaveText('New Noterejected');
    await expectStored('New Note old edited again broken slow', oldId);
    expect(await count()).toBe(unsaved + 1);
    await sql('DROP TRIGGER fail_new_note');
    await button('Retry Save').click();
    await expectStored('New Noterejected');
    await expect(alert).toHaveCount(0);
    result.keptWhenCreateFails = true;

    /* 两条都没存上：两边都找得到，恢复后重试一次，两条都写进库。 */
    await failWhen('fail_old_note', `UPDATE ON "${TABLE}" WHEN NEW.title LIKE '%offline%'`);
    await failWhen('fail_new_note', `INSERT ON "${TABLE}"`);
    await editExisting(oldId);
    await whileWritesWait(async () => {
      await type(' offline');
      await page.keyboard.press('Meta+n');
      await type('parked');
    });
    await expect(alert).toContainText('Local storage could not complete this change');
    await expect(title).toHaveText('New Noteparked');
    await button('Show Unsaved Note').dblclick();
    await expect(title).toHaveText('New Note old edited again broken slow offline');
    await expect(doc).toBeFocused();
    await button('Show Unsaved Note').click();
    await expect(title).toHaveText('New Noteparked');
    await win.locator(`[data-id="${oldId}"]`).click();
    await expect(title).toHaveText('New Note old edited again broken slow offline');
    expect(await mayUnload()).toBe(false);
    await sql('DROP TRIGGER fail_old_note');
    await sql('DROP TRIGGER fail_new_note');
    await button('Retry Save').click();
    await expectStored('New Note old edited again broken slow offline', oldId);
    await expectStored('New Noteparked');
    await expect(alert).toHaveCount(0);
    expect(await mayUnload()).toBe(true);
    result.keptWhenBothFail = true;

    /* 新建后没打字就去别处输入：没建成时回到原来的笔记，但不把焦点抢回来。 */
    const query = page.locator('#spot [data-sq]');
    await failWhen('fail_new_note', `INSERT ON "${TABLE}"`);
    await whileWritesWait(async () => {
      await newNote();
      await page.keyboard.press('Meta+Space');
      await expect(query).toBeFocused();
      await type('else');
    });
    await expect(win.locator('[role="alert"]')).toContainText('Local storage could not complete this change');
    await expect(win.locator('.nt-i.on')).toHaveAttribute('data-id', oldId);
    await type('where');
    await expect(query).toHaveValue('elsewhere');
    await page.keyboard.press('Escape');
    await sql('DROP TRIGGER fail_new_note');
    result.failureLeavesFocusElsewhere = true;

    await helpers.closeAll();
    return { noteTyping: result };
  }
};
