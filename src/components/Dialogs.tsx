import { Folder as FolderIcon, FolderPlus } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { moveNote } from '@/app/actions.ts';
import { closeDialog, type DialogState, useDialog } from '@/app/dialogs.ts';
import { buildFolderTree, type FolderNode } from '@/app/notes.ts';
import { hasFinePointer, keyLabel } from '@/app/platform.ts';
import { getServices, useLibrary } from '@/app/services.ts';
import { cleanTitle } from '@/library/names.ts';
import type { Id } from '@/library/types.ts';
import { DriveQuestions } from './DriveQuestions.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { Button, cx, Modal, Question } from './ui.tsx';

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
  state: Extract<DialogState, { type: 'move-note' | 'move-folder' }>;
}) {
  const { library } = getServices();
  const { notes, folders } = useLibrary();
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);
  const isNote = state.type === 'move-note';
  const current = isNote
    ? library.notes.get(state.id)?.folderId
    : library.folders.get(state.id)?.parentId;

  const places = useMemo(() => {
    // A folder can't go into itself.
    const hidden = isNote ? new Set<Id>() : library.folderTree(state.id);
    return [
      { id: null, name: 'No folder', path: 'No folder', depth: 0 },
      ...flatten(buildFolderTree(folders, notes), 0, [], hidden),
    ];
  }, [folders, notes, isNote, state.id, library]);

  const wanted = cleanTitle(filter);
  const shown = places.filter(({ path }) => path.toLowerCase().includes(wanted.toLowerCase()));
  const isNew = wanted && !places.some(({ name }) => name.toLowerCase() === wanted.toLowerCase());

  const move = (folderId: Id | null) => {
    closeDialog();
    if (isNote) moveNote(state.id, folderId);
    else library.moveFolder(state.id, folderId);
  };
  const first = shown[0];

  return (
    <Modal
      isOpen={isOpen}
      onClose={closeDialog}
      title={isNote ? 'Move the note to' : 'Move the folder to'}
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
      {(shown?.type === 'move-note' || shown?.type === 'move-folder') && (
        <MoveDialog key={shown.id} isOpen={isOpen} state={shown} />
      )}
      {shown?.type === 'confirm' && (
        <ConfirmDialog key={shown.title} isOpen={isOpen} state={shown} />
      )}
      <DriveQuestions />
    </>
  );
}
