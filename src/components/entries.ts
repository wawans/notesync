import {
  Copy,
  Download,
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
import { getServices } from '@/app/services.ts';
import { type Item, isAttachment } from '@/library/types.ts';
import type { MenuAction, MenuEntry } from './ui.tsx';

/** Everything that can be done with a note or a file. An open note has its own button for pinning. */
export function itemEntries(item: Item, extra?: MenuEntry): MenuEntry[] {
  const { library } = getServices();
  const { id, pinned } = item;
  if (item.trashedAt !== null) {
    return [
      { label: 'Restore', icon: RotateCcw, onSelect: () => restoreItem(id) },
      null,
      {
        label: 'Delete forever',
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
    return [rename, move, save, ...(extra ? [extra] : []), null, trash];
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
    ...(extra ? [extra] : []),
    null,
    trash,
  ];
}
