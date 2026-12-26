import {
  type MouseEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
} from 'react';
import { canReceive, insertLate, receive } from '@/app/incoming.ts';
import { headingOptions, linkOptions, openLink } from '@/app/links.ts';
import { surroundingsOf } from '@/app/media.ts';
import { countTags } from '@/app/notes.ts';
import { copyText } from '@/app/platform.ts';
import { navigate } from '@/app/route.ts';
import { getServices } from '@/app/services.ts';
import { type EditorContext, type EditorMode, NoteEditor } from '@/editor/editor.ts';
import type { Id, Note } from '@/library/types.ts';
import { loadAll, loadOnClick, surroundingsAt } from '@/markdown/embeds.ts';
import { decodeAddress } from '@/markdown/links.ts';
import { toggleTask } from '@/markdown/meta.ts';
import { PreviewDom } from '@/markdown/preview-dom.ts';

/** Editor and preview both know which line of the note is at their upper edge. */
export interface LineScroller {
  readonly topLine: number;
  scrollToLine(line: number): void;
}

const isSame = <T,>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, i) => value === b[i]);

/** Calls `refresh` whenever something that a note refers to may have changed. */
function useNews(refresh: () => void): void {
  const onNews = useEffectEvent(refresh);
  useEffect(() => {
    const { library, sync } = getServices();
    let { places } = library;
    let { files } = library.getSnapshot();
    let { phase } = sync.getSnapshot();
    const stops = [
      library.subscribe(() => {
        const before = { places, files };
        ({ places } = library);
        ({ files } = library.getSnapshot());
        // Other notes can be shown in this one, so their text counts as well.
        const hasNotes = document.querySelector('.embed-note') !== null;
        if (places !== before.places || !isSame(files, before.files) || hasNotes) onNews();
      }),
      sync.subscribe(() => {
        const before = phase;
        ({ phase } = sync.getSnapshot());
        // Drive is within reach, so what could not be loaded gets another try.
        if (phase === 'idle' && before !== phase) onNews();
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
}

/** Follows a click on a picture or a button that stands for a file. Returns false if it was none. */
function openEmbed(event: MouseEvent, noteId: Id): boolean {
  const target = event.target as HTMLElement;
  if (loadOnClick(target)) return true;
  const embed = target.closest<HTMLElement>('[data-open]');
  if (!embed) return false;
  openLink(embed.dataset.open ?? '', surroundingsAt(embed, surroundingsOf(noteId)).noteId);
  return true;
}

/* ---------------------------------------------------------------- editor */

export function Editor({
  noteId,
  mode,
  editorRef,
  onContext,
  onLeaveTop,
}: {
  noteId: Id;
  mode: EditorMode;
  editorRef: RefObject<NoteEditor | null>;
  onContext: (context: EditorContext) => void;
  onLeaveTop: () => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const noteIdRef = useRef(noteId);
  const eventsRef = useRef({ onContext, onLeaveTop });
  noteIdRef.current = noteId;
  eventsRef.current = { onContext, onLeaveTop };

  // biome-ignore lint/correctness/useExhaustiveDependencies: later modes are set by the next effect
  useLayoutEffect(() => {
    const host = hostRef.current;
    // Not from a ref: React fills in those of parents only after this has run.
    const scroller = host?.closest<HTMLElement>('.note-page');
    if (!host || !scroller) return;
    const { library } = getServices();
    const editor = new NoteEditor(host, scroller, mode, {
      onChange: (text) => library.setContent(noteIdRef.current, text),
      onContext: (context) => eventsRef.current.onContext(context),
      onLeaveTop: () => eventsRef.current.onLeaveTop(),
      onOpen: (target) => {
        if ('tag' in target) navigate({ view: { type: 'tag', tag: target.tag }, itemId: null });
        else openLink(target.href, noteIdRef.current);
      },
      tags: () => countTags(library.getSnapshot().notes).map(({ tag }) => tag),
      targets: (isEmbed) => linkOptions(noteIdRef.current, isEmbed),
      headings: (path, isEmbed) => headingOptions(noteIdRef.current, path, isEmbed),
      surroundingsOf,
      canReceive,
      onReceive: (data) => receive(data, noteIdRef.current),
      onLate: insertLate,
    });
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
      editor.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const { library } = getServices();
    const editor = editorRef.current;
    editor?.open(noteId, library.notes.get(noteId)?.content ?? '');
    // Straight from the library, not through React: by the time a component renders again, the
    // user may have typed on, and an outdated text must never get into the editor.
    return library.subscribe(() => {
      const note = library.notes.get(noteId);
      if (note) editor?.setText(note.content);
    });
  }, [noteId, editorRef]);

  useLayoutEffect(() => editorRef.current?.setMode(mode), [mode, editorRef]);
  useNews(() => editorRef.current?.refresh());

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: handles clicks on the buttons inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: buttons turn keys into clicks
    <div
      ref={hostRef}
      className="note-editor"
      data-mode={mode}
      onClick={(event) => {
        // A click on a picture puts the cursor there.
        const isButton = (event.target as HTMLElement).closest('.cm-content button') !== null;
        if (isButton) openEmbed(event, noteId);
      }}
    />
  );
}

/* --------------------------------------------------------------- preview */

/** Follows a click on a link, a picture or a button in a rendered note. */
export function followClick(event: MouseEvent, preview: PreviewDom | null, noteId: Id): void {
  const target = event.target as HTMLElement;
  const copy = target.closest<HTMLElement>('.code-copy');
  if (copy) {
    const code = copy.parentElement?.querySelector('pre')?.textContent ?? '';
    void copyText(code).then((isCopied) => {
      copy.textContent = isCopied ? 'Copied' : 'Failed';
      setTimeout(() => {
        copy.textContent = 'Copy';
      }, 1500);
    });
    return;
  }
  const link = target.closest('a');
  if (!link) {
    openEmbed(event, noteId);
    return;
  }
  const href = link.getAttribute('href');
  if (!href || link.target === '_blank' || href.startsWith('#/')) return;
  event.preventDefault();
  const place = surroundingsAt(link, surroundingsOf(noteId));
  const isOwn = href.startsWith('#') && place.noteId === noteId;
  // Footnotes and the like, which are no headings.
  const anchor = isOwn ? preview?.findAnchor(decodeAddress(href.slice(1))) : null;
  if (anchor) anchor.scrollIntoView({ block: 'start' });
  else openLink(href, place.noteId);
}

export interface PreviewHandle extends LineScroller {
  /** Resolves when all pictures are there. */
  loadAll(): Promise<void>;
}

export function Preview({
  note,
  content,
  scrollerRef,
  previewRef,
}: {
  note: Note;
  content: string;
  scrollerRef: RefObject<HTMLElement | null>;
  previewRef: RefObject<PreviewHandle | null>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const domRef = useRef<PreviewDom | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    domRef.current ??= new PreviewDom(root, surroundingsOf(note.id));
    domRef.current.update(content);
  }, [content, note.id]);
  useNews(() => domRef.current?.refresh());

  useImperativeHandle(previewRef, () => {
    const edge = () =>
      (scrollerRef.current?.getBoundingClientRect().top ?? 0) -
      (rootRef.current?.getBoundingClientRect().top ?? 0);
    return {
      get topLine() {
        const top = edge();
        return top <= 0 ? 0 : (domRef.current?.lineAtTop(top) ?? 0);
      },
      scrollToLine(line) {
        const top = domRef.current?.topOfLine(line) ?? 0;
        if (scrollerRef.current) scrollerRef.current.scrollTop += top - edge();
      },
      loadAll: async () => {
        if (rootRef.current) await loadAll(rootRef.current);
      },
    };
  }, [scrollerRef]);

  const onClick = (event: MouseEvent) => {
    const preview = domRef.current;
    const task = (event.target as HTMLElement).closest<HTMLInputElement>('input.task-box');
    if (!task || !preview) return followClick(event, preview, note.id);
    // The new state comes back through the note.
    event.preventDefault();
    const { library } = getServices();
    const line = preview.lineOf(task);
    const current = library.notes.get(note.id);
    if (line === null || !current || current.trashedAt !== null) return;
    const next = toggleTask(current.content, line);
    if (next !== null) library.setContent(note.id, next);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: handles clicks on the links inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: links and checkboxes turn keys into clicks
    <div ref={rootRef} className="prose" onClick={onClick} />
  );
}
