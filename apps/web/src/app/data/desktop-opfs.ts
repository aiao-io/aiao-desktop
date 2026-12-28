/** 写 OPFS 里的一个文件，缺少的目录一并建好；内容在 `close()` 时一次替换，写到一半中断不会留下半个文件。 */
export async function writeOpfsFile(
  root: FileSystemDirectoryHandle,
  path: readonly string[],
  contents: Uint8Array<ArrayBuffer>
): Promise<void> {
  let directory = root;
  for (const part of path.slice(0, -1)) directory = await directory.getDirectoryHandle(part, { create: true });
  const file = await directory.getFileHandle(path[path.length - 1], { create: true });
  const stream = await file.createWritable();
  try {
    const bytes = contents.buffer.slice(contents.byteOffset, contents.byteOffset + contents.byteLength);
    await stream.write(bytes);
    await stream.close();
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
}

/** 删掉 OPFS 根目录下的一个条目；本来就没有时什么也不做。 */
export async function removeOpfsEntry(root: FileSystemDirectoryHandle, name: string): Promise<void> {
  try {
    await root.removeEntry(name, { recursive: true });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

export const isNotFound = (error: unknown): boolean => error instanceof DOMException && error.name === 'NotFoundError';
