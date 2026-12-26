import {
  Copy,
  Download,
  ExternalLink,
  FolderInput,
  History,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  deleteForever,
  downloadItem,
  duplicateNote,
  restoreItem,
  trashItem,
} from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { driveAddress } from '@/app/outside.ts';
import { getServices } from '@/app/services.ts';
import { type Item, isAttachment, isOutside } from '@/library/types.ts';
import type { MenuAction, MenuEntry } from './ui.tsx';

/** What it means to take something out of the trash depends on whose folder it is in. */
export const deleteLabel = (item: Item): string =>
  isOutside(item) ? 'Remove from NoteSync' : 'Delete forever';

/** Everything that can be done with a note or a file. An open note has its own button for pinning. */
export function itemEntries(item: Item, extra?: MenuEntry): MenuEntry[] {
  const { library } = getServices();
  const { id, pinned, synced } = item;
  if (item.trashedAt !== null) {
    return [
      { label: 'Restore', icon: RotateCcw, onSelect: () => restoreItem(id) },
      null,
      {
        label: deleteLabel(item),
        icon: Trash2,
        isDanger: true,
        onSelect: () => void deleteForever(id),
      },
    ];
  }
  const pin: MenuAction = {
    label: pinned ? 'Unpin' : 'Pin to the top',
    icon: pinned ? PinOff : Pin,
    onSelect: () => library.setPinned(id, !pinned),
  };
  const move: MenuAction = {
    label: 'Move to…',
    icon: FolderInput,
    onSelect: () => openDialog({ type: 'move-item', id }),
  };
  const save: MenuAction = {
    label: 'Download',
    icon: Download,
    onSelect: () => downloadItem(item),
  };
  const show: MenuAction[] = synced
    ? [
        {
          label: 'Show in Google Drive',
          icon: ExternalLink,
          onSelect: () => window.open(driveAddress(synced.fileId), '_blank', 'noopener,noreferrer'),
        },
      ]
    : [];
  const trash: MenuAction = {
    label: 'Move to trash',
    icon: Trash2,
    isDanger: true,
    onSelect: () => trashItem(id),
  };
  if (isAttachment(item)) {
    const rename: MenuAction = {
      label: 'Rename…',
      icon: Pencil,
      onSelect: () => openDialog({ type: 'rename-file', id }),
    };
    return [rename, move, save, ...show, ...(extra ? [extra] : []), null, trash];
  }
  return [
    ...(extra ? [] : [pin]),
    move,
    { label: 'Duplicate', icon: Copy, onSelect: () => duplicateNote(id) },
    save,
    {
      label: 'Earlier versions…',
      icon: History,
      onSelect: () => openDialog({ type: 'versions', id }),
    },
    ...show,
    ...(extra ? [extra] : []),
    null,
    trash,
  ];
}
