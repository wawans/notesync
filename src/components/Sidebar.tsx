import { ContextMenu } from '@base-ui/react/context-menu';
import {
  ChevronRight,
  Ellipsis,
  FilePlus2,
  FolderInput,
  FolderPlus,
  Pencil,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import { type DragEvent, type KeyboardEvent, type ReactNode, useMemo, useState } from 'react';
import {
  createNote,
  deleteFolder,
  moveFolder,
  moveItem,
  renameFolder,
  trashItem,
} from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { DRAG_TYPE } from '@/app/incoming.ts';
import { buildFolderTree, countTags, type FolderNode } from '@/app/notes.ts';
import { hasFinePointer } from '@/app/platform.ts';
import { setPreferences, usePreferences } from '@/app/preferences.ts';
import { hrefOf, navigate, sameView, useRoute, type View } from '@/app/route.ts';
import { getServices, useLibrary } from '@/app/services.ts';
import { cleanTitle } from '@/library/names.ts';
import { type Folder, type Id, isOutside } from '@/library/types.ts';
import { Logo } from './Logo.tsx';
import { SyncButton } from './SyncButton.tsx';
import {
  ActionMenu,
  cx,
  IconButton,
  iconButtonClass,
  MenuEntries,
  type MenuEntry,
  menuPopupClass,
} from './ui.tsx';

/** What is being dragged. The drop handlers can't read the data before the drop. */
type Dragged = { type: 'item' | 'folder'; id: Id };
let dragged: Dragged | null = null;

export function dragProps(item: Dragged) {
  return {
    draggable: hasFinePointer(),
    onDragStart: (event: DragEvent) => {
      dragged = item;
      // Dropped into a text, it becomes a link.
      event.dataTransfer.effectAllowed = item.type === 'item' ? 'copyMove' : 'move';
      // Browsers would add the address of the page, and other places would take that.
      event.dataTransfer.clearData();
      event.dataTransfer.setData(DRAG_TYPE, item.id);
      event.stopPropagation();
    },
    onDragEnd: () => {
      dragged = null;
    },
  };
}

function useDrop(accept: (item: Dragged) => (() => void) | null) {
  const [isOver, setIsOver] = useState(false);
  return {
    isOver,
    dropProps: {
      onDragOver: (event: DragEvent) => {
        if (!dragged || !accept(dragged)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setIsOver(true);
      },
      onDragLeave: () => setIsOver(false),
      onDrop: (event: DragEvent) => {
        setIsOver(false);
        const drop = dragged && accept(dragged);
        if (!drop) return;
        event.preventDefault();
        drop();
      },
    },
  };
}

const rowClass = (isActive: boolean, isOver = false) =>
  cx(
    'group/row relative flex h-7.5 items-center rounded-md pr-1 text-ink pointer-coarse:h-10.5',
    isActive ? 'bg-wash-strong' : 'hover:bg-wash',
    isOver && 'ring-2 ring-pencil ring-inset',
  );

/** The mark in front of each entry is the one Markdown uses for the same thing. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <span
      aria-hidden="true"
      className="w-4.5 shrink-0 text-center font-mono text-[0.8125rem] text-mark"
    >
      {children}
    </span>
  );
}

function Count({ value }: { value: number }) {
  return (
    <span className="shrink-0 px-1.5 text-xs text-faint tabular-nums">
      {value > 0 ? value.toLocaleString() : ''}
    </span>
  );
}

function ViewLink({
  view,
  glyph,
  label,
  count,
  accept = () => null,
}: {
  view: View;
  glyph: string;
  label: string;
  count: number;
  accept?: (item: Dragged) => (() => void) | null;
}) {
  const route = useRoute();
  const { isOver, dropProps } = useDrop(accept);
  const isActive = sameView(route.view, view);
  return (
    <a
      href={hrefOf({ view, itemId: null })}
      aria-current={isActive ? 'page' : undefined}
      draggable={false}
      className={cx(rowClass(isActive, isOver), 'gap-1.5 pl-3.5')}
      {...dropProps}
    >
      <Glyph>{glyph}</Glyph>
      <span className="min-w-0 grow truncate">{label}</span>
      <Count value={count} />
    </a>
  );
}

function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="mt-4 mb-0.5 flex h-7 items-center justify-between pr-1 pl-3.5">
      <h2 className="text-xs font-medium text-faint">{children}</h2>
      {action}
    </div>
  );
}

/* --------------------------------------------------------------- folders */

/** Which row of the tree is a text field at the moment. */
type Editing = { type: 'create'; parentId: Id | null } | { type: 'rename'; id: Id } | null;

function NameField({
  depth,
  initial = '',
  onDone,
}: {
  depth: number;
  initial?: string;
  onDone: (name: string | null) => void;
}) {
  const [name, setName] = useState(initial);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') onDone(cleanTitle(name) || null);
    if (event.key === 'Escape') {
      event.stopPropagation();
      onDone(null);
    }
  };
  return (
    <div
      className="flex h-7.5 items-center gap-1.5 pr-1 pointer-coarse:h-10.5"
      style={{ paddingLeft: `${0.875 + depth * 0.875}rem` }}
    >
      <Glyph>/</Glyph>
      <input
        // biome-ignore lint/a11y/noAutofocus: the field appears because someone asked for it
        autoFocus
        aria-label="Folder name"
        placeholder="Folder name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.target.select()}
        onBlur={() => onDone(cleanTitle(name) || null)}
        onKeyDown={onKeyDown}
        className="h-6 w-full min-w-0 rounded border border-pencil bg-paper px-1.5 outline-none pointer-coarse:h-8"
      />
    </div>
  );
}

function FolderRow({
  node,
  depth,
  editing,
  setEditing,
}: {
  node: FolderNode;
  depth: number;
  editing: Editing;
  setEditing: (editing: Editing) => void;
}) {
  const route = useRoute();
  const { library } = getServices();
  const { closedFolders } = usePreferences();
  const { folder, children, count } = node;
  const isOpen = !closedFolders.includes(folder.id);
  const view: View = { type: 'folder', id: folder.id };
  const isActive = sameView(route.view, view);
  const isCreating = editing?.type === 'create' && editing.parentId === folder.id;

  const { isOver, dropProps } = useDrop(({ type, id }) => {
    if (type === 'item') return () => moveItem(id, folder.id);
    if (library.folderTree(id).has(folder.id)) return null;
    return () => moveFolder(id, folder.id);
  });

  const toggle = (open: boolean) =>
    setPreferences({
      closedFolders: open
        ? closedFolders.filter((id) => id !== folder.id)
        : [...closedFolders, folder.id],
    });

  const entries: MenuEntry[] = [
    { label: 'New note', icon: FilePlus2, onSelect: () => createNote(view) },
    {
      label: 'New folder inside',
      icon: FolderPlus,
      onSelect: () => {
        toggle(true);
        setEditing({ type: 'create', parentId: folder.id });
      },
    },
    null,
    {
      label: 'Rename',
      icon: Pencil,
      onSelect: () => setEditing({ type: 'rename', id: folder.id }),
    },
    {
      label: 'Move to…',
      icon: FolderInput,
      onSelect: () => openDialog({ type: 'move-folder', id: folder.id }),
    },
    null,
    {
      label: 'Delete',
      icon: Trash2,
      isDanger: true,
      onSelect: () => void deleteFolder(folder.id),
    },
  ];

  if (editing?.type === 'rename' && editing.id === folder.id) {
    return (
      <li>
        <NameField
          depth={depth}
          initial={folder.name}
          onDone={(name) => {
            if (name && name !== folder.name) renameFolder(folder.id, name);
            setEditing(null);
          }}
        />
      </li>
    );
  }

  return (
    <li>
      <ContextMenu.Root>
        <ContextMenu.Trigger
          className={rowClass(isActive, isOver)}
          {...dragProps({ type: 'folder', id: folder.id })}
          {...dropProps}
        >
          {children.length > 0 && (
            <button
              type="button"
              aria-label={isOpen ? `Close ${folder.name}` : `Open ${folder.name}`}
              aria-expanded={isOpen}
              onClick={() => toggle(!isOpen)}
              className="absolute z-1 flex h-full w-4 items-center justify-center text-faint hover:text-ink"
              style={{ left: `${depth * 0.875}rem` }}
            >
              <ChevronRight
                size={13}
                aria-hidden="true"
                className={cx('transition-transform duration-100', isOpen && 'rotate-90')}
              />
            </button>
          )}
          <a
            href={hrefOf({ view, itemId: null })}
            aria-current={isActive ? 'page' : undefined}
            draggable={false}
            className="flex h-full min-w-0 grow items-center gap-1.5 rounded-md"
            style={{ paddingLeft: `${0.875 + depth * 0.875}rem` }}
          >
            <Glyph>/</Glyph>
            <span className="min-w-0 grow truncate">{folder.name}</span>
            <span className="group-focus-within/row:hidden group-hover/row:hidden pointer-coarse:hidden">
              <Count value={count} />
            </span>
          </a>
          <ActionMenu
            entries={entries}
            finalFocus={false}
            trigger={
              <button
                type="button"
                aria-label={`Actions for ${folder.name}`}
                className={cx(
                  iconButtonClass(false, true),
                  'opacity-0 group-focus-within/row:opacity-100 group-hover/row:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100',
                  // Takes up the space of the number it replaces.
                  'not-group-focus-within/row:not-group-hover/row:not-data-popup-open:pointer-fine:absolute not-group-focus-within/row:not-group-hover/row:not-data-popup-open:pointer-fine:right-1',
                )}
              >
                <Ellipsis size={15} aria-hidden="true" />
              </button>
            }
          />
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-40 outline-none">
            <ContextMenu.Popup className={menuPopupClass} finalFocus={false}>
              <MenuEntries entries={entries} />
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {(isOpen || isCreating) && (children.length > 0 || isCreating) && (
        <FolderList
          nodes={children}
          depth={depth + 1}
          parentId={folder.id}
          editing={editing}
          setEditing={setEditing}
        />
      )}
    </li>
  );
}

function FolderList({
  nodes,
  depth,
  parentId,
  editing,
  setEditing,
}: {
  nodes: FolderNode[];
  depth: number;
  parentId: Id | null;
  editing: Editing;
  setEditing: (editing: Editing) => void;
}) {
  const { library } = getServices();
  const isCreating = editing?.type === 'create' && editing.parentId === parentId;
  return (
    <ul>
      {isCreating && (
        <li>
          <NameField
            depth={depth}
            onDone={(name) => {
              setEditing(null);
              if (!name) return;
              const folder: Folder = library.createFolder(name, parentId);
              navigate({ view: { type: 'folder', id: folder.id }, itemId: null });
            }}
          />
        </li>
      )}
      {nodes.map((node) => (
        <FolderRow
          key={node.folder.id}
          node={node}
          depth={depth}
          editing={editing}
          setEditing={setEditing}
        />
      ))}
    </ul>
  );
}

/* --------------------------------------------------------------- sidebar */

export function Sidebar() {
  const route = useRoute();
  const { library } = getServices();
  const { notes, files, folders } = useLibrary();
  const [editing, setEditing] = useState<Editing>(null);
  const tree = useMemo(
    () => buildFolderTree(folders, [...notes, ...files]),
    [folders, notes, files],
  );
  const tags = useMemo(() => countTags(notes), [notes]);
  const counts = useMemo(() => {
    const live = notes.filter((note) => note.trashedAt === null);
    const liveFiles = files.filter((file) => file.trashedAt === null);
    return {
      all: live.length,
      pinned: live.filter((note) => note.pinned).length,
      files: liveFiles.length,
      outside: [...live, ...liveFiles].filter(isOutside).length,
      trash: notes.length - live.length + files.length - liveFiles.length,
    };
  }, [notes, files]);

  return (
    <nav aria-label="Library" className="flex h-full flex-col bg-desk select-none">
      <div className="flex h-13 shrink-0 items-center gap-2 pl-4 text-pencil">
        <Logo />
        <span className="text-[0.9375rem] font-semibold tracking-tight text-ink">NoteSync</span>
      </div>

      <div className="min-h-0 grow overflow-y-auto px-2 pb-4">
        <ViewLink
          view={{ type: 'all' }}
          glyph="-"
          label="All notes"
          count={counts.all}
          accept={({ type, id }) => {
            // Dropping something here takes it out of its folder.
            if (type === 'folder') return () => moveFolder(id, null);
            const item = library.item(id);
            return item?.folderId || item?.trashedAt ? () => moveItem(id, null) : null;
          }}
        />
        <ViewLink
          view={{ type: 'pinned' }}
          glyph="*"
          label="Pinned"
          count={counts.pinned}
          accept={({ type, id }) =>
            type === 'item' && library.notes.get(id)?.trashedAt === null
              ? () => library.setPinned(id, true)
              : null
          }
        />
        {(counts.files > 0 || route.view.type === 'files') && (
          <ViewLink view={{ type: 'files' }} glyph="!" label="Files" count={counts.files} />
        )}
        {(counts.outside > 0 || route.view.type === 'outside') && (
          <ViewLink
            view={{ type: 'outside' }}
            glyph=">"
            label="Elsewhere in Drive"
            count={counts.outside}
          />
        )}
        <ViewLink
          view={{ type: 'trash' }}
          glyph="~"
          label="Trash"
          count={counts.trash}
          accept={({ type, id }) =>
            () =>
              type === 'item' ? trashItem(id) : void deleteFolder(id)
            }
        />

        <SectionTitle
          action={
            <IconButton
              label="New folder"
              icon={Plus}
              isSmall
              onClick={() => setEditing({ type: 'create', parentId: null })}
            />
          }
        >
          Folders
        </SectionTitle>
        {tree.length > 0 || editing ? (
          <FolderList
            nodes={tree}
            depth={0}
            parentId={null}
            editing={editing}
            setEditing={setEditing}
          />
        ) : (
          <p className="px-3.5 text-[0.8125rem] text-faint">None yet</p>
        )}

        {tags.length > 0 && (
          <>
            <SectionTitle>Tags</SectionTitle>
            {tags.map(({ tag, count }) => (
              <ViewLink key={tag} view={{ type: 'tag', tag }} glyph="#" label={tag} count={count} />
            ))}
          </>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1 border-t border-line p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <SyncButton />
        <IconButton
          label="Settings"
          icon={Settings}
          onClick={() => openDialog({ type: 'settings' })}
        />
      </div>
    </nav>
  );
}
