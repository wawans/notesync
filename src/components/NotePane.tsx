import { ArrowLeft, Ellipsis, PanelLeft, Pin, Printer, Trash2 } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useDeferredValue,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  closeNote,
  createNote,
  deleteForever,
  leaveNote,
  restoreNote,
  takeFresh,
} from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { folderPath, formatDate, formatFullDate } from '@/app/notes.ts';
import { keyLabel } from '@/app/platform.ts';
import {
  getEditingMode,
  setPreferences,
  usePreferences,
  type ViewMode,
} from '@/app/preferences.ts';
import { currentRoute } from '@/app/route.ts';
import { getServices, useLibrary, useSync } from '@/app/services.ts';
import type { EditorContext, NoteEditor } from '@/editor/editor.ts';
import { cleanTitle, displayTitle, UNTITLED } from '@/library/names.ts';
import { isNoteDirty, type Note } from '@/library/types.ts';
import { textStats } from '@/markdown/meta.ts';
import { noteEntries } from './NoteList.tsx';
import { Editor, type LineScroller, Preview } from './NoteText.tsx';
import { FormatBar, ModeSwitch } from './Toolbar.tsx';
import { ActionMenu, Button, cx, IconButton } from './ui.tsx';

/** What the keyboard shortcuts of the app can do with the open note. */
export interface PaneHandle {
  /** Returns false if there is nothing to search with, so that the browser can do it. */
  find(): boolean;
  togglePreview(): void;
}

/* ----------------------------------------------------------------- title */

function TitleField({
  note,
  fieldRef,
  onEnter,
}: {
  note: Note;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  onEnter: () => void;
}) {
  const { library } = getServices();
  const { title } = note;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a longer title may need another line
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    const resize = () => {
      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight}px`;
    };
    resize();
    const observer = new ResizeObserver(resize);
    const page = field.closest('.note-page');
    if (page) observer.observe(page);
    return () => observer.disconnect();
  }, [title, fieldRef]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, value } = event.currentTarget;
    if (event.key === 'Enter' || (event.key === 'ArrowDown' && selectionStart === value.length)) {
      event.preventDefault();
      onEnter();
    }
  };

  return (
    <h1>
      <textarea
        ref={fieldRef}
        rows={1}
        aria-label="Title"
        placeholder={UNTITLED}
        value={title}
        maxLength={500}
        onChange={(event) =>
          library.setTitle(note.id, event.target.value.replace(/\s*\n\s*/g, ' '))
        }
        onBlur={() =>
          library.setTitle(note.id, cleanTitle(library.notes.get(note.id)?.title ?? ''))
        }
        onKeyDown={onKeyDown}
        className="note-title block w-full resize-none overflow-hidden bg-transparent outline-none"
      />
    </h1>
  );
}

function Details({ note }: { note: Note }) {
  const { library } = getServices();
  const path = folderPath(library.folders, note.folderId).join(' / ');
  return (
    <p className="mt-1.5 mb-6 flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-faint print:hidden">
      <button
        type="button"
        title="Move to another folder"
        onClick={() => openDialog({ type: 'move-note', id: note.id })}
        className="-mx-1 rounded px-1 hover:bg-wash hover:text-ink"
      >
        <span aria-hidden="true" className="mr-1 font-mono text-mark">
          /
        </span>
        {path || 'No folder'}
      </button>
      <span aria-hidden="true">·</span>
      <time
        dateTime={new Date(note.updatedAt).toISOString()}
        title={`Created ${formatFullDate(note.createdAt)}`}
      >
        {note.updatedAt - note.createdAt < 1000 ? 'Created' : 'Edited'}{' '}
        {formatDate(note.updatedAt).replace(/^(Just|Yesterday)/, (word) => word.toLowerCase())}
      </time>
    </p>
  );
}

/* ---------------------------------------------------------------- status */

function SaveError() {
  const { saveError } = useLibrary();
  if (!saveError) return null;
  return (
    <span role="alert" className="font-medium text-red">
      Not saved. {saveError}
    </span>
  );
}

function SaveState({ note }: { note: Note }) {
  const { saveError } = useLibrary();
  const { phase } = useSync();
  if (saveError) return <SaveError />;
  const isConnected = phase === 'idle' || phase === 'syncing';
  if (isConnected && !isNoteDirty(note)) return <span>Saved in Google Drive</span>;
  return <span>Saved on this device{isConnected && ', Drive is next'}</span>;
}

function StatusBar({ note, content }: { note: Note; content: string }) {
  const { words, characters, minutes } = useMemo(() => textStats(content), [content]);
  return (
    <footer className="flex h-7 shrink-0 items-center justify-between gap-4 border-t border-line px-4 text-xs text-faint tabular-nums print:hidden">
      <span title={`${characters.toLocaleString()} characters`}>
        {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
        {words > 0 && ` · ${minutes} min read`}
      </span>
      <SaveState note={note} />
    </footer>
  );
}

/* ---------------------------------------------------------------- scroll */

interface Side {
  scrollerRef: RefObject<HTMLElement | null>;
  linesRef: RefObject<LineScroller | null>;
}

/**
 * The editor only estimates the height of lines that it has not drawn yet. Every try gets closer,
 * because more of them are known.
 */
function settle(scroll: () => void): void {
  let tries = 6;
  const step = () => {
    scroll();
    if (--tries > 0) requestAnimationFrame(step);
  };
  step();
}

function follow(leader: Side, follower: Side): void {
  const from = leader.scrollerRef.current;
  const to = follower.scrollerRef.current;
  if (!from || !to || !leader.linesRef.current) return;
  const isAtEnd = () => from.scrollTop + from.clientHeight >= from.scrollHeight - 1;
  // Titles and margins have no line numbers, so both ends of the page are matched directly.
  if (from.scrollTop <= 0) to.scrollTop = 0;
  else if (isAtEnd()) {
    settle(() => {
      if (isAtEnd()) to.scrollTop = to.scrollHeight;
    });
  } else follower.linesRef.current?.scrollToLine(leader.linesRef.current.topLine);
}

/** Keeps both halves of the split view at the same place. The one in use leads the other. */
function useLinkedScrolling(isActive: boolean, left: Side, right: Side, content: string): void {
  const leaderRef = useRef<'left' | 'right'>('left');

  // biome-ignore lint/correctness/useExhaustiveDependencies: the refs inside never change
  useEffect(() => {
    const [a, b] = [left.scrollerRef.current, right.scrollerRef.current];
    if (!isActive || !a || !b) return;
    const controller = new AbortController();
    const { signal } = controller;
    const options = { signal, passive: true, capture: true };
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusin']) {
      a.addEventListener(type, () => (leaderRef.current = 'left'), options);
      b.addEventListener(type, () => (leaderRef.current = 'right'), options);
    }
    a.addEventListener(
      'scroll',
      () => leaderRef.current === 'left' && follow(left, right),
      options,
    );
    b.addEventListener(
      'scroll',
      () => leaderRef.current === 'right' && follow(right, left),
      options,
    );
    return () => controller.abort();
  }, [isActive]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new text moves the preview
  useEffect(() => {
    if (isActive && leaderRef.current === 'left') follow(left, right);
  }, [isActive, content]);
}

/* ------------------------------------------------------------------ pane */

const NO_CONTEXT: EditorContext = { formats: new Set(), inTable: false };

function Page({
  scrollerRef,
  isHidden,
  onPressBelow,
  children,
}: {
  scrollerRef: RefObject<HTMLDivElement | null>;
  isHidden: boolean;
  onPressBelow?: () => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a larger target for the editor inside
    <div
      ref={scrollerRef}
      hidden={isHidden}
      className="note-page min-w-0 grow basis-0 overflow-x-hidden overflow-y-auto"
      onMouseDown={(event) => {
        const isBeside =
          event.target === event.currentTarget || event.target === event.currentTarget.firstChild;
        if (
          !isBeside ||
          !onPressBelow ||
          event.clientX >
            event.currentTarget.clientWidth + event.currentTarget.getBoundingClientRect().left
        )
          return;
        event.preventDefault();
        onPressBelow();
      }}
    >
      <div className="note-column">{children}</div>
    </div>
  );
}

function OpenNote({
  note,
  isPhone,
  handleRef,
}: {
  note: Note;
  isPhone: boolean;
  handleRef: RefObject<PaneHandle | null>;
}) {
  const { library } = getServices();
  const preferences = usePreferences();
  const isTrashed = note.trashedAt !== null;
  const [isPrinting, setIsPrinting] = useState(false);
  let { mode } = preferences;
  if (isTrashed || isPrinting) mode = 'preview';
  else if (isPhone && mode === 'split') mode = 'markdown';
  const isEditing = mode !== 'preview';
  const isPreviewing = mode === 'preview' || mode === 'split';

  const [context, setContext] = useState(NO_CONTEXT);
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const editorRef = useRef<NoteEditor>(null);
  const previewRef = useRef<LineScroller>(null);
  const editorPage = useRef<HTMLDivElement>(null);
  const previewPage = useRef<HTMLDivElement>(null);
  /** Where the note was before the mode changed. */
  const lineRef = useRef<number | null>(null);
  const content = useDeferredValue(note.content);

  useLinkedScrolling(
    mode === 'split',
    { scrollerRef: editorPage, linesRef: editorRef },
    { scrollerRef: previewPage, linesRef: previewRef },
    content,
  );

  useEffect(() => {
    if (takeFresh(note.id)) titleRef.current?.focus();
    previewPage.current?.scrollTo(0, 0);
    return () => {
      // React also runs this when it only checks the effect. Then the note is still open.
      setTimeout(() => {
        if (currentRoute().noteId !== note.id) leaveNote(note.id);
      });
    };
  }, [note.id]);

  const changeMode = (next: ViewMode) => {
    const [page, lines] = isEditing ? [editorPage, editorRef] : [previewPage, previewRef];
    lineRef.current = (page.current?.scrollTop ?? 0) > 0 ? (lines.current?.topLine ?? 0) : 0;
    setPreferences({ mode: next });
  };

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once after the mode changed
  useLayoutEffect(() => {
    const line = lineRef.current;
    if (line === null) return;
    lineRef.current = null;
    if (line === 0) {
      editorPage.current?.scrollTo(0, 0);
      previewPage.current?.scrollTo(0, 0);
      return;
    }
    settle(() => {
      if (isEditing) editorRef.current?.scrollToLine(line);
      if (isPreviewing) previewRef.current?.scrollToLine(line);
    });
  }, [mode]);

  useImperativeHandle(handleRef, () => ({
    find() {
      if (!isEditing) return false;
      editorRef.current?.find();
      return true;
    },
    togglePreview() {
      if (!isTrashed) changeMode(isEditing ? 'preview' : getEditingMode());
    },
  }));

  // The finished note goes on paper, no matter how it is shown on the screen.
  useEffect(() => {
    const pages = [editorPage, previewPage];
    let tops: number[] = [];
    const prepare = () => {
      tops = pages.map((page) => page.current?.scrollTop ?? 0);
      flushSync(() => setIsPrinting(true));
    };
    const restore = () => {
      flushSync(() => setIsPrinting(false));
      pages.forEach((page, index) => {
        page.current?.scrollTo(0, tops[index] ?? 0);
      });
    };
    window.addEventListener('beforeprint', prepare);
    window.addEventListener('afterprint', restore);
    return () => {
      window.removeEventListener('beforeprint', prepare);
      window.removeEventListener('afterprint', restore);
    };
  }, []);

  const run: Parameters<typeof FormatBar>[0]['run'] = (command) => editorRef.current?.run(command);
  const formatBar = isEditing && <FormatBar context={context} run={run} />;

  return (
    <section aria-label="Note" className="@container flex h-full min-w-0 flex-col bg-paper">
      <header className="flex min-h-13 shrink-0 items-center gap-1 border-b border-line px-2 max-sm:pt-[env(safe-area-inset-top)] print:hidden">
        {isPhone ? (
          <IconButton label="Back to the list" icon={ArrowLeft} onClick={closeNote} />
        ) : (
          <IconButton
            label={preferences.showPanels ? 'Show only the note' : 'Show the lists'}
            icon={PanelLeft}
            shortcut="Mod-\\"
            onClick={() => setPreferences({ showPanels: !preferences.showPanels })}
          />
        )}
        {isTrashed ? (
          <>
            <p className="grow pl-2 text-soft">This note is in the trash.</p>
            <Button onClick={() => restoreNote(note.id)}>Restore</Button>
            <IconButton
              label="Delete forever"
              icon={Trash2}
              onClick={() => void deleteForever(note.id)}
              className="hover:bg-red-wash! hover:text-red!"
            />
          </>
        ) : (
          <>
            <div className="min-w-0 grow overflow-x-auto [scrollbar-width:none]">
              {!isPhone && formatBar}
            </div>
            <ModeSwitch mode={mode} onChange={changeMode} isPhone={isPhone} />
            <IconButton
              label={note.pinned ? 'Unpin' : 'Pin to the top'}
              icon={Pin}
              isPressed={note.pinned}
              onClick={() => library.setPinned(note.id, !note.pinned)}
            />
            <ActionMenu
              trigger={<IconButton label="More" icon={Ellipsis} />}
              entries={noteEntries(note, {
                label: 'Print or save as PDF',
                icon: Printer,
                // Not before the menu is gone.
                onSelect: () => setTimeout(() => window.print(), 200),
              })}
            />
          </>
        )}
      </header>

      <div className="flex min-h-0 grow">
        <Page
          scrollerRef={editorPage}
          isHidden={!isEditing}
          onPressBelow={() => editorRef.current?.focusAt('end')}
        >
          <TitleField
            note={note}
            fieldRef={titleRef}
            onEnter={() => editorRef.current?.focusAt('start')}
          />
          <Details note={note} />
          <Editor
            noteId={note.id}
            mode={mode === 'visual' ? 'visual' : 'markdown'}
            editorRef={editorRef}
            onContext={setContext}
            onLeaveTop={() => titleRef.current?.focus()}
          />
        </Page>
        {mode === 'split' && <div className="w-px shrink-0 bg-line" />}
        <Page scrollerRef={previewPage} isHidden={!isPreviewing}>
          <h1 className={cx('note-title', !note.title.trim() && 'text-faint')}>
            {displayTitle(note.title)}
          </h1>
          <Details note={note} />
          {isPreviewing && (
            <Preview
              note={note}
              content={content}
              scrollerRef={previewPage}
              previewRef={previewRef}
            />
          )}
        </Page>
      </div>

      {isPhone ? (
        <>
          <p className="shrink-0 bg-red-wash px-5 py-1.5 text-[0.8125rem] empty:hidden">
            <SaveError />
          </p>
          {formatBar && (
            <div className="shrink-0 overflow-x-auto border-t border-line px-1 py-0.5 pb-[env(safe-area-inset-bottom)] [scrollbar-width:none]">
              {formatBar}
            </div>
          )}
        </>
      ) : (
        <StatusBar note={note} content={content} />
      )}
    </section>
  );
}

function NothingOpen({ isMissing, isPhone }: { isMissing: boolean; isPhone: boolean }) {
  const keys = [
    ['New note', 'Alt-n'],
    ['Search all notes', 'Mod-Shift-f'],
    ['All shortcuts', 'Mod-/'],
  ] as const;
  return (
    <section
      aria-label="Note"
      className="flex h-full flex-col items-center justify-center gap-5 bg-paper p-6 text-soft"
    >
      <p>{isMissing ? 'This note no longer exists.' : 'No note is open.'}</p>
      <div className="flex gap-2">
        {isPhone && <Button onClick={closeNote}>Back to the list</Button>}
        <Button look="primary" onClick={() => createNote()}>
          New note
        </Button>
      </div>
      <dl className="grid grid-cols-[auto_auto] gap-x-5 gap-y-1.5 text-[0.8125rem] text-faint pointer-coarse:hidden">
        {keys.map(([label, shortcut]) => (
          <div key={label} className="contents">
            <dt>{label}</dt>
            <dd className="text-right">{keyLabel(shortcut)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function NotePane({
  noteId,
  isPhone,
  handleRef,
}: {
  noteId: string | null;
  isPhone: boolean;
  handleRef: RefObject<PaneHandle | null>;
}) {
  useLibrary();
  const note = noteId ? getServices().library.notes.get(noteId) : undefined;
  if (!note || note.purged) return <NothingOpen isMissing={noteId !== null} isPhone={isPhone} />;
  return <OpenNote note={note} isPhone={isPhone} handleRef={handleRef} />;
}
