import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import type { Attachment, Folder, Id, Note, SyncedText } from './types.ts';
import type { Version } from './versions.ts';

/** `seq` counts writes to a record, so a tab can tell that another tab wrote in between. */
export interface StoredRow<T> {
  id: Id;
  seq: number;
  row: T;
}

export interface Schema extends DBSchema {
  notes: { key: Id; value: StoredRow<Note> };
  folders: { key: Id; value: StoredRow<Folder> };
  files: { key: Id; value: StoredRow<Attachment>; indexes: { md5: string } };
  /**
   * The data of files under its MD5. Kept apart from everything else, because it is large and
   * hardly ever needed. A picture that is in several places is stored once.
   */
  data: { key: string; value: ArrayBuffer };
  texts: { key: Id; value: SyncedText };
  /** What notes said before. Only read when someone asks for it. */
  versions: { key: [Id, number]; value: Version };
  meta: { key: string; value: unknown };
}

export type Database = IDBPDatabase<Schema>;

function openDatabase(name: string): Promise<Database> {
  return openDB<Schema>(name, 3, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        db.createObjectStore('notes', { keyPath: 'id' });
        db.createObjectStore('folders', { keyPath: 'id' });
        db.createObjectStore('texts', { keyPath: 'id' });
        db.createObjectStore('meta');
      }
      if (oldVersion < 2) {
        db.createObjectStore('files', { keyPath: 'id' }).createIndex('md5', 'row.md5');
        db.createObjectStore('data');
      }
      if (oldVersion < 3) db.createObjectStore('versions', { keyPath: ['noteId', 'at'] });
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
