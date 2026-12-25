import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import type { Folder, Id, Note, SyncedText } from './types.ts';

/** `seq` counts writes to a record, so a tab can tell that another tab wrote in between. */
export interface StoredRow<T> {
  id: Id;
  seq: number;
  row: T;
}

export interface Schema extends DBSchema {
  notes: { key: Id; value: StoredRow<Note> };
  folders: { key: Id; value: StoredRow<Folder> };
  texts: { key: Id; value: SyncedText };
  meta: { key: string; value: unknown };
}

type Database = IDBPDatabase<Schema>;

function openDatabase(name: string): Promise<Database> {
  return openDB<Schema>(name, 1, {
    upgrade(db) {
      db.createObjectStore('notes', { keyPath: 'id' });
      db.createObjectStore('folders', { keyPath: 'id' });
      db.createObjectStore('texts', { keyPath: 'id' });
      db.createObjectStore('meta');
    },
    blocking(_current, _blocked, event) {
      // A newer version of the app is upgrading the database in another tab.
      (event.target as IDBDatabase).close();
      globalThis.location?.reload();
    },
  });
}

/**
 * Access to the database that outlives a single connection. Browsers drop connections now and then,
 * and iPhones do it regularly while the app is in the background. All further requests fail then.
 */
export class Connection {
  readonly #name: string;
  #database: Promise<Database> | null = null;

  constructor(name: string) {
    this.#name = name;
  }

  /** `work` runs a second time, with a new connection, if the first time fails. */
  async run<T>(work: (db: Database) => Promise<T>): Promise<T> {
    const database = this.#open();
    try {
      return await work(await database);
    } catch (error) {
      if (isDiskFull(error)) throw error;
      // Someone else may have replaced it already.
      if (this.#database === database) this.close();
      return work(await this.#open());
    }
  }

  close(): void {
    this.#database?.then((db) => db.close()).catch(() => {});
    this.#database = null;
  }

  #open(): Promise<Database> {
    this.#database ??= openDatabase(this.#name);
    return this.#database;
  }
}

export const isDiskFull = (error: unknown): boolean =>
  error instanceof DOMException && error.name === 'QuotaExceededError';
