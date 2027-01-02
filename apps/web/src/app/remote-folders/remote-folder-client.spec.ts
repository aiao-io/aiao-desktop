import { beforeEach, describe, expect, it, vi } from 'vitest';

import { RemoteFolderClient, RemoteFolderError, RemoteTooLargeError, problemOf } from './remote-folder-client';

const ENTRY = {
  id: 'id-1',
  share: 's',
  parent: '',
  name: 'a.txt',
  path: 'a.txt',
  kind: 'file',
  size: 3,
  modified: 1,
  updatedAt: '2026-12-30T00:00:00.000Z',
  version: 'v2'
};

let headers: Record<string, string> | undefined;
let client: RemoteFolderClient;
const answer = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const problem = (work: Promise<unknown>) =>
  work.then(
    () => 'ok',
    (error: unknown) => (error instanceof RemoteFolderError ? error.problem : error)
  );

class FakeRequest {
  static last: FakeRequest;
  status = 0;
  response: unknown = null;
  responseType = '';
  method = '';
  url = '';
  sent: unknown;
  readonly headers: Record<string, string> = {};
  readonly upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onloadend?: () => void;
  onerror?: () => void;
  onabort?: () => void;

  constructor() {
    FakeRequest.last = this;
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }
  send(data: unknown): void {
    this.sent = data;
  }
  abort(): void {
    this.onabort?.();
    this.onloadend?.();
  }
  finish(status: number, response: unknown): void {
    this.status = status;
    this.response = response;
    this.onload?.();
    this.onloadend?.();
  }
}

beforeEach(() => {
  headers = { Authorization: 'Bearer token' };
  client = new RemoteFolderClient({ origin: 'http://127.0.0.1:4400', headers: () => headers });
  answer.mockReset();
  vi.stubGlobal('fetch', answer);
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
});

describe('远程文件夹接口', () => {
  it('列出共享，凭据只放在请求头里', async () => {
    answer.mockResolvedValue(Response.json({ shares: [{ id: 's', name: 'App', writable: true }] }));
    expect(await client.shares()).toEqual([{ id: 's', name: 'App', writable: true }]);
    const [url, init] = answer.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4400/files/v1/shares');
    expect(init).toMatchObject({ method: 'GET', headers, credentials: 'omit', redirect: 'error' });
  });

  it('读取内容时带回版本，并报告进度', async () => {
    answer.mockResolvedValue(new Response('hello', { headers: { ETag: '"v1"' } }));
    const progress = vi.fn();
    const content = await client.read('s', '目录/a b.txt', { progress });
    expect(await content?.data.text()).toBe('hello');
    expect(content?.version).toBe('v1');
    expect(progress).toHaveBeenLastCalledWith(5);
    expect(new URL(answer.mock.calls[0][0]).searchParams.get('path')).toBe('目录/a b.txt');
  });

  it('手里的内容还是最新的，就不再传一遍', async () => {
    answer.mockResolvedValue(new Response(null, { status: 304 }));
    expect(await client.read('s', 'a.txt', { known: 'v1' })).toBeNull();
    expect(answer.mock.calls[0][1].headers).toMatchObject({ 'If-None-Match': '"v1"' });
  });

  it('太大的文件不读内容，说明实际大小', async () => {
    answer.mockResolvedValue(new Response('hello', { headers: { ETag: '"v1"', 'Content-Length': '5' } }));
    const error = await client.read('s', 'a.txt', { limit: 4 }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(RemoteTooLargeError);
    expect(error).toMatchObject({ size: 5 });
  });

  it('大文件边收边写，断线、取消和空间不够各有原因', async () => {
    const chunks: string[] = [];
    const into = (write: (chunk: Uint8Array) => unknown = chunk => chunks.push(new TextDecoder().decode(chunk))) =>
      new WritableStream<Uint8Array<ArrayBuffer>>({ write: async chunk => void (await write(chunk)) });
    const reply = (body: BodyInit) => new Response(body, { headers: { ETag: '"v1"' } });
    const progress = vi.fn();
    answer.mockResolvedValueOnce(reply('hello'));
    await client.save('s', 'a.bin', into(), { progress });
    expect(chunks).toEqual(['hello']);
    expect(progress).toHaveBeenLastCalledWith(5);

    const broken = () => reply(new ReadableStream({ pull: stream => stream.error(new TypeError('network')) }));
    answer.mockResolvedValueOnce(broken());
    expect(await problem(client.save('s', 'a.bin', into()))).toBe('offline');
    answer.mockResolvedValueOnce(reply('hello'));
    expect(await problem(client.save('s', 'a.bin', into(), { signal: AbortSignal.abort() }))).toBe('cancelled');
    const full = into(() => Promise.reject(new DOMException('full', 'QuotaExceededError')));
    answer.mockResolvedValueOnce(reply('hello'));
    expect(await problem(client.save('s', 'a.bin', full))).toBe('storage');
    answer.mockResolvedValueOnce(Response.json({ error: 'locked' }, { status: 403 }));
    expect(await problem(client.save('s', 'a.bin', into()))).toBe('locked');
  });

  it('条目多时分几次取完', async () => {
    answer.mockResolvedValueOnce(Response.json({ entries: [ENTRY], next: 'a.txt' }));
    answer.mockResolvedValueOnce(Response.json({ entries: [{ ...ENTRY, id: 'id-2', name: 'b.txt', path: 'b.txt' }] }));
    expect((await client.list('s', '')).map(({ name }) => name)).toEqual(['a.txt', 'b.txt']);
    expect(answer.mock.calls.map(([url]) => new URL(url).searchParams.get('after'))).toEqual([null, 'a.txt']);
    answer.mockResolvedValueOnce(Response.json({ entries: [{ name: 'broken' }] }));
    expect(await problem(client.list('s', ''))).toBe('unavailable');
  });

  it('查找交给远程电脑做', async () => {
    answer.mockResolvedValueOnce(Response.json({ entries: [ENTRY] }));
    expect(await client.search('s', 'src', 'a')).toHaveLength(1);
    expect(JSON.parse(answer.mock.calls[0][1].body as string)).toEqual({ share: 's', path: 'src', query: 'a' });
    answer.mockResolvedValueOnce(Response.json({}));
    expect(await problem(client.search('s', 'src', 'a'))).toBe('unavailable');
  });

  it('一次取回整个文件夹的清单，看不懂的不当成空文件夹', async () => {
    const tree = { repository: null, files: [], count: 9, bytes: 9, largest: null, skipped: 0, partial: false };
    answer.mockResolvedValueOnce(Response.json(tree));
    expect(await client.tree('s', 'src', 5)).toEqual(tree);
    expect(JSON.parse(answer.mock.calls[0][1].body as string)).toEqual({ share: 's', path: 'src', limit: 5 });
    answer.mockResolvedValueOnce(Response.json({}));
    expect(await problem(client.tree('s', 'src', 5))).toBe('unavailable');
  });

  it('没有版本的内容不能用：之后保存会没有核对依据', async () => {
    answer.mockResolvedValue(new Response('hello'));
    expect(await problem(client.read('s', 'a.txt'))).toBe('unavailable');
  });

  it('读到一半断开，区分是自己取消还是断线', async () => {
    const broken = () =>
      new Response(new ReadableStream({ pull: controller => controller.error(new TypeError('network')) }), {
        headers: { ETag: '"v1"' }
      });
    answer.mockResolvedValueOnce(broken());
    expect(await problem(client.read('s', 'a.txt'))).toBe('offline');
    answer.mockResolvedValueOnce(broken());
    expect(await problem(client.read('s', 'a.txt', { signal: AbortSignal.abort() }))).toBe('cancelled');
  });

  it('覆盖时带上读到的版本，新建时声明不覆盖', async () => {
    const progress = vi.fn();
    const saved = client.write('s', 'a.txt', new Blob(['abc']), 'v1', { progress });
    const request = FakeRequest.last;
    request.upload.onprogress?.({ loaded: 3 });
    request.finish(200, { entry: ENTRY });
    expect((await saved).version).toBe('v2');
    expect(request).toMatchObject({ method: 'PUT', headers: { Authorization: 'Bearer token', 'If-Match': '"v1"' } });
    expect(progress).toHaveBeenCalledWith(3);

    const created = client.write('s', 'a.txt', new Blob(['abc']), null);
    expect(FakeRequest.last.headers['If-None-Match']).toBe('*');
    FakeRequest.last.finish(201, { entry: ENTRY });
    expect((await created).path).toBe('a.txt');
  });

  it('写入失败时说明原因', async () => {
    const write = (signal?: AbortSignal) => problem(client.write('s', 'a.txt', new Blob(), 'v1', { signal }));
    let result = write();
    FakeRequest.last.finish(412, { error: 'conflict' });
    expect(await result).toBe('conflict');
    result = write();
    FakeRequest.last.finish(200, {});
    expect(await result).toBe('unavailable');
    result = write();
    FakeRequest.last.onerror?.();
    expect(await result).toBe('offline');
    const limited = new RemoteFolderClient({
      origin: 'https://m.invalid',
      headers: () => headers,
      uploadLimit: () => 3
    });
    for (const [text, reason] of [
      ['four', 'upload_limit'],
      ['abc', 'offline']
    ]) {
      result = problem(limited.write('s', 'a.txt', new Blob([text]), 'v1'));
      FakeRequest.last.onerror?.();
      expect(await result).toBe(reason);
    }
    result = problem(limited.write('s', 'a.txt', new Blob(['four']), 'v1'));
    FakeRequest.last.finish(200, { entry: ENTRY });
    expect(await result, '套餐的上限更高时照常能传').toBe('ok');
    const abort = new AbortController();
    result = write(abort.signal);
    abort.abort();
    expect(await result).toBe('cancelled');
    expect(await write(AbortSignal.abort())).toBe('cancelled');
  });

  it('新建、移动、复制、删除各发一次请求', async () => {
    answer.mockImplementation(async () => Response.json({ entry: ENTRY }));
    await client.makeDirectory('s', 'x');
    await client.move('s', 'x', 'v1', 'y');
    await client.copy('s', 'x', undefined, 'y');
    await client.remove('s', 'x', 'v1');
    expect(answer.mock.calls.map(([url, init]) => [url.split('/v1/')[1], JSON.parse(init.body as string)])).toEqual([
      ['directories', { share: 's', path: 'x' }],
      ['move', { share: 's', path: 'x', version: 'v1', to: 'y' }],
      ['copy', { share: 's', path: 'x', to: 'y' }],
      ['delete', { share: 's', path: 'x', version: 'v1' }]
    ]);
  });

  it('统计文件夹里有多少东西', async () => {
    answer.mockResolvedValueOnce(Response.json({ items: 3, bytes: 9, locked: false }));
    expect(await client.summary('s', 'x')).toEqual({ items: 3, bytes: 9, locked: false });
    answer.mockResolvedValueOnce(Response.json({ items: '3' }));
    expect(await problem(client.summary('s', 'x'))).toBe('unavailable');
  });

  it('Git 操作带上文件夹位置，失败时说明原因', async () => {
    answer.mockResolvedValueOnce(Response.json({ repository: null }));
    expect(await client.git('repository', 's', 'x')).toEqual({ repository: null });
    answer.mockResolvedValueOnce(Response.json({ error: 'git_missing' }, { status: 503 }));
    expect(await problem(client.git('stage', 's', 'x', { files: ['a'] }))).toBe('git_missing');
    expect(answer.mock.calls.map(([url, init]) => [url.split('/v1/')[1], JSON.parse(init.body as string)])).toEqual([
      ['git/repository', { share: 's', path: 'x' }],
      ['git/stage', { share: 's', path: 'x', files: ['a'] }]
    ]);
  });

  it('没连上时不发请求；连不上算断线', async () => {
    headers = undefined;
    expect(await problem(client.shares())).toBe('offline');
    expect(await problem(client.write('s', 'a', new Blob(), null))).toBe('offline');
    expect(answer).not.toHaveBeenCalled();
    headers = {};
    answer.mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await problem(client.shares())).toBe('offline');
  });

  it('把网关的原因码换成桌面能说明的原因', async () => {
    answer.mockResolvedValue(Response.json({ error: 'read_only' }, { status: 403 }));
    expect(await problem(client.makeDirectory('s', 'x'))).toBe('read_only');
    expect(problemOf(401, null)).toBe('offline');
    expect(problemOf(404, { error: 'unsupported_version' })).toBe('unsupported');
    expect(problemOf(500, { error: 'surprise' })).toBe('unavailable');
    expect(problemOf(502, '<html>')).toBe('unavailable');
  });
});
