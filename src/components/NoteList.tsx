import { ContextMenu } from '@base-ui/react/context-menu';
import {
  ArrowDownUp,
  File as FileIcon,
  FileText,
  Film,
  Image as ImageIcon,
  type LucideIcon,
  Menu as MenuIcon,
  Music,
  Plus,
  Search,
  SquarePen,
  X,
} from 'lucide-react';
import {
  type KeyboardEvent,
  memo,
  type RefObject,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { addToLibrary, createNote, emptyTrash } from '@/app/actions.ts';
import { isDemo } from '@/app/demo.ts';
import { openDialog } from '@/app/dialogs.ts';
import { allTargets } from '@/app/links.ts';
import { thumbnailOf } from '@/app/media.ts';
import {
  formatDate,
  formatFullDate,
  latestDate,
  listItems,
  markHits,
  parseQuery,
  type Query,
  snippetOf,
} from '@/app/notes.ts';
import { pickFiles, useCanPick } from '@/app/outside.ts';
import { type Sort, setPreferences, usePreferences } from '@/app/preferences.ts';
import { hrefOf, navigate, type Route, type View } from '@/app/route.ts';
import { getServices, useLibrary, useSync } from '@/app/services.ts';
import { describeFile, kindOf, type MediaKind } from '@/library/media.ts';
import { displayTitle } from '@/library/names.ts';
import { folderPath } from '@/library/places.ts';
import { type Attachment, type Id, type Item, isAttachment, isItemDirty } from '@/library/types.ts';
import { LOCAL_PHASES } from '@/sync/controller.ts';
import { DemoCard } from './DemoCard.tsx';
import { itemEntries } from './entries.ts';
import { FileInput } from './FileInput.tsx';
import { OnlyHereCard } from './OnlyHereCard.tsx';
import { dragProps } from './Sidebar.tsx';
import { ActionMenu, Button, cx, IconButton, MenuEntries, menuPopupClass } from './ui.tsx';

function Marked({ text, query }: { text: string; query: Query | null }) {
  return markHits(text, query).map(({ text: piece, isHit }, index) =>
    isHit ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: pieces of one text have no other identity
      <mark key={index} className="hit">
        {piece}
      </mark>
    ) : (
      piece
    ),
  );
}

const ICONS: Record<MediaKind, LucideIcon> = {
  picture: ImageIcon,
  sound: Music,
  video: Film,
  pdf: FileText,
  text: FileText,
  other: FileIcon,
};

/** The picture itself, or a sign for the kind of file. */
function Thumbnail({ file }: { file: Attachment }) {
  const { library } = getServices();
  const [url, setUrl] = useState('');
  const kind = kindOf(file);
  const canShow = kind === 'picture' && library.hasData(file);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the MD5 says when it is another picture
  useEffect(() => {
    if (!canShow) return;
    let isCurrent = true;
    thumbnailOf(file).then(
      (next) => isCurrent && setUrl(next),
      () => {},
    );
    return () => {
      isCurrent = false;
    };
  }, [file.md5, canShow]);
  const Icon = ICONS[kind];
  return (
    <span className="mt-0.5 flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-md border border-line bg-paper text-faint">
      {url && canShow ? (
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        <Icon size={18} strokeWidth={1.7} aria-hidden="true" />
      )}
    </span>
  );
}

interface RowProps {
  item: Item;
  view: View;
  query: Query | null;
  isActive: boolean;
  /** Changed here, but not in Drive yet. */
  isPending: boolean;
  /** Whether nothing shows it or links to it. Only known for files. */
  isUnused: boolean;
  path: string;
}

const Row = memo(function Row(props: RowProps) {
  const { item, view, query, isActive, isPending, isUnused, path } = props;
  const isFile = isAttachment(item);
  const at = item.trashedAt ?? latestDate(item);
  const text = isFile ? describeFile(item) : snippetOf(item, query);
  return (
    <li
      data-item={item.id}
      className={cx(
        '[content-visibility:auto]',
        isFile ? '[contain-intrinsic-size:auto_4.75rem]' : '[contain-intrinsic-size:auto_5.25rem]',
      )}
    >
      <a
        href={hrefOf({ view, itemId: item.id })}
        aria-current={isActive ? 'true' : undefined}
        className={cx(
          'mx-2 my-px flex gap-3 rounded-lg px-3 py-2.5 -outline-offset-2',
          isActive ? 'bg-wash-strong' : 'hover:bg-wash',
        )}
        {...dragProps({ type: 'item', id: item.id })}
      >
        {isFile && <Thumbnail file={item} />}
        <span className="min-w-0 grow">
          <span className="flex items-baseline gap-1.5">
            {!isFile && item.pinned && (
              <span role="img" aria-label="Pinned" className="font-mono text-mark">
                *
              </span>
            )}
            <span
              className={cx(
                'min-w-0 grow truncate',
                isFile ? 'font-medium' : 'font-semibold',
                item.title.trim() ? 'text-ink' : isActive ? 'text-soft' : 'text-faint',
              )}
            >
              <Marked text={displayTitle(item.title)} query={query} />
            </span>
            {isPending && (
              <span
                role="img"
                aria-label="Not in Google Drive yet"
                title="Not in Google Drive yet"
                className="size-1.5 shrink-0 self-center rounded-full border border-pencil"
              />
            )}
          </span>
          {text && (
            <span
              className={cx(
                'text-[0.8125rem] leading-[1.42] text-soft',
                isFile ? 'block truncate' : 'mt-0.5 line-clamp-2',
              )}
            >
              {isFile ? text : <Marked text={text} query={query} />}
            </span>
          )}
          <span
            className={cx(
              'flex gap-2 text-xs',
              !isFile && 'mt-1',
              isActive ? 'text-soft' : 'text-faint',
            )}
          >
            <time
              dateTime={new Date(at).toISOString()}
              title={formatFullDate(at)}
              className="shrink-0"
            >
              {formatDate(at)}
            </time>
            {isUnused && <span className="shrink-0">Not used</span>}
            {path && <span className="truncate">{path}</span>}
          </span>
        </span>
      </a>
    </li>
  );
});

const SORT_NAMES: Record<Sort, string> = {
  updated: 'Last edited',
  created: 'Date created',
  title: 'Title',
};

const SEARCH_HINTS: Partial<Record<View['type'], string>> = {
  all: 'Search all notes',
  outside: 'Search these files',
};

/** How many entries are added to the list at a time while scrolling. */
const PAGE = 120;

function useViewName(view: View): string {
  const { library } = getServices();
  switch (view.type) {
    case 'pinned':
      return 'Pinned';
    case 'files':
      return 'Files';
    case 'outside':
      return 'Elsewhere in Drive';
    case 'trash':
      return 'Trash';
    case 'tag':
      return `#${view.tag}`;
    case 'folder':
      return library.folders.get(view.id)?.name ?? 'Folder';
    default:
      return 'All notes';
  }
}

function EmptyList({ view, query }: { view: View; query: string }) {
  const { phase } = useSync();
  const canPick = useCanPick();
  if (query) {
    return (
      <div className="px-5 py-10 text-center text-soft">
        <p>Nothing found for “{query}”.</p>
        {view.type !== 'all' && (
          <Button
            className="mt-4"
            onClick={() => navigate({ view: { type: 'all' }, itemId: null })}
          >
            Search all notes
          </Button>
        )}
      </div>
    );
  }
  const text = {
    all: 'No notes yet.',
    pinned: 'Pin the notes you need often, and they stay here.',
    files: 'Paste or drop a picture into a note, and it shows up here.',
    outside:
      'Markdown files from other folders of your Google Drive show up here once you open them.',
    trash: 'The trash is empty.',
    folder: 'This folder is empty.',
    tag: 'No notes with this tag.',
  }[view.type];
  return (
    <div className="px-5 py-10 text-center text-soft">
      <p>{text}</p>
      {['all', 'folder', 'tag'].includes(view.type) && (
        <Button look="primary" className="mt-4" onClick={() => createNote(view)}>
          New note
        </Button>
      )}
      {view.type === 'outside' && canPick && (
        <Button look="primary" className="mt-4" onClick={() => void pickFiles()}>
          Open files from Drive…
        </Button>
      )}
      {view.type === 'all' && phase === 'disconnected' && (
        <p className="mt-6 text-[0.8125rem]">
          Notes from another device?{' '}
          <button
            type="button"
            className="text-pencil underline underline-offset-2"
            onClick={() => openDialog({ type: 'settings' })}
          >
            Connect Google Drive
          </button>
        </p>
      )}
    </div>
  );
}

export function NoteList({
  route: { view, itemId },
  searchRef,
  onOpenSidebar,
}: {
  route: Route;
  searchRef: RefObject<HTMLInputElement | null>;
  /** Missing if the sidebar is always visible. */
  onOpenSidebar?: () => void;
}) {
  const { library } = getServices();
  const { notes, files, folders } = useLibrary();
  const { sort } = usePreferences();
  const { phase } = useSync();
  const canPick = useCanPick();
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim());
  const [limit, setLimit] = useState(PAGE);
  const [target, setTarget] = useState<Id | null>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const name = useViewName(view);
  const viewKey = hrefOf({ view, itemId: null });

  // biome-ignore lint/correctness/useExhaustiveDependencies: another view starts from its top
  useEffect(() => {
    setLimit(PAGE);
    listRef.current?.scrollTo(0, 0);
  }, [viewKey, query, sort]);

  const parsed = useMemo(() => parseQuery(query), [query]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `viewKey` stands for `view`
  const found = useMemo(
    () => listItems([...notes, ...files], view, sort, parsed),
    [notes, files, viewKey, sort, parsed],
  );
  const isFiles = view.type === 'files';
  const isOutsideView = view.type === 'outside';
  // biome-ignore lint/correctness/useExhaustiveDependencies: any note or folder can change it
  const used = useMemo(
    () => (isFiles ? allTargets(library) : null),
    [isFiles, notes, files, folders],
  );
  const paths = useMemo(() => {
    const names = new Map<Id, string>();
    for (const { id } of folders) names.set(id, folderPath(library.folders, id).join(' / '));
    return names;
  }, [folders, library]);

  const hasMore = found.length > limit;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a longer list moves the end
  useEffect(() => {
    const end = endRef.current;
    if (!hasMore || !end) return;
    const observer = new IntersectionObserver(
      ([entry]) => entry?.isIntersecting && setLimit((count) => count + PAGE),
      { root: listRef.current, rootMargin: '600px' },
    );
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  const isSyncing = phase !== 'starting' && !LOCAL_PHASES.includes(phase);
  const isTrash = view.type === 'trash';
  const targetItem = target ? library.item(target) : undefined;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const links = [...(listRef.current?.querySelectorAll<HTMLElement>('li > a') ?? [])];
    const at = links.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? links[at + 1] : links[at - 1];
    event.preventDefault();
    if (next) next.focus();
    else if (event.key === 'ArrowUp') searchRef.current?.focus();
  };

  return (
    <section aria-label={name} className="flex h-full flex-col bg-tray">
      <header className="flex h-13 shrink-0 items-center gap-0.5 pr-2 pl-5 max-sm:pt-[env(safe-area-inset-top)]">
        {onOpenSidebar && (
          <IconButton label="Library" icon={MenuIcon} onClick={onOpenSidebar} className="-ml-2.5" />
        )}
        <h1 className="min-w-0 grow truncate text-[0.9375rem] font-semibold tracking-tight">
          {name}
        </h1>
        {isTrash ? (
          found.length > 0 && <Button onClick={() => void emptyTrash()}>Empty trash</Button>
        ) : (
          <>
            <ActionMenu
              entries={(['updated', 'created', 'title'] as const).map((value) => ({
                label: SORT_NAMES[value],
                isChecked: sort === value,
                onSelect: () => setPreferences({ sort: value }),
              }))}
              trigger={<IconButton label="Sort by" icon={ArrowDownUp} />}
            />
            {isFiles && (
              <IconButton
                label="Add files"
                icon={Plus}
                onClick={() => filesRef.current?.click()}
                className="text-pencil"
              />
            )}
            {isOutsideView && canPick && (
              <IconButton
                label="Open files from Drive"
                icon={Plus}
                onClick={() => void pickFiles()}
                className="text-pencil"
              />
            )}
            {!isFiles && !isOutsideView && (
              <IconButton
                label="New note"
                icon={SquarePen}
                shortcut="Alt-n"
                onClick={() => createNote(view)}
                className="text-pencil"
              />
            )}
            <FileInput inputRef={filesRef} onPick={(picked) => void addToLibrary(picked)} />
          </>
        )}
      </header>

      {/* biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the links */}
      <div className="flex min-h-0 grow flex-col" onKeyDown={onKeyDown}>
        <div className="relative mx-5 mb-2 shrink-0">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-faint"
          />
          <input
            ref={searchRef}
            type="search"
            enterKeyHint="search"
            aria-label={`Search in ${name}`}
            placeholder={SEARCH_HINTS[view.type] ?? `Search in ${name}`}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && search) {
                event.stopPropagation();
                setSearch('');
              }
              if (event.key === 'Enter' && found[0]) navigate({ view, itemId: found[0].id });
            }}
            className="h-8 w-full rounded-md border border-line bg-paper px-8 text-[0.8125rem] outline-none placeholder:truncate focus:border-pencil pointer-coarse:h-10 pointer-coarse:text-base [&::-webkit-search-cancel-button]:hidden"
          />
          {search && (
            <IconButton
              label="Clear search"
              icon={X}
              isSmall
              onClick={() => {
                setSearch('');
                searchRef.current?.focus();
              }}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            />
          )}
        </div>

        <div ref={listRef} className="min-h-0 grow overflow-y-auto pb-20">
          {isTrash && found.length > 0 && (
            <p className="px-5 pb-2 text-[0.8125rem] text-faint">
              Everything here is deleted for good after 30 days.
            </p>
          )}
          <ContextMenu.Root
            onOpenChange={(isOpen, { event }) => {
              if (!isOpen) return;
              const row = (event.target as Element).closest<HTMLElement>('[data-item]');
              setTarget(row?.dataset.item ?? null);
            }}
          >
            <ContextMenu.Trigger render={<ul />}>
              {found.slice(0, limit).map((item) => (
                <Row
                  key={item.id}
                  item={item}
                  view={view}
                  query={parsed}
                  isActive={item.id === itemId}
                  isPending={isSyncing && isItemDirty(item)}
                  isUnused={used !== null && !used.has(item.id)}
                  path={
                    view.type !== 'folder' && item.folderId ? (paths.get(item.folderId) ?? '') : ''
                  }
                />
              ))}
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Positioner className="z-40 outline-none">
                <ContextMenu.Popup className={menuPopupClass}>
                  <MenuEntries
                    entries={
                      targetItem
                        ? itemEntries(targetItem)
                        : [{ label: 'New note', icon: SquarePen, onSelect: () => createNote(view) }]
                    }
                  />
                </ContextMenu.Popup>
              </ContextMenu.Positioner>
            </ContextMenu.Portal>
          </ContextMenu.Root>
          {hasMore && <div ref={endRef} className="h-px" />}
          {found.length === 0 && <EmptyList view={view} query={query} />}
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {query && `${found.length} found`}
      </p>
      {isDemo ? <DemoCard /> : <OnlyHereCard />}
    </section>
  );
}
