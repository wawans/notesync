/** Reads this much at once. Much more would be too much for the memory of a phone. */
const LARGEST_BATCH = 32 * 2 ** 20;
const MOST_FILES = 50;

/** Every file takes some time, no matter how small it is. */
const EFFORT = 20_000;

/** What someone who has to wait wants to know, and wants to be able to do. */
export interface Watcher {
  /** Called from time to time with the part that is done, from 0 to 1. */
  report?: (done: number) => void;
  /** Says when to stop. */
  signal?: AbortSignal;
}

/**
 * Goes through files that are too large to be in memory all at once, some of them at the same time.
 * Rejects if one of the steps does, or if someone wants to stop.
 */
export async function inBatches<T extends { size: number }>(
  files: readonly T[],
  work: (batch: T[]) => Promise<void>,
  { report, signal }: Watcher = {},
): Promise<void> {
  const effortOf = (batch: readonly T[]) => batch.reduce((sum, { size }) => sum + size + EFFORT, 0);
  const total = effortOf(files);
  let done = 0;
  for (let at = 0; at < files.length; ) {
    signal?.throwIfAborted();
    const start = at;
    let size = 0;
    do {
      size += files[at]?.size ?? 0;
      at++;
    } while (
      at < files.length &&
      at - start < MOST_FILES &&
      size + (files[at]?.size ?? 0) <= LARGEST_BATCH
    );
    const batch = files.slice(start, at);
    await work(batch);
    done += effortOf(batch);
    report?.(done / total);
  }
  signal?.throwIfAborted();
}
