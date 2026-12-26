import { Dialog } from '@base-ui/react/dialog';
import { Download, FileSymlink, Folder as FolderIcon, FolderPlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { downloadItem, moveFolder, moveItem, renameFile } from '@/app/actions.ts';
import { closeDialog, type DialogState, useDialog } from '@/app/dialogs.ts';
import { openItem } from '@/app/links.ts';
import { readyUrlOf, urlOf } from '@/app/media.ts';
import { buildFolderTree, type FolderNode } from '@/app/notes.ts';
import { hasFinePointer, keyLabel } from '@/app/platform.ts';
import { getServices, useLibrary } from '@/app/services.ts';
import { describeFile } from '@/library/media.ts';
import { cleanTitle, displayTitle, extensionOf } from '@/library/names.ts';
import { type Id, isAttachment } from '@/library/types.ts';
import { DriveQuestions } from './DriveQuestions.tsx';
import { PlansDialog, PricesDialog } from './PlanDialogs.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { Button, cx, iconButtonClass, Modal, Question } from './ui.tsx';
import { VersionsDialog } from './VersionsDialog.tsx';

/* --------------------------------------------------------------- confirm */

type ConfirmState = Extract<DialogState, { type: 'confirm' }>;

function ConfirmDialog({ isOpen, state }: { isOpen: boolean; state: ConfirmState }) {
  const [isOptionSet, setIsOptionSet] = useState(false);
  const { title, text, action, isDanger, option, answer } = state;
  return (
    <Question
      isOpen={isOpen}
      onDismiss={() => answer({ isConfirmed: false, isOptionSet: false })}
      title={title}
      text={text}
    >
      {option && (
        <label className="mt-3 flex items-start gap-2">
          <input
            type="checkbox"
            className="task-box mt-0.5 shrink-0 text-base"
            checked={isOptionSet}
            onChange={(event) => setIsOptionSet(event.target.checked)}
          />
          {option}
        </label>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={() => answer({ isConfirmed: false, isOptionSet: false })}>Cancel</Button>
        <Button
          look={isDanger ? 'danger' : 'primary'}
          onClick={() => answer({ isConfirmed: true, isOptionSet })}
        >
          {action}
        </Button>
      </div>
    </Question>
  );
}

/* ------------------------------------------------------------------ move */

interface Place {
  id: Id | null;
  name: string;
  path: string;
  depth: number;
}

function flatten(nodes: FolderNode[], depth: number, parents: string[], hidden: Set<Id>): Place[] {
  return nodes.flatMap(({ folder, children }) => {
    if (hidden.has(folder.id)) return [];
    const path = [...parents, folder.name];
    return [
      { id: folder.id, name: folder.name, path: path.join(' / '), depth },
      ...flatten(children, depth + 1, path, hidden),
    ];
  });
}

function MoveDialog({
  isOpen,
  state,
}: {
  isOpen: boolean;
  state: Extract<DialogState, { type: 'move-item' | 'move-folder' }>;
}) {
  const { library } = getServices();
  const { notes, files, folders } = useLibrary();
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const item = state.type === 'move-item' ? library.item(state.id) : undefined;
  const isFolder = state.type === 'move-folder';
  const kind = isFolder ? 'folder' : item && isAttachment(item) ? 'file' : 'note';
  const current = isFolder ? library.folders.get(state.id)?.parentId : item?.folderId;

  const places = useMemo(() => {
    // A folder can't go into itself.
    const hidden = isFolder ? library.folderTree(state.id) : new Set<Id>();
    return [
      { id: null, name: 'No folder', path: 'No folder', depth: 0 },
      ...flatten(buildFolderTree(folders, [...notes, ...files]), 0, [], hidden),
    ];
  }, [folders, notes, files, isFolder, state.id, library]);

  const wanted = cleanTitle(filter);
  const shown = places.filter(({ path }) => path.toLowerCase().includes(wanted.toLowerCase()));
  const isNew = wanted && !places.some(({ name }) => name.toLowerCase() === wanted.toLowerCase());

  const move = (folderId: Id | null) => {
    closeDialog();
    if (isFolder) moveFolder(state.id, folderId);
    else moveItem(state.id, folderId);
  };
  const first = shown[0];

  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title={`Move the ${kind} to`}
      className="max-w-sm"
      // On touch screens the keyboard would cover the folders.
      initialFocus={hasFinePointer() ? filterRef : undefined}
    >
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          if (wanted && first) move(first.id);
          else if (isNew) move(library.createFolder(wanted).id);
        }}
      >
        <input
          ref={filterRef}
          aria-label="Find or create a folder"
          placeholder="Find or create a folder"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          className="mx-5 h-9 rounded-md border border-line-strong bg-paper px-3 outline-none focus:border-pencil pointer-coarse:h-11 pointer-coarse:text-base"
        />
        <ul className="mt-2 min-h-24 overflow-y-auto border-t border-line p-2">
          {shown.map(({ id, name, path, depth }) => (
            <li key={id ?? 'top'}>
              <button
                type="button"
                disabled={id === (current ?? null)}
                onClick={() => move(id)}
                className="flex h-8 w-full items-center gap-2 rounded-md pr-3 text-left hover:bg-wash disabled:text-faint pointer-coarse:h-11"
                style={{ paddingLeft: `${0.75 + (wanted ? 0 : depth) * 1}rem` }}
              >
                <FolderIcon
                  size={15}
                  aria-hidden="true"
                  className={cx('shrink-0 text-mark', id === null && 'invisible')}
                />
                <span className="truncate">{wanted ? path : name}</span>
                {id === (current ?? null) && <span className="ml-auto text-xs">is here now</span>}
              </button>
            </li>
          ))}
          {isNew && (
            <li>
              <button
                type="button"
                onClick={() => move(library.createFolder(wanted).id)}
                className="flex h-8 w-full items-center gap-2 rounded-md px-3 text-left text-pencil hover:bg-wash pointer-coarse:h-11"
              >
                <FolderPlus size={15} aria-hidden="true" className="shrink-0" />
                <span className="truncate">Create “{wanted}”</span>
              </button>
            </li>
          )}
        </ul>
      </form>
    </Modal>
  );
}

/* ----------------------------------------------------------------- files */

function RenameDialog({ isOpen, id }: { isOpen: boolean; id: Id }) {
  const title = getServices().library.item(id)?.title ?? '';
  const ending = extensionOf(title);
  const stem = ending ? title.slice(0, -ending.length - 1) : title;
  const [name, setName] = useState(stem);
  const fieldRef = useRef<HTMLInputElement>(null);
  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title="Rename the file"
      className="max-w-sm"
      initialFocus={fieldRef}
    >
      <form
        className="px-5 pb-5"
        onSubmit={(event) => {
          event.preventDefault();
          closeDialog();
          const wanted = cleanTitle(name);
          if (wanted) renameFile(id, wanted + (ending && title.slice(-ending.length - 1)));
        }}
      >
        <span className="flex items-center gap-1.5">
          <input
            ref={fieldRef}
            aria-label="Name"
            value={name}
            maxLength={200}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setName(event.target.value)}
            className="h-9 min-w-0 grow rounded-md border border-line-strong bg-paper px-3 outline-none focus:border-pencil pointer-coarse:h-11 pointer-coarse:text-base"
          />
          {ending && <span className="text-soft">.{ending}</span>}
        </span>
        <div className="mt-4 flex justify-end gap-2">
          <Button onClick={closeDialog}>Cancel</Button>
          <Button look="primary" type="submit" disabled={!cleanTitle(name)}>
            Rename
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** A picture in a note, as large as the screen allows. */
function PictureDialog({ isOpen, id }: { isOpen: boolean; id: Id }) {
  const file = getServices().library.files.get(id);
  const [url, setUrl] = useState(() => (file && readyUrlOf(file)) ?? '');
  const [hasFailed, setHasFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: every picture gets its own dialog
  useEffect(() => {
    if (file && !url) urlOf(file).then(setUrl, () => setHasFailed(true));
  }, []);
  if (!file) return null;
  const name = displayTitle(file.title);
  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && closeDialog()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-30 bg-desk transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup className="fixed inset-0 z-30 flex flex-col text-ink outline-none transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0">
          <header className="flex shrink-0 items-center gap-1 py-2 pr-2 pl-5 max-sm:pt-[max(0.5rem,env(safe-area-inset-top))]">
            <Dialog.Title className="min-w-0 truncate font-medium">{name}</Dialog.Title>
            <Dialog.Description className="ml-2 grow truncate text-[0.8125rem] text-soft max-sm:invisible">
              {describeFile(file)}
            </Dialog.Description>
            <button
              type="button"
              aria-label="Go to the file"
              title="Go to the file"
              onClick={() => openItem(id)}
              className={iconButtonClass()}
            >
              <FileSymlink size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Download"
              title="Download"
              onClick={() => downloadItem(file)}
              className={iconButtonClass()}
            >
              <Download size={17} aria-hidden="true" />
            </button>
            <Dialog.Close aria-label="Close" title="Close" className={iconButtonClass()}>
              <X size={17} aria-hidden="true" />
            </Dialog.Close>
          </header>
          {/* The space around the picture is large, and an easy target for closing it. */}
          <Dialog.Close
            render={<div />}
            nativeButton={false}
            tabIndex={-1}
            aria-hidden={!hasFailed}
            className="flex min-h-0 grow items-center justify-center p-4 pt-0"
          >
            {url && <img src={url} alt="" className="max-h-full max-w-full object-contain" />}
            {hasFailed && <p className="text-soft">The picture can’t be loaded right now.</p>}
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/* ------------------------------------------------------------- shortcuts */

const SHORTCUTS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'Everywhere',
    keys: [
      ['New note', 'Alt-n'],
      ['Search all notes', 'Mod-Shift-f'],
      ['Switch between editing and preview', 'Mod-e'],
      ['Hide the lists, show only the note', 'Mod-\\'],
      ['Sync now', 'Mod-s'],
    ],
  },
  {
    title: 'In the text',
    keys: [
      ['Find and replace', 'Mod-f'],
      ['Bold', 'Mod-b'],
      ['Italic', 'Mod-i'],
      ['Strikethrough', 'Mod-Shift-x'],
      ['Code', 'Mod-Shift-e'],
      ['Link', 'Mod-k'],
      ['Link to a note', '[['],
      ['Heading 1 to 3', 'Mod-Alt-1'],
      ['Back to plain text', 'Mod-Alt-0'],
      ['Numbered list', 'Mod-Shift-7'],
      ['Bulleted list', 'Mod-Shift-8'],
      ['Task list', 'Mod-Shift-9'],
      ['Check a task, or open a link', 'Mod-Enter'],
      ['Move a list item in or out', 'Tab'],
      ['Move a line up or down', 'Alt-↑'],
    ],
  },
];

function ShortcutsDialog({ isOpen }: { isOpen: boolean }) {
  const listRef = useRef<HTMLDivElement>(null);
  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title="Keyboard shortcuts"
      className="max-w-md"
      initialFocus={listRef}
    >
      <div
        ref={listRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: so that the arrow keys scroll it
        tabIndex={0}
        className="min-h-0 overflow-y-auto px-5 pb-5 outline-none"
      >
        {SHORTCUTS.map(({ title, keys }) => (
          <section key={title} className="mt-3 first:mt-0">
            <h3 className="mb-1 text-xs font-medium text-faint">{title}</h3>
            <dl>
              {keys.map(([label, shortcut]) => (
                <div
                  key={label}
                  className="flex items-baseline justify-between gap-4 border-b border-line py-1.5 last:border-0"
                >
                  <dt>{label}</dt>
                  <dd className="shrink-0 text-soft">{keyLabel(shortcut)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="mt-3 text-[0.8125rem] text-faint">
          Tab belongs to the text here. To leave the editor with the keyboard, press Escape and then
          Tab.
        </p>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ host */

/** Shows whichever dialog is open. The last one stays around while it fades out. */
export function Dialogs() {
  const dialog = useDialog();
  const lastRef = useRef<DialogState | null>(null);
  const [, redraw] = useState(0);
  if (dialog) lastRef.current = dialog;
  useEffect(() => {
    if (dialog) return;
    const timer = setTimeout(() => {
      lastRef.current = null;
      redraw((count) => count + 1);
    }, 200);
    return () => clearTimeout(timer);
  }, [dialog]);

  const shown = dialog ?? lastRef.current;
  const isOpen = dialog !== null;
  return (
    <>
      {shown?.type === 'settings' && <SettingsDialog isOpen={isOpen} />}
      {shown?.type === 'shortcuts' && <ShortcutsDialog isOpen={isOpen} />}
      {shown?.type === 'plans' && <PlansDialog isOpen={isOpen} />}
      {shown?.type === 'prices' && <PricesDialog isOpen={isOpen} />}
      {(shown?.type === 'move-item' || shown?.type === 'move-folder') && (
        <MoveDialog key={shown.id} isOpen={isOpen} state={shown} />
      )}
      {shown?.type === 'rename-file' && (
        <RenameDialog key={shown.id} isOpen={isOpen} id={shown.id} />
      )}
      {shown?.type === 'picture' && <PictureDialog key={shown.id} isOpen={isOpen} id={shown.id} />}
      {shown?.type === 'versions' && (
        <VersionsDialog key={shown.id} isOpen={isOpen} id={shown.id} />
      )}
      {shown?.type === 'confirm' && (
        <ConfirmDialog key={shown.title} isOpen={isOpen} state={shown} />
      )}
      <DriveQuestions />
    </>
  );
}
