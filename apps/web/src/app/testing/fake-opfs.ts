type EntryKind = 'file' | 'directory';

const missing = (name: string) => new DOMException(`${name} was not found`, 'NotFoundError');

/** 内存里的 OPFS：按完整路径存文件；`createWritable` 的内容在 `close()` 时才一次替换进去，与浏览器一致。 */
export class FakeOpfs {
  private readonly directories = new Set<string>();
  readonly files = new Map<string, Uint8Array>();
  /** 返回错误时，这个路径的写入在 `close()` 时失败。 */
  failWrite: (path: string) => Error | undefined = () => undefined;
  /** 返回错误时，这个路径读不出来（被占用等），不同于文件不存在。 */
  failRead: (path: string) => Error | undefined = () => undefined;
  /** 每次文件写入生效前后调用；用来在两步之间插进别的事。 */
  beforeWrite: (path: string) => void | Promise<void> = () => undefined;
  afterWrite: (path: string) => void | Promise<void> = () => undefined;

  /** `navigator.storage.getDirectory` 的替身。 */
  readonly getDirectory = async (): Promise<FileSystemDirectoryHandle> => this.directory('');

  text(path: string): string | null {
    const contents = this.files.get(path);
    return contents ? new TextDecoder().decode(contents) : null;
  }

  put(path: string, contents: string): void {
    this.files.set(path, new TextEncoder().encode(contents));
  }

  /** 根目录下的条目名，已排序。 */
  names(): string[] {
    return [...this.entries('').keys()].toSorted();
  }

  remove(name: string): boolean {
    const inside = (path: string) => path === name || path.startsWith(`${name}/`);
    const found = [...this.files.keys(), ...this.directories].filter(inside);
    for (const path of found) {
      this.files.delete(path);
      this.directories.delete(path);
    }
    return found.length > 0;
  }

  private entries(prefix: string): Map<string, EntryKind> {
    const found = new Map<string, EntryKind>();
    const add = (path: string, leaf: EntryKind) => {
      if (!path.startsWith(prefix)) return;
      const [name, ...rest] = path.slice(prefix.length).split('/');
      found.set(name, rest.length ? 'directory' : leaf);
    };
    for (const path of this.directories) add(path, 'directory');
    for (const path of this.files.keys()) add(path, 'file');
    return found;
  }

  private directory(prefix: string): FileSystemDirectoryHandle {
    const entries = () => this.entries(prefix);
    const handle = (name: string, kind: EntryKind) =>
      kind === 'file' ? this.file(prefix + name) : this.directory(`${prefix}${name}/`);
    return {
      kind: 'directory',
      keys: async function* () {
        yield* entries().keys();
      },
      entries: async function* () {
        for (const [name, kind] of entries()) yield [name, handle(name, kind)] as const;
      },
      getDirectoryHandle: async (name: string, options?: FileSystemGetDirectoryOptions) => {
        if (options?.create) this.directories.add(prefix + name);
        else if (entries().get(name) !== 'directory') throw missing(name);
        return this.directory(`${prefix}${name}/`);
      },
      getFileHandle: async (name: string, options?: FileSystemGetFileOptions) => {
        const path = prefix + name;
        if (!this.files.has(path) && !options?.create) throw missing(name);
        if (!this.files.has(path)) this.files.set(path, new Uint8Array());
        return this.file(path);
      },
      removeEntry: async (name: string) => {
        if (!this.remove(prefix + name)) throw missing(name);
      }
    } as unknown as FileSystemDirectoryHandle;
  }

  private file(path: string): FileSystemFileHandle {
    return {
      kind: 'file',
      getFile: async () => {
        const failure = this.failRead(path);
        if (failure) throw failure;
        const contents = this.files.get(path);
        if (!contents) throw missing(path);
        return new Blob([contents.slice()]);
      },
      createWritable: async () => {
        let written = new Uint8Array();
        return {
          write: async (bytes: ArrayBuffer) => {
            written = new Uint8Array(bytes.slice(0));
          },
          close: async () => {
            await this.beforeWrite(path);
            const failure = this.failWrite(path);
            if (failure) throw failure;
            this.files.set(path, written);
            await this.afterWrite(path);
          },
          abort: async () => undefined
        };
      }
    } as unknown as FileSystemFileHandle;
  }
}
