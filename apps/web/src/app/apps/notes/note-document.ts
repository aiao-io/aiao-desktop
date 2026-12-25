import { computed, signal } from '@angular/core';

import { localWriteFailureMessage } from '../../data/local-write-error';

import type { Note } from './notes.entities';

export type NoteSnapshot = Readonly<Pick<Note, 'id' | 'body' | 'title'>>;
export interface NoteWrite {
  /** 库里现有的内容；`null` 表示这条笔记还没写进库，要新建。 */
  readonly base: NoteSnapshot | null;
  readonly value: NoteSnapshot;
}

export class NoteSaveError extends Error {
  constructor(readonly kind: 'conflict' | 'missing') {
    super(
      kind === 'conflict' ?
        'This note changed in another window. Your edits are still here. Choose Save a Copy to keep them.'
      : 'This note is no longer available. Your edits are still here.'
    );
  }
}

/**
 * 用户反馈保留可操作原因，不直接展示数据库异常。
 * `translate` 可选：调用方注入 i18n 翻译函数时文案按当前语言显示。
 */
export function noteFailureMessage(
  error: unknown,
  translate?: (key: string, params?: Record<string, unknown>) => string
): string {
  if (error instanceof NoteSaveError)
    return (
      translate?.(error.kind === 'conflict' ? 'error.notes.changedInAnotherWindow' : 'error.notes.noLongerAvailable') ??
      error.message
    );
  return localWriteFailureMessage(error);
}

export const sameNoteContent = (left: NoteSnapshot, right: NoteSnapshot): boolean =>
  left.title === right.title && left.body === right.body;

/** 单个编辑缓冲；导航等待保存，写入中新增的输入按成功基线顺序提交。 */
export class NoteDocument {
  private readonly content = signal<NoteSnapshot | null>(null);
  private readonly base = signal<NoteSnapshot | null>(null);
  /** 新笔记刚打开时的样子；打开已有的笔记时是 `null`。 */
  private readonly origin = signal<NoteSnapshot | null>(null);
  private readonly writing = signal(false);
  private readonly failure = signal('');
  private pending: Promise<boolean> | null = null;
  private disposed = false;

  readonly value = this.content.asReadonly();
  readonly saving = this.writing.asReadonly();
  readonly error = this.failure.asReadonly();
  readonly dirty = computed(() => {
    const value = this.content();
    const base = this.base();
    return value !== null && (base === null || !sameNoteContent(value, base));
  });
  /** 还没写进库、用户也没动过的新笔记：丢掉它不会少任何内容。 */
  readonly blank = computed(() => {
    const value = this.content();
    const origin = this.origin();
    return value !== null && origin !== null && this.base() === null && sameNoteContent(value, origin);
  });

  constructor(
    private readonly write: (change: NoteWrite) => Promise<void>,
    private readonly translate?: (key: string, params?: Record<string, unknown>) => string
  ) {}

  open(note: NoteSnapshot | null): boolean {
    return !this.dirty() && this.discard(note);
  }

  /** 打开一条还没写进库的新笔记：不改也要存，第一次写入就是新建。 */
  openNew(note: NoteSnapshot): boolean {
    if (!this.open(note)) return false;
    this.origin.set(this.content());
    this.base.set(null);
    return true;
  }

  discard(note: NoteSnapshot | null): boolean {
    if (this.disposed || this.saving()) return false;
    const value = note ? { id: note.id, title: note.title, body: note.body } : null;
    this.content.set(value);
    this.base.set(value);
    this.origin.set(null);
    this.failure.set('');
    return true;
  }

  edit(content: Pick<NoteSnapshot, 'body' | 'title'>): void {
    if (this.disposed) return;
    this.content.update(value => (value ? { ...value, body: content.body, title: content.title } : null));
    this.failure.set('');
  }

  save(): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.pending) return this.pending;
    this.writing.set(true);
    this.failure.set('');
    this.pending = Promise.resolve()
      .then(() => this.flush())
      .finally(() => {
        this.pending = null;
        this.writing.set(false);
      });
    return this.pending;
  }

  dispose(): void {
    this.disposed = true;
    this.content.set(null);
    this.base.set(null);
  }

  private async flush(): Promise<boolean> {
    try {
      while (this.dirty() && !this.disposed) {
        const value = this.value();
        const base = this.base();
        if (!value) return false;
        await this.write({ base, value });
        if (!this.disposed) this.base.set(value);
      }
      return !this.disposed;
    } catch (error) {
      if (!this.disposed) this.failure.set(noteFailureMessage(error, this.translate));
      return false;
    }
  }
}
