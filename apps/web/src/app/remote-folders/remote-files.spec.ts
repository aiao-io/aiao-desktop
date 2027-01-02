import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DesktopData } from '../data/desktop-data';
import type { FileStamp } from '../services/app-files';
import { Toast } from '../services/toast';
import { configureServices } from '../testing/angular';
import { stubLocks } from '../testing/browser';
import { REMOTE_TARGET, fakePreferences, useFakeRemote } from '../testing/fake-remote-folder';
import { RemoteFiles, type TransferProgress } from './remote-files';
import { RemoteFolderError } from './remote-folder-client';
import { REMOTE_VOLUMES_KEY, RemoteVolumes } from './remote-volumes';

vi.mock('./remote-folder-store', () => import('../testing/fake-remote-folder'));

const ROOT = ['Volumes', 'web'];
const NOTES = [...ROOT, 'notes.txt'];
const SRC = [...ROOT, 'src'];
const MAX = 1000;
const settle = () => vi.advanceTimersByTimeAsync(600);
const bytes = (text: string) => new TextEncoder().encode(text);
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: { problem?: string }) => error.problem ?? error
  );
const idle: TransferProgress = {
  signal: new AbortController().signal,
  expect: () => undefined,
  file: () => () => undefined
};

async function setup({ writable = true } = {}) {
  stubLocks();
  const remote = useFakeRemote({ 'notes.txt': 'hello', src: null, 'src/main.ts': 'code' });
  remote.shares = [{ id: 's', name: 'web', writable }];
  const toast = { show: vi.fn() };
  const mount = { name: 'web', target: REMOTE_TARGET.id, share: 's', writable };
  configureServices([
    RemoteVolumes,
    RemoteFiles,
    { provide: Toast, useValue: toast },
    fakePreferences({ [REMOTE_VOLUMES_KEY]: [mount] }),
    {
      provide: DesktopData,
      useValue: { ready: Promise.resolve(), locationGuard: { location: { databaseName: 'd' } } }
    },
    ...remote.providers
  ]);
  const files = TestBed.inject(RemoteFiles);
  const volumes = TestBed.inject(RemoteVolumes);
  remote.connect();
  await settle();
  volumes.observe(ROOT);
  await settle();
  const open = async (path = NOTES): Promise<{ text: string; stamp: FileStamp; conflict?: boolean }> => {
    const found = await files.snapshot(path, MAX);
    if (found.kind !== 'ok') throw new Error(found.kind);
    return { text: new TextDecoder().decode(found.bytes), stamp: found.stamp, conflict: found.conflict };
  };
  return { remote, files, volumes, toast, open };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  TestBed.resetTestingModule();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('读', () => {
  it('读到内容和版本；没变就不再传；太大和不存在分别说明', async () => {
    const { remote, files, open } = await setup();
    expect(await open()).toMatchObject({ text: 'hello', stamp: { size: 5, remote: 'v1' } });
    expect(await open()).toMatchObject({ text: 'hello' });
    remote.put('big.txt', 'x'.repeat(MAX + 1));
    expect(await files.snapshot([...ROOT, 'big.txt'], MAX)).toEqual({ kind: 'too-large', size: MAX + 1 });
    expect(await files.snapshot([...ROOT, 'none.txt'], MAX)).toEqual({ kind: 'missing' });
    expect(await problem(files.snapshot(SRC, MAX))).toBe('is_directory');
    expect(await files.read(NOTES)).toEqual(bytes('hello'));
    expect(await problem(files.read([...ROOT, 'none.txt']))).toBe('missing');
  });

  it('断线时给出上次读到的内容；没读过的打不开', async () => {
    const { remote, files, open } = await setup();
    await open();
    remote.cut();
    expect((await open()).text).toBe('hello');
    expect(await problem(files.snapshot([...SRC, 'main.ts'], MAX))).toBe('offline');
  });
});

describe('保存', () => {
  it('版本没变才写进去；别处改过时不覆盖，用户选了覆盖才换掉', async () => {
    const { remote, files, open } = await setup();
    const { stamp } = await open();
    const before = vi.fn();
    expect(await files.replace(NOTES, bytes('mine'), stamp, before)).toMatchObject({ kind: 'ok', stamp: { size: 4 } });
    expect(before).toHaveBeenCalledTimes(1);
    expect(remote.text('notes.txt')).toBe('mine');
    remote.put('notes.txt', 'theirs');
    expect(await files.replace(NOTES, bytes('again'), stamp)).toEqual({ kind: 'changed' });
    expect(await files.replace(NOTES, bytes('again'), { modified: 0, size: 1 })).toEqual({ kind: 'changed' });
    expect(remote.text('notes.txt')).toBe('theirs');
    expect(await files.replace(NOTES, bytes('again'), undefined)).toMatchObject({ kind: 'ok' });
    expect(remote.text('notes.txt')).toBe('again');
  });

  it('文件或所在文件夹没了、共享变成只读时说明原因', async () => {
    const { remote, files, open } = await setup();
    const { stamp } = await open();
    remote.items.delete('notes.txt');
    expect(await files.replace(NOTES, bytes('x'), stamp)).toEqual({ kind: 'missing' });
    expect(await files.create([...ROOT, 'gone', 'x.txt'], bytes('x'), false)).toEqual({ kind: 'missing-folder' });
  });

  it('新建时不覆盖同名的；允许覆盖时换掉文件，但不换文件夹', async () => {
    const { remote, files } = await setup();
    expect(await files.create([...ROOT, 'new.txt'], bytes('n'), false)).toMatchObject({ kind: 'ok' });
    expect(await files.create([...ROOT, 'NEW.txt'], bytes('m'), false)).toEqual({ kind: 'exists' });
    expect(await files.create([...ROOT, 'new.txt'], bytes('m'), true)).toMatchObject({ kind: 'ok' });
    expect(await files.create(SRC, bytes('m'), true)).toEqual({ kind: 'exists' });
    expect(remote.text('new.txt')).toBe('m');
  });
});

describe('断线时保存', () => {
  it('先留在本地，重连后上传；窗口里的旧标识还能继续保存', async () => {
    const { remote, files, volumes, toast, open } = await setup();
    const { stamp } = await open();
    remote.cut();
    const first = await files.replace(NOTES, bytes('one'), stamp);
    if (first.kind !== 'ok') throw new Error(first.kind);
    const second = await files.replace(NOTES, bytes('two'), first.stamp);
    if (second.kind !== 'ok') throw new Error(second.kind);
    expect(await files.replace(NOTES, bytes('late'), first.stamp)).toEqual({ kind: 'changed' });
    expect(await files.replace(NOTES, bytes('late'), stamp)).toEqual({ kind: 'changed' });
    expect((await open()).text).toBe('two');
    expect(volumes.unsentIn('web')).toMatchObject([{ state: 'pending', size: 3 }]);
    expect(remote.text('notes.txt')).toBe('hello');

    remote.mend();
    await settle();
    expect(remote.text('notes.txt')).toBe('two');
    expect(volumes.unsentIn('web')).toEqual([]);
    expect(toast.show).toHaveBeenCalledWith('apps.finder.remote.uploaded', { count: 1 });
    expect(await files.replace(NOTES, bytes('three'), second.stamp)).toMatchObject({ kind: 'ok' });
    expect(remote.text('notes.txt')).toBe('three');
  });

  it('两边都改过就标成冲突，两份都留着，等用户选', async () => {
    const { remote, files, volumes, toast, open } = await setup();
    const { stamp } = await open();
    remote.cut();
    await files.replace(NOTES, bytes('mine'), stamp);
    remote.put('notes.txt', 'theirs');
    remote.mend();
    await settle();
    expect(toast.show).toHaveBeenCalledWith('apps.finder.remote.uploadConflicts', { count: 1 });
    expect(volumes.unsentIn('web')).toMatchObject([{ state: 'conflict' }]);
    const conflicted = await open();
    expect(conflicted).toMatchObject({ text: 'mine', conflict: true });
    expect(await files.replace(NOTES, bytes('more'), conflicted.stamp)).toEqual({ kind: 'changed' });
    expect(remote.text('notes.txt')).toBe('theirs');

    await files.replace(NOTES, bytes('more'), undefined);
    expect(remote.text('notes.txt')).toBe('more');
    expect(volumes.unsentIn('web')).toEqual([]);
  });

  it('放弃自己的那份后，显示远程的内容', async () => {
    const { remote, files, volumes, open } = await setup();
    const { stamp } = await open();
    remote.cut();
    await files.replace(NOTES, bytes('mine'), stamp);
    remote.put('notes.txt', 'theirs');
    remote.mend();
    await settle();
    await files.discard(NOTES);
    expect(volumes.unsentIn('web')).toEqual([]);
    expect((await open()).text).toBe('theirs');
  });

  it('看过的文件夹里可以新建文件；没看过的不行，只读共享也不留', async () => {
    const { remote, files, volumes } = await setup();
    remote.cut();
    expect(await files.create([...ROOT, 'new.txt'], bytes('n'), false)).toMatchObject({ kind: 'ok' });
    expect(await files.create(NOTES, bytes('n'), false)).toEqual({ kind: 'exists' });
    expect(await problem(files.create([...SRC, 'x.txt'], bytes('n'), false))).toBe('offline');
    await settle();
    expect(volumes.nodeAt([...ROOT, 'new.txt'])).toMatchObject({ remote: { unsent: 'pending' } });
    expect(await problem(files.rename([...ROOT, 'new.txt'], 'b.txt', 'reject'))).toBe('unsent');
    remote.mend();
    await settle();
    expect(remote.text('new.txt')).toBe('n');

    const readonly = await setup({ writable: false });
    const { stamp } = await readonly.open();
    readonly.remote.cut();
    expect(await problem(readonly.files.replace(NOTES, bytes('x'), stamp))).toBe('offline');
  });

  it('有一个太大传不上去时先留着，后面的照常传', async () => {
    const { remote, files, volumes, toast, open } = await setup();
    const { stamp } = await open();
    const main = [...SRC, 'main.ts'];
    const other = await open(main);
    remote.cut();
    await files.replace(NOTES, bytes('large'), stamp);
    await files.replace(main, bytes('small'), other.stamp);
    const { client } = volumes.machine(REMOTE_TARGET.id)!;
    vi.spyOn(client, 'write').mockRejectedValueOnce(new RemoteFolderError('upload_limit'));
    remote.mend();
    await settle();
    expect(volumes.unsentIn('web')).toMatchObject([{ state: 'pending' }]);
    expect(toast.show).toHaveBeenCalledWith('apps.finder.remote.uploaded', { count: 1 });
  });

  it('重连后又断了就停下，剩下的下次再传', async () => {
    const { remote, files, volumes, toast, open } = await setup();
    const { stamp } = await open();
    remote.cut();
    await files.replace(NOTES, bytes('mine'), stamp);
    const { client } = volumes.machine(REMOTE_TARGET.id)!;
    vi.spyOn(client, 'write').mockRejectedValueOnce(new Error('broken'));
    remote.mend();
    await settle();
    expect(volumes.unsentIn('web')).toMatchObject([{ state: 'pending' }]);
    expect(toast.show).not.toHaveBeenCalled();
  });
});

describe('整理', () => {
  it('新建文件夹：没给名字时避开重名，给了名字就用它', async () => {
    const { remote, files } = await setup();
    expect(await files.makeFolder(ROOT, 'untitled', false)).toBe('untitled');
    await settle();
    expect(await files.makeFolder(ROOT, 'untitled', false)).toBe('untitled 2');
    expect(await files.makeFolder(ROOT, 'docs', true)).toBe('docs');
    expect(await problem(files.makeFolder(ROOT, 'docs', true))).toBe('exists');
    expect(remote.text('docs')).toBeNull();
  });

  it('列表还没更新、名字已被占用时，换下一个名字', async () => {
    const { remote, files } = await setup();
    remote.put('untitled', null);
    remote.put('untitled 2', null);
    expect(await files.makeFolder(ROOT, 'untitled', false)).toBe('untitled 3');
  });

  it('改名：可以只改大小写；同名时按选择拒绝、加序号或换掉', async () => {
    const { remote, files } = await setup();
    remote.put('b.txt', 'b');
    remote.announce();
    await settle();
    expect(await files.rename(NOTES, 'notes.txt', 'reject')).toEqual(NOTES);
    expect(await problem(files.rename(NOTES, 'b.txt', 'reject'))).toBe('exists');
    expect(await files.rename(NOTES, 'b.txt', 'keepBoth')).toEqual([...ROOT, 'b 2.txt']);
    await settle();
    expect(await files.rename([...ROOT, 'b 2.txt'], 'b.txt', 'replace')).toEqual([...ROOT, 'b.txt']);
    expect(remote.text('b.txt')).toBe('hello');
    await settle();
    expect(await files.rename([...ROOT, 'b.txt'], 'B.txt', 'replace')).toEqual([...ROOT, 'B.txt']);
    expect(remote.text('B.txt')).toBe('hello');
  });

  it('移动和复制都在远程电脑上做；不能放进自己里面', async () => {
    const { remote, files } = await setup();
    expect(files.together(NOTES, SRC)).toBe(true);
    expect(files.together(NOTES, ['Desktop'])).toBe(false);
    expect(await files.copyTo(NOTES, SRC)).toEqual([...SRC, 'notes.txt']);
    expect(await files.moveTo(NOTES, ROOT)).toEqual(NOTES);
    expect(await files.moveTo(NOTES, SRC)).toEqual([...SRC, 'notes 2.txt']);
    expect([...remote.items.keys()].sort()).toEqual(['src', 'src/main.ts', 'src/notes 2.txt', 'src/notes.txt']);
    expect(() => files.moveTo(SRC, [...SRC, 'inner'])).toThrow();
    expect(() => files.copyTo(SRC, SRC)).toThrow();
  });

  it('删除前数清楚有多少；别处改过的文件不删', async () => {
    const { remote, files } = await setup();
    expect(await files.summary([NOTES, SRC])).toEqual({ items: 3, bytes: 9, locked: false });
    remote.put('notes.txt', 'changed');
    expect(await problem(files.remove(NOTES))).toBe('conflict');
    await settle();
    await files.remove(NOTES);
    await files.remove(SRC);
    expect(remote.items.size).toBe(0);
  });

  it('删除还没传过去的新文件，只清掉本机的那一份', async () => {
    const { remote, files, volumes } = await setup();
    remote.cut();
    await files.create([...ROOT, 'new.txt'], bytes('n'), false);
    await settle();
    await files.remove([...ROOT, 'new.txt']);
    await settle();
    expect(volumes.nodeAt([...ROOT, 'new.txt'])).toBeNull();
    expect(remote.contents.size).toBe(0);
  });

  it('按名字查找，结果带着各自的位置', async () => {
    const { files } = await setup();
    const found = await files.search(ROOT, 'main', idle.signal);
    expect(found.map(({ path }) => path)).toEqual([[...SRC, 'main.ts']]);
  });
});

describe('跨磁盘复制', () => {
  it('列出整棵树；里面有读不到的或链接时整个拒绝', async () => {
    const { remote, files } = await setup();
    expect(await files.walk(SRC, idle.signal)).toEqual([
      { path: [], folder: true, size: 0 },
      { path: ['main.ts'], folder: false, size: 4 }
    ]);
    expect(await problem(files.walk([...ROOT, 'none'], idle.signal))).toBe('missing');
    remote.put('src/away', null, { link: true });
    expect(await problem(files.walk(SRC, idle.signal))).toBe('linked');
    remote.put('src/away', null, { blocked: 'locked' });
    expect(await problem(files.walk(SRC, idle.signal))).toBe('locked');
  });

  it('下载一个条目，上传一棵树；中途失败时去掉已经传过去的', async () => {
    const { remote, files } = await setup();
    const progress = vi.fn();
    const data = await files.download(
      SRC,
      { path: ['main.ts'], folder: false, size: 4 },
      { ...idle, file: () => progress }
    );
    expect(await data.text()).toBe('code');
    expect(progress).toHaveBeenLastCalledWith(4);
    const items = [
      { path: [], folder: true, size: 0 },
      { path: ['a.txt'], folder: false, size: 1 },
      { path: ['b.txt'], folder: false, size: 1 }
    ];
    expect(await files.upload(ROOT, 'src', items, async () => new Blob(['x']), idle)).toEqual([...ROOT, 'src 2']);
    expect(remote.text('src 2/b.txt')).toBe('x');
    const broken = async ({ path }: { path: readonly string[] }) => {
      if (path[0] === 'b.txt') throw new Error('unreadable');
      return new Blob(['x']);
    };
    await expect(files.upload(ROOT, 'docs', items, broken, idle)).rejects.toThrow('unreadable');
    expect(remote.items.has('docs')).toBe(false);
  });

  it('交给浏览器下载：小文件直接给，大文件先写进临时文件，过一会儿删掉', async () => {
    const { remote, files, volumes } = await setup();
    const delivered: string[] = [];
    const deliver = vi.fn((data: Blob) => void data.text().then(text => delivered.push(text)));
    await files.export(NOTES, deliver);
    expect(remote.staged.size).toBe(0);

    const sized = volumes.nodeAt(NOTES)!;
    vi.spyOn(volumes, 'nodeAt').mockReturnValue({ ...sized, bytes: 1024 ** 3 });
    await files.export(NOTES, deliver);
    expect(remote.staged.size).toBe(1);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(remote.staged.size).toBe(0);
    remote.storage = false;
    await files.export(NOTES, deliver);
    expect(delivered).toEqual(['hello', 'hello', 'hello']);

    remote.storage = true;
    remote.cut();
    expect(await problem(files.export(NOTES, deliver))).toBe('offline');
    expect(remote.staged.size).toBe(0);
    expect(files.transfers()).toMatchObject([{ name: 'notes.txt', total: 1024 ** 3, shown: true }]);
    remote.mend();
    files.retry(files.transfers()[0].id);
    await settle();
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(files.transfers()).toEqual([]);
  });

  it('慢的才显示进度；做完就去掉', async () => {
    const { files } = await setup();
    const done = Promise.withResolvers<string>();
    const report: ((loaded: number) => void)[] = [];
    const running = files.transfer('big', progress => {
      progress.expect(10);
      report.push(progress.file());
      return done.promise;
    });
    expect(files.transfers()).toMatchObject([{ name: 'big', total: 10, shown: false }]);
    await settle();
    report[0](4);
    report[0](5);
    await settle();
    report[0](6);
    expect(files.transfers()).toMatchObject([{ loaded: 6, shown: true, error: null }]);
    done.resolve('ok');
    expect(await running).toBe('ok');
    expect(files.transfers()).toEqual([]);
  });

  it('取消后不留在列表里；失败的可以重试或去掉', async () => {
    const { files } = await setup();
    const cancelled = files.transfer(
      'a',
      ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('stop'))))
    );
    files.cancel(files.transfers()[0].id);
    expect(await problem(cancelled)).toBe('cancelled');
    expect(files.transfers()).toEqual([]);

    const work = vi.fn().mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce('second').mockResolvedValue(1);
    await expect(files.transfer('b', work)).rejects.toThrow('first');
    expect(files.transfers()).toMatchObject([{ shown: true, error: 'first' }]);
    files.retry(files.transfers()[0].id);
    await settle();
    expect(files.transfers()).toMatchObject([{ error: 'second' }]);
    files.retry(files.transfers()[0].id);
    await settle();
    expect(files.transfers()).toEqual([]);
    expect(work).toHaveBeenCalledTimes(3);
  });
});
