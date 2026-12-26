import {
  type DriveClient,
  DriveError,
  type NewFile,
  OfflineError,
  PART_UNIT,
  type RemoteFile,
} from './drive.ts';

/** Up to this size a file is sent with a single request. */
const SINGLE_REQUEST = 2 ** 20;
/** A part should take about this long, so that what someone types meanwhile does not have to wait. */
const TIME_PER_PART = 4_000;
const LARGEST_PART = 2 ** 25;
/** How many parts in a row may fail before it is up to the next sync. */
const MAX_FAILURES = 5;

interface UploadOptions {
  /** Where an earlier attempt has sent its parts. */
  address: string | null;
  /** Must have stored the address when it resolves. */
  onAddress: (address: string | null) => Promise<void>;
  isTimeUp: () => boolean;
}

/** Resolves with null when the time was up. The next call goes on from there. */
export async function uploadFile(
  drive: DriveClient,
  file: NewFile,
  data: ArrayBuffer,
  { address, onAddress, isTimeUp }: UploadOptions,
): Promise<RemoteFile | null> {
  const size = data.byteLength;
  if (size <= SINGLE_REQUEST) return drive.createFile(file, data);

  /** How much of it Drive has got. Null when only Drive can tell. */
  let received: number | null = null;
  let length = 4 * PART_UNIT;
  let failures = 0;
  for (;;) {
    if (!address) {
      address = await drive.startUpload(file, size);
      await onAddress(address);
      received = 0;
    }
    const from: number | null = received;
    const startedAt = Date.now();
    try {
      const part =
        from === null ? undefined : new Uint8Array(data, from, Math.min(length, size - from));
      const progress = await drive.sendPart(address, size, from ?? 0, part);
      if (typeof progress !== 'number') return progress;
      received = progress;
    } catch (error) {
      if (!(error instanceof DriveError) || error.status === 409) throw error;
      if (++failures > MAX_FAILURES) throw error;
      if (error.isRetryable) {
        // Some of the part may have arrived.
        received = null;
        await drive.pause(failures);
        continue;
      }
      address = null;
      await onAddress(null);
      // Drive forgets unfinished uploads after a week. Anything else is about the file.
      if (from !== null) throw error;
      continue;
    }
    if (from === null) continue;
    if (received > from) {
      failures = 0;
      length = nextLength(length, Date.now() - startedAt);
      if (isTimeUp()) return null;
    } else if (++failures > MAX_FAILURES) {
      throw new OfflineError('Google Drive does not take the file');
    }
  }
}

function nextLength(length: number, duration: number): number {
  const factor = Math.min(4, TIME_PER_PART / Math.max(1, duration));
  const units = Math.max(1, Math.floor((length * factor) / PART_UNIT));
  return Math.min(LARGEST_PART, units * PART_UNIT);
}
