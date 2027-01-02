import {
  readEntry,
  readShares,
  readTree,
  type RemoteEntry,
  type RemoteShare,
  type RemoteTree
} from './remote-folder-protocol';

/** 在远程电脑上执行 Git 操作时才有的原因码（ADESK-US-225）。 */
export const GIT_PROBLEMS = [
  'git_missing',
  'git_outdated',
  'git_elsewhere',
  'git_config_shared',
  'not_repository',
  'identity',
  'filtered',
  'busy',
  'unfinished',
  'nothing',
  'dirty',
  'diverged',
  'rejected',
  'no_remote',
  'upstream_name',
  'auth',
  'unreachable',
  'timeout',
  'too_large'
] as const;

/**
 * 网关的原因码；`offline`、`cancelled`、`storage`（这台设备的空间不够）与 `upload_limit`（中间的服务不让传这么大）
 * 是桌面自己补的。
 */
export type RemoteFolderProblem =
  | (typeof GIT_PROBLEMS)[number]
  | 'invalid'
  | 'not_directory'
  | 'is_directory'
  | 'unsupported'
  | 'locked'
  | 'outside'
  | 'special'
  | 'read_only'
  | 'permission'
  | 'missing'
  | 'exists'
  | 'conflict'
  | 'full'
  | 'offline'
  | 'cancelled'
  | 'storage'
  | 'upload_limit'
  | 'unavailable';

const REASONS: ReadonlySet<string> = new Set<RemoteFolderProblem>([
  'invalid',
  'not_directory',
  'is_directory',
  'unsupported',
  'locked',
  'outside',
  'special',
  'read_only',
  'permission',
  'missing',
  'exists',
  'conflict',
  'full',
  ...GIT_PROBLEMS
]);

export class RemoteFolderError extends Error {
  constructor(
    readonly problem: RemoteFolderProblem,
    options?: ErrorOptions
  ) {
    super(`Shared folder request failed: ${problem}`, options);
    this.name = 'RemoteFolderError';
  }
}

/** 网关回了错误码时换成原因；凭据失效等同于没连上，等重新配对。 */
export function problemOf(status: number, body: unknown): RemoteFolderProblem {
  if (status === 401) return 'offline';
  const code = body && typeof body === 'object' && 'error' in body ? body.error : undefined;
  if (code === 'unsupported_version') return 'unsupported';
  return typeof code === 'string' && REASONS.has(code) ? (code as RemoteFolderProblem) : 'unavailable';
}

export interface RemoteContent {
  readonly data: Blob;
  readonly version: string;
}

export interface TransferOptions {
  readonly signal?: AbortSignal;
  /** 已传的字节数。 */
  readonly progress?: (bytes: number) => void;
}

export interface ReadOptions extends TransferOptions {
  /** 手里这份内容的版本；远程没变就不再传一遍。 */
  readonly known?: string | null;
  /** 超过这么多字节就不读，抛出 {@link RemoteTooLargeError}。 */
  readonly limit?: number;
}

export class RemoteTooLargeError extends Error {
  constructor(readonly size: number) {
    super(`Shared file is too large: ${size}`);
    this.name = 'RemoteTooLargeError';
  }
}

export interface RemoteSummary {
  readonly items: number;
  readonly bytes: number;
  readonly locked: boolean;
}

export interface RemoteFolderAccess {
  /** 网关地址，不带结尾的 `/`。 */
  readonly origin: string;
  /** 现在能用的会话凭据；断开时返回空。 */
  headers(): Record<string, string> | undefined;
  /** 这条路一次最多能传的字节数，没有上限或不知道时为空。 */
  uploadLimit?(): number | undefined;
}

type Changed = RemoteEntry & { readonly updatedAt: string };

interface RequestOptions {
  readonly query?: Record<string, string>;
  readonly body?: object;
  readonly headers?: Record<string, string>;
  readonly signal?: AbortSignal;
}

const cancelled = (signal: AbortSignal | undefined): RemoteFolderProblem => (signal?.aborted ? 'cancelled' : 'offline');

/** 直接调用网关共享文件夹接口（ADESK-US-223）。界面上显示的文件夹走 QueryCache，不用这里的 `list`。 */
export class RemoteFolderClient {
  constructor(private readonly access: RemoteFolderAccess) {}

  async shares(): Promise<readonly RemoteShare[]> {
    const { shares } = (await this.json('GET', 'shares')) as { shares?: unknown };
    return readShares(shares) ?? this.broken();
  }

  /** 列出一层，条目多时分几次取完。 */
  async list(share: string, path: string, signal?: AbortSignal): Promise<readonly RemoteEntry[]> {
    const found: RemoteEntry[] = [];
    let after: string | undefined;
    do {
      const query = { share, path, ...(after !== undefined && { after }) };
      const page = (await this.json('GET', 'entries', { query, signal })) as { entries?: unknown; next?: unknown };
      found.push(...this.entries(page.entries));
      after = typeof page.next === 'string' ? page.next : undefined;
    } while (after !== undefined);
    return found;
  }

  /** 按名字在远程电脑上查找，不看内容。 */
  async search(share: string, path: string, query: string, signal?: AbortSignal): Promise<readonly RemoteEntry[]> {
    const found = (await this.json('POST', 'search', { body: { share, path, query }, signal })) as {
      entries?: unknown;
    };
    return this.entries(found.entries);
  }

  /** 一次列出里面的全部文件，多于 `limit` 个时只有数目。 */
  async tree(share: string, path: string, limit: number, signal?: AbortSignal): Promise<RemoteTree> {
    return readTree(await this.json('POST', 'tree', { body: { share, path, limit }, signal })) ?? this.broken();
  }

  /** `known` 仍是最新时返回 `null`。整个文件留在网页里，大文件用 {@link save}。 */
  async read(share: string, path: string, options: ReadOptions = {}): Promise<RemoteContent | null> {
    const opened = await this.open(share, path, options);
    if (!opened) return null;
    try {
      return { data: await new Response(opened.body).blob(), version: opened.version };
    } catch (error) {
      throw new RemoteFolderError(cancelled(options.signal), { cause: error });
    }
  }

  /** 边收边写进 `into`，网页里不留整个文件。失败或取消时 `into` 作废。 */
  async save(
    share: string,
    path: string,
    into: WritableStream<Uint8Array<ArrayBuffer>>,
    options: TransferOptions = {}
  ): Promise<void> {
    try {
      const opened = await this.open(share, path, options);
      await opened?.body?.pipeTo(into, { signal: options.signal });
    } catch (error) {
      await into.abort(error).catch(() => undefined);
      if (error instanceof RemoteFolderError) throw error;
      const full = error instanceof DOMException && error.name === 'QuotaExceededError';
      throw new RemoteFolderError(full ? 'storage' : cancelled(options.signal), { cause: error });
    }
  }

  /** `version` 是读到的版本；`null` 表示新建，同名已存在时不覆盖。 */
  write(
    share: string,
    path: string,
    data: Blob,
    version: string | null,
    { signal, progress }: TransferOptions = {}
  ): Promise<Changed> {
    const headers = this.access.headers();
    if (!headers) return Promise.reject(new RemoteFolderError('offline'));
    /* 中间的服务拒绝太大的内容时不带跨源响应头，浏览器只说网络错误；套餐的上限可能更高，所以传失败了才这么说。 */
    const oversized = data.size > (this.access.uploadLimit?.() ?? Infinity);
    /* fetch 不报上传进度，这里用 XMLHttpRequest。 */
    const request = new XMLHttpRequest();
    return new Promise<Changed>((resolve, reject) => {
      const fail = (problem: RemoteFolderProblem) => reject(new RemoteFolderError(problem));
      if (signal?.aborted) return fail('cancelled');
      const abort = () => request.abort();
      signal?.addEventListener('abort', abort, { once: true });
      request.onloadend = () => signal?.removeEventListener('abort', abort);
      request.onabort = () => fail('cancelled');
      request.onerror = () => fail(oversized ? 'upload_limit' : 'offline');
      request.upload.onprogress = event => progress?.(event.loaded);
      request.onload = () => {
        const body: unknown = request.response;
        if (request.status !== 200 && request.status !== 201) return fail(problemOf(request.status, body));
        const entry = readEntry((body as { entry?: unknown } | null)?.entry);
        return entry ? resolve(entry) : fail('unavailable');
      };
      request.open('PUT', this.url('content', { share, path }));
      request.responseType = 'json';
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      if (version === null) request.setRequestHeader('If-None-Match', '*');
      else request.setRequestHeader('If-Match', `"${version}"`);
      request.send(data);
    });
  }

  makeDirectory(share: string, path: string): Promise<Changed> {
    return this.changed('directories', { share, path });
  }

  /** 文件要带读到的版本；文件夹的版本随内容变，不用带。 */
  move(share: string, path: string, version: string | undefined, to: string): Promise<Changed> {
    return this.changed('move', { share, path, version, to });
  }

  copy(
    share: string,
    path: string,
    version: string | undefined,
    to: string,
    { signal }: TransferOptions = {}
  ): Promise<Changed> {
    return this.changed('copy', { share, path, version, to }, signal);
  }

  async remove(share: string, path: string, version: string | undefined): Promise<void> {
    await this.request('POST', 'delete', { body: { share, path, version } });
  }

  async summary(share: string, path: string): Promise<RemoteSummary> {
    const { items, bytes, locked } = (await this.json('GET', 'summary', { query: { share, path } })) as Record<
      string,
      unknown
    >;
    if (typeof items !== 'number' || typeof bytes !== 'number' || typeof locked !== 'boolean') return this.broken();
    return { items, bytes, locked };
  }

  /** 在远程电脑上执行一个固定的 Git 操作；结果由 `RemoteGit` 核对。 */
  git(operation: string, share: string, path: string, body?: object, signal?: AbortSignal): Promise<object> {
    return this.json('POST', `git/${operation}`, { body: { share, path, ...body }, signal });
  }

  private async changed(name: string, body: object, signal?: AbortSignal): Promise<Changed> {
    const { entry } = (await this.json('POST', name, { body, signal })) as { entry?: unknown };
    return readEntry(entry) ?? this.broken();
  }

  private entries(value: unknown): readonly RemoteEntry[] {
    if (!Array.isArray(value)) return this.broken();
    return value.map(item => readEntry(item) ?? this.broken());
  }

  private async open(share: string, path: string, { signal, progress, known, limit = Infinity }: ReadOptions) {
    const headers = known ? { 'If-None-Match': `"${known}"` } : undefined;
    const response = await this.request('GET', 'content', { query: { share, path }, headers, signal });
    if (response.status === 304) return null;
    const size = Number(response.headers.get('content-length'));
    if (size > limit) {
      await response.body?.cancel();
      throw new RemoteTooLargeError(size);
    }
    const version = /^"([\w-]{1,128})"$/u.exec(response.headers.get('etag') ?? '')?.[1] ?? this.broken();
    let received = 0;
    const body = response.body?.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(chunk, controller) {
          received += chunk.length;
          progress?.(received);
          controller.enqueue(chunk);
        }
      })
    );
    return { body, version };
  }

  private broken(): never {
    throw new RemoteFolderError('unavailable');
  }

  private url(name: string, query: Readonly<Record<string, string>> = {}): string {
    const search = new URLSearchParams(query).toString();
    return `${this.access.origin}/files/v1/${name}${search && `?${search}`}`;
  }

  private async json(method: string, name: string, options: RequestOptions = {}) {
    const response = await this.request(method, name, options);
    const body: unknown = await response.json().catch(() => null);
    return body && typeof body === 'object' ? body : this.broken();
  }

  private async request(
    method: string,
    name: string,
    { query, body, headers, signal }: RequestOptions = {}
  ): Promise<Response> {
    const access = this.access.headers();
    if (!access) throw new RemoteFolderError('offline');
    let response: Response;
    try {
      response = await fetch(this.url(name, query), {
        method,
        headers: { ...access, ...headers, ...(body && { 'Content-Type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal
      });
    } catch (error) {
      throw new RemoteFolderError(cancelled(signal), { cause: error });
    }
    if (response.ok || response.status === 304) return response;
    throw new RemoteFolderError(problemOf(response.status, await response.json().catch(() => null)));
  }
}
