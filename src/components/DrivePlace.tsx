import { driveAddress } from '@/app/outside.ts';
import { type Item, isOutside } from '@/library/types.ts';

/** Says that a file is not in the NoteSync folder, and leads to where it is. */
export function DrivePlace({ item }: { item: Item }) {
  if (!item.synced || !isOutside(item)) return null;
  return (
    <>
      <span aria-hidden="true">·</span>
      <a
        href={driveAddress(item.synced.fileId)}
        target="_blank"
        rel="noreferrer"
        title="Show it in Google Drive"
        className="-mx-1 rounded px-1 hover:bg-wash hover:text-ink"
      >
        <span aria-hidden="true" className="mr-1 font-mono text-mark">
          &gt;
        </span>
        Elsewhere in Drive
      </a>
    </>
  );
}
