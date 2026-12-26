import type { Library } from '../library/library.ts';
import type { Attachment } from '../library/types.ts';
import { type DriveClient, DriveError } from './drive.ts';
import { md5OfFile } from './md5.ts';

const AT_ONCE = 3;
/** Larger files are only downloaded when someone opens them. */
const LARGEST_IN_ADVANCE = 20 * 2 ** 20;
/** The same goes for everything beyond this amount, */
const MOST_IN_ADVANCE = 2 ** 30;
/** and for everything once this part of the space that the browser allows is taken. */
const LARGEST_SHARE = 0.5;
/** Until a file that could not be downloaded or stored is tried again. */
const RETRY = 10 * 60_000;

/** Neither this device nor Drive has what is in the file. */
export class NoDataError extends Error {}

interface NetworkInformation {
  saveData?: boolean;
  type?: string;
}

/** True where people may have to pay for what is downloaded. Not every browser can tell. */
function isMetered(): boolean {
  const { connection } = navigator as { connection?: NetworkInformation };
  return connection?.saveData === true || connection?.type === 'cellular';
}

/**
 * Brings what is in files to this device: at once when someone wants to see it, everything else
 * little by little in the background, so that it is there without a connection.
 */
export class Downloads {
  readonly #library: Library;
  readonly #drive: DriveClient;
  /** By MD5 */
  readonly #running = new Map<string, Promise<ArrayBuffer>>();
  readonly #failed = new Map<string, number>();
  #isFilling = false;

  constructor(library: Library, drive: DriveClient) {
    this.#library = library;
    this.#drive = drive;
  }

  async load(file: Attachment): Promise<ArrayBuffer> {
    const stored = this.#library.hasData(file) ? await this.#library.readData(file) : null;
    if (stored) return stored;
    let download = this.#running.get(file.md5);
    if (!download) {
      download = this.#download(file).finally(() => this.#running.delete(file.md5));
      this.#running.set(file.md5, download);
    }
    return download;
  }

  /** Downloads what is missing, the latest files first, as long as `isAllowed`. */
  async fill(isAllowed: () => boolean): Promise<void> {
    if (this.#isFilling || isMetered()) return;
    this.#isFilling = true;
    try {
      const queue = await this.#missing();
      const worker = async () => {
        for (let file = queue.shift(); file && isAllowed(); file = queue.shift()) {
          try {
            await this.load(file);
          } catch (error) {
            // One file is no reason to give up on the others, but no connection is.
            if (!(error instanceof DriveError || error instanceof NoDataError)) {
              queue.length = 0;
              throw error;
            }
            this.#failed.set(file.md5, Date.now() + RETRY);
          }
        }
      };
      const results = await Promise.allSettled(Array.from({ length: AT_ONCE }, worker));
      const failure = results.find((result) => result.status === 'rejected');
      if (failure) throw failure.reason;
    } finally {
      this.#isFilling = false;
    }
  }

  async #missing(): Promise<Attachment[]> {
    const { files } = this.#library.getSnapshot();
    const live = files.filter(({ trashedAt }) => trashedAt === null);
    const { quota = 0, usage = 0 } = (await navigator.storage?.estimate?.()) ?? {};
    const share = quota > 0 ? quota * LARGEST_SHARE - usage : MOST_IN_ADVANCE;

    let room = Math.min(share, MOST_IN_ADVANCE);
    const seen = new Set<string>();
    const missing: Attachment[] = [];
    for (const file of live) {
      if (!this.#library.hasData(file)) missing.push(file);
      else if (!seen.has(file.md5)) room -= file.size;
      seen.add(file.md5);
    }
    missing.sort((a, b) => b.updatedAt - a.updatedAt);
    return missing.filter((file) => {
      const isTooMuch = file.size > Math.min(LARGEST_IN_ADVANCE, room);
      if (isTooMuch || (this.#failed.get(file.md5) ?? 0) > Date.now()) return false;
      room -= file.size;
      return true;
    });
  }

  async #download(file: Attachment): Promise<ArrayBuffer> {
    const fileId = file.synced?.fileId;
    if (!fileId) throw new NoDataError(`There is nothing in ${file.title}`);
    const data = await this.#drive.downloadData(fileId, file.size);
    try {
      // Otherwise it was replaced in Drive just now. The next sync notices that.
      if ((await md5OfFile(new Uint8Array(data))) === file.md5) {
        await this.#library.storeData(file.md5, data);
        return data;
      }
    } catch (error) {
      console.warn('Could not keep a file on this device', error);
    }
    // Good enough to look at, but nothing to download again and again in the background.
    this.#failed.set(file.md5, Date.now() + RETRY);
    return data;
  }
}
