import { ArrowLeft, Ellipsis, PanelLeft, Pin, Printer, Trash2 } from 'lucide-react';
import {
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { toast } from 'sonner';
import {
  closeNote,
  createNote,
  deleteForever,
  leaveNote,
  restoreItem,
  takeFresh,
} from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { canReceive, insertFiles, receive } from '@/app/incoming.ts';
import { correctLinks, onGoal, takeGoal } from '@/app/links.ts';
import { formatDate, formatFullDate } from '@/app/notes.ts';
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
import { settle } from '@/editor/settle.ts';
import { cleanTitle, displayTitle, UNTITLED } from '@/library/names.ts';
import { folderPath, type Places } from '@/library/places.ts';
import { type Id, isAttachment, isItemDirty, type Note } from '@/library/types.ts';
import { textStats } from '@/markdown/meta.ts';
import { findSection } from '@/markdown/render.ts';
import { DrivePlace } from './DrivePlace.tsx';
import { deleteLabel, itemEntries } from './entries.ts';
import { FileInput } from './FileInput.tsx';
import { FilePane } from './FilePane.tsx';
import { LinkedFrom, useLinksTo } from './LinkedFrom.tsx';
import { Editor, type LineScroller, Preview, type PreviewHandle } from './NoteText.tsx';
import { FormatBar, ModeSwitch } from './Toolbar.tsx';
import { ActionMenu, Button, cx, IconButton } from './ui.tsx';

/** What the keyboard shortcuts of the app can do with the open note. */
export interface PaneHandle {
  /** Returns false if there is nothing to search with, so that the browser can do it. */
  find(): boolean;
  togglePreview(): void;
  print(): void;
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
  const { id, title } = note;
  const placesRef = useRef<Places | null>(null);

  // Links follow the new title once it is complete, and not after every letter.
  useEffect(() => {
    const finish = () => {
      const before = placesRef.current;
      placesRef.current = null;
      if (!before) return;
      library.setTitle(id, cleanTitle(library.notes.get(id)?.title ?? ''));
      const count = correctLinks(library, before);
      if (count === 0) return;
      const notes = count === 1 ? 'one note' : `${count} notes`;
      toast(`Links to this note were updated in ${notes}.`);
    };
    const field = fieldRef.current;
    const onHide = () => {
      if (!document.hidden || !placesRef.current) return;
      finish();
      library.flushBeforeClosing();
    };
    field?.addEventListener('blur', finish);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      field?.removeEventListener('blur', finish);
      document.removeEventListener('visibilitychange', onHide);
      finish();
    };
  }, [id, library, fieldRef]);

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
        onChange={(event) => {
          placesRef.current ??= library.places;
          library.setTitle(id, event.target.value.replace(/\s*\n\s*/g, ' '));
        }}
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
        onClick={() => openDialog({ type: 'move-item', id: note.id })}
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
      <DrivePlace item={note} />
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
  if (phase === 'demo') return <span>Nothing is kept in the demo</span>;
  if (isConnected && !isItemDirty(note)) return <span>Saved in Google Drive</span>;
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

/** How far down each note was read, for coming back to it. The editor remembers that by itself. */
const readUntil = new Map<Id, number>();

interface Side {
  scrollerRef: RefObject<HTMLElement | null>;
  linesRef: RefObject<LineScroller | null>;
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

/** For pictures that are still missing when someone wants to print. */
const LONGEST_WAIT = 8_000;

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
  const previewRef = useRef<PreviewHandle>(null);
  const editorPage = useRef<HTMLDivElement>(null);
  const previewPage = useRef<HTMLDivElement>(null);
  const filesRef = useRef<HTMLInputElement>(null);
  /** Where the note was before the mode changed. */
  const lineRef = useRef<number | null>(null);
  const links = useLinksTo(note.id);
  const deferred = useDeferredValue(note);
  const { content } = deferred.id === note.id ? deferred : note;

  useLinkedScrolling(
    mode === 'split',
    { scrollerRef: editorPage, linesRef: editorRef },
    { scrollerRef: previewPage, linesRef: previewRef },
    content,
  );

  useEffect(() => {
    if (takeFresh(note.id)) titleRef.current?.focus();
    return () => {
      // React also runs this when it only checks the effect. Then the note is still open.
      setTimeout(() => {
        if (currentRoute().itemId !== note.id) leaveNote(note.id);
      });
    };
  }, [note.id]);

  /** Goes to the heading that a link has named. Returns false if there is none. */
  const goToAnchor = useEffectEvent((): boolean => {
    const anchor = takeGoal(note.id);
    const section = anchor === null ? null : findSection(note.content, anchor);
    if (!section) return false;
    settle(() => {
      if (isEditing) editorRef.current?.scrollToLine(section.line);
      if (isPreviewing) previewRef.current?.scrollToLine(section.line);
    });
    return true;
  });

  useEffect(() => {
    const page = previewPage.current;
    if (!page) return;
    const top = readUntil.get(note.id) ?? 0;
    if (!goToAnchor()) {
      settle(() => {
        page.scrollTop = top;
      });
    }
    const remember = () => {
      if (page.clientHeight > 0) readUntil.set(note.id, page.scrollTop);
    };
    page.addEventListener('scroll', remember, { passive: true });
    const stop = onGoal(() => goToAnchor());
    return () => {
      page.removeEventListener('scroll', remember);
      stop();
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

  // The finished note goes on paper, no matter how it is shown on the screen.
  const printing = useRef<{ tops: number[]; hasStarted: boolean } | null>(null);
  const beginPrint = () => {
    if (printing.current) return;
    const tops = [editorPage, previewPage].map((page) => page.current?.scrollTop ?? 0);
    printing.current = { tops, hasStarted: false };
    flushSync(() => setIsPrinting(true));
  };
  const endPrint = () => {
    const tops = printing.current?.tops;
    printing.current = null;
    if (!tops) return;
    flushSync(() => setIsPrinting(false));
    [editorPage, previewPage].forEach((page, i) => {
      page.current?.scrollTo(0, tops[i] ?? 0);
    });
  };
  const onBeforePrint = useEffectEvent(() => {
    beginPrint();
    if (printing.current) printing.current.hasStarted = true;
  });
  const onAfterPrint = useEffectEvent(endPrint);
  useEffect(() => {
    const before = () => onBeforePrint();
    const after = () => onAfterPrint();
    window.addEventListener('beforeprint', before);
    window.addEventListener('afterprint', after);
    return () => {
      window.removeEventListener('beforeprint', before);
      window.removeEventListener('afterprint', after);
    };
  }, []);

  const print = async () => {
    beginPrint();
    const tooLong = new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT));
    await Promise.race([previewRef.current?.loadAll(), tooLong]);
    window.print();
    // Not every browser can print.
    if (!printing.current?.hasStarted) endPrint();
  };

  useImperativeHandle(handleRef, () => ({
    find() {
      if (!isEditing) return false;
      editorRef.current?.find();
      return true;
    },
    togglePreview() {
      if (!isTrashed) changeMode(isEditing ? 'preview' : getEditingMode());
    },
    print: () => void print(),
  }));

  /** Files that were dropped beside the text go to the end of it. */
  const onDrop = (event: DragEvent) => {
    if (isTrashed || event.defaultPrevented) return;
    const ready = receive(event.dataTransfer, note.id);
    if (!ready) return;
    event.preventDefault();
    void editorRef.current?.insert(ready, true);
  };

  const run: Parameters<typeof FormatBar>[0]['run'] = (command) => editorRef.current?.run(command);
  const chooseFile = () => {
    // That is where the focus returns to when the window for choosing a file is closed.
    editorRef.current?.focus();
    filesRef.current?.click();
  };
  const formatBar = isEditing && <FormatBar context={context} run={run} onAddFile={chooseFile} />;
  const linkedFrom = links && !isTrashed && <LinkedFrom title="Linked from" notes={links} />;

  return (
    <section
      aria-label="Note"
      data-drop={isTrashed ? undefined : 'note'}
      onDragOver={(event) => !isTrashed && canReceive(event.dataTransfer) && event.preventDefault()}
      onDrop={onDrop}
      className="@container flex h-full min-w-0 flex-col bg-paper"
    >
      <FileInput
        inputRef={filesRef}
        onPick={(files) => void editorRef.current?.insert(insertFiles(files, note.id))}
      />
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
            <Button onClick={() => restoreItem(note.id)}>Restore</Button>
            <IconButton
              label={deleteLabel(note)}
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
              entries={itemEntries(note, {
                label: 'Print or save as PDF',
                icon: Printer,
                // Not before the menu is gone.
                onSelect: () => setTimeout(() => void print(), 200),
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
          {mode !== 'split' && linkedFrom}
        </Page>
        {mode === 'split' && <div className="w-px shrink-0 bg-line" />}
        <Page scrollerRef={previewPage} isHidden={!isPreviewing}>
          <h1 className={cx('note-title', !note.title.trim() && 'text-faint')}>
            {displayTitle(note.title)}
          </h1>
          <Details note={note} />
          {isPreviewing && (
            <Preview
              key={note.id}
              note={note}
              content={content}
              scrollerRef={previewPage}
              previewRef={previewRef}
            />
          )}
          {linkedFrom}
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
      <p>{isMissing ? 'This no longer exists.' : 'No note is open.'}</p>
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
  itemId,
  isPhone,
  handleRef,
}: {
  itemId: string | null;
  isPhone: boolean;
  handleRef: RefObject<PaneHandle | null>;
}) {
  useLibrary();
  const item = itemId ? getServices().library.item(itemId) : undefined;
  if (!item || item.purged) return <NothingOpen isMissing={itemId !== null} isPhone={isPhone} />;
  if (isAttachment(item)) return <FilePane key={item.id} file={item} isPhone={isPhone} />;
  return <OpenNote note={item} isPhone={isPhone} handleRef={handleRef} />;
}
