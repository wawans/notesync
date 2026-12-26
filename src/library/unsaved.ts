import type { Attachment, Folder, Id, Note, SyncedText } from './types.ts';
import type { Version } from './versions.ts';

/** A record that IndexedDB doesn't have yet. */
export interface Change<T> {
  id: Id;
  /** Null when it was removed. */
  row: T | null;
  /** What it was changed from. */
  stored: { seq: number; row: T } | null;
}

export interface Changes {
  notes: Change<Note>[];
  folders: Change<Folder>[];
  /** Pages of an earlier version of the app did not have any. */
  files?: Change<Attachment>[];
  texts: [Id, SyncedText | null][];
  versions?: Version[];
}

/**
 * Holds the last changes of a page that is being closed. IndexedDB takes them only if the page
 * lives on for a moment, `localStorage` takes them at once. The next page stores them properly.
 */
export class UnsavedChanges {
  readonly #storage: Storage;
  readonly #prefix: string;
  readonly #key: string;

  constructor(storage: Storage, libraryName: string) {
    this.#storage = storage;
    this.#prefix = `${libraryName}:unsaved:`;
    // Every tab has its own, since they are usually closed together.
    this.#key = this.#prefix + Math.random().toString(36).slice(2);
  }

  keep(changes: Changes): void {
    try {
      this.#storage.setItem(this.#key, JSON.stringify(changes));
    } catch {
      // It is full. IndexedDB may still make it.
    }
  }

  discard(): void {
    this.#storage.removeItem(this.#key);
  }

  /** Calls back with everything earlier pages have left, and forgets it once that has worked. */
  async recover(store: (changes: Changes) => Promise<void>): Promise<void> {
    for (const key of this.#keys()) {
      const changes = parse(this.#storage.getItem(key));
      if (changes) await store(changes);
      this.#storage.removeItem(key);
    }
  }

  clear(): void {
    for (const key of this.#keys()) this.#storage.removeItem(key);
  }

  #keys(): string[] {
    return Object.keys(this.#storage).filter((key) => key.startsWith(this.#prefix));
  }
}

function parse(text: string | null): Changes | null {
  try {
    return JSON.parse(text ?? 'null') as Changes | null;
  } catch {
    return null;
  }
}
