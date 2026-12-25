import { type RefObject, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { openLink } from '@/app/actions.ts';
import { countTags } from '@/app/notes.ts';
import { copyText } from '@/app/platform.ts';
import { decodePart, navigate } from '@/app/route.ts';
import { getServices } from '@/app/services.ts';
import { type EditorContext, type EditorMode, NoteEditor } from '@/editor/editor.ts';
import type { Id, Note } from '@/library/types.ts';
import { toggleTask } from '@/markdown/meta.ts';
import { PreviewDom } from '@/markdown/preview-dom.ts';

/** Editor and preview both know which line of the note is at their upper edge. */
export interface LineScroller {
  readonly topLine: number;
  scrollToLine(line: number): void;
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
        const note = library.notes.get(noteIdRef.current);
        if ('tag' in target) navigate({ view: { type: 'tag', tag: target.tag }, noteId: null });
        else if (note) openLink(target.href, note);
      },
      tags: () => countTags(library.getSnapshot().notes).map(({ tag }) => tag),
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

  return <div ref={hostRef} className="note-editor" data-mode={mode} />;
}

/* --------------------------------------------------------------- preview */

export function Preview({
  note,
  content,
  scrollerRef,
  previewRef,
}: {
  note: Note;
  content: string;
  scrollerRef: RefObject<HTMLElement | null>;
  previewRef: RefObject<LineScroller | null>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const domRef = useRef<PreviewDom | null>(null);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    domRef.current ??= new PreviewDom(root);
    domRef.current.update(content);
  }, [content]);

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
    };
  }, [scrollerRef]);

  const onClick = (event: React.MouseEvent) => {
    const target = event.target as HTMLElement;
    const preview = domRef.current;
    const { library } = getServices();
    const task = target.closest<HTMLInputElement>('input.task-box');
    if (task && preview) {
      // The new state comes back through the note.
      event.preventDefault();
      const line = preview.lineOf(task);
      const current = library.notes.get(note.id);
      if (line === null || !current || current.trashedAt !== null) return;
      const next = toggleTask(current.content, line);
      if (next !== null) library.setContent(note.id, next);
      return;
    }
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
    const href = link?.getAttribute('href');
    if (!link || !href || link.target === '_blank' || href.startsWith('#/')) return;
    event.preventDefault();
    if (href.startsWith('#')) {
      preview?.findAnchor(decodePart(href.slice(1)))?.scrollIntoView({ block: 'start' });
    } else {
      openLink(href, note);
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: handles clicks on the links inside
    // biome-ignore lint/a11y/useKeyWithClickEvents: links and checkboxes turn keys into clicks
    <div ref={rootRef} className="prose" onClick={onClick} />
  );
}
