import { Dialog } from '@base-ui/react/dialog';
import { Tooltip } from '@base-ui/react/tooltip';
import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Toaster } from 'sonner';
import { createNote, importDropped, saveNow } from './app/actions.ts';
import { openDialog } from './app/dialogs.ts';
import { PHONE, useMedia, WIDE } from './app/platform.ts';
import { getPreferences, setPreferences, usePreferences } from './app/preferences.ts';
import { currentRoute, navigate, useRoute } from './app/route.ts';
import { Announcement } from './components/Announcement.tsx';
import { Dialogs } from './components/Dialogs.tsx';
import { NoteList } from './components/NoteList.tsx';
import { NotePane, type PaneHandle } from './components/NotePane.tsx';
import { Sidebar } from './components/Sidebar.tsx';

/** Every shortcut that works no matter where the cursor is. Returns true if it was one. */
function runShortcut(event: KeyboardEvent, pane: PaneHandle | null, search: () => void): boolean {
  const isMod = event.ctrlKey || event.metaKey;
  if (event.altKey && !isMod && !event.shiftKey && event.code === 'KeyN') {
    createNote();
    return true;
  }
  if (!isMod || event.altKey) return false;
  const key = event.key.toLowerCase();
  if (key === 'f' && event.shiftKey) {
    search();
    return true;
  }
  if (event.shiftKey) return false;
  switch (key) {
    case 'f':
      return pane?.find() ?? false;
    case 'e':
      pane?.togglePreview();
      return true;
    case 's':
      saveNow();
      return true;
    case 'p':
      // The browser would not wait for pictures that are still missing.
      if (!pane) return false;
      pane.print();
      return true;
    case '/':
      openDialog({ type: 'shortcuts' });
      return true;
    case '\\':
      setPreferences({ showPanels: !getPreferences().showPanels });
      return true;
  }
  return false;
}

type DropZone = 'note' | 'library' | null;

/** Files can be dropped anywhere. Over a note they become a part of it, elsewhere they are imported. */
function useFileDrop(): DropZone {
  const [zone, setZone] = useState<DropZone>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = () => {
      clearTimeout(timer);
      setZone(null);
    };
    const onDragOver = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      // Otherwise the browser would open the file and leave the app.
      event.preventDefault();
      const isDialogOpen = document.querySelector('[role="dialog"], [role="alertdialog"]') !== null;
      event.dataTransfer.dropEffect = isDialogOpen ? 'none' : 'copy';
      if (isDialogOpen) return end();
      const isNote = event.target instanceof Element && event.target.closest('[data-drop="note"]');
      setZone(isNote ? 'note' : 'library');
      // Browsers repeat this event all the time, but some don't say when it is over.
      clearTimeout(timer);
      timer = setTimeout(end, 1000);
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) end();
    };
    const onDrop = (event: DragEvent) => {
      end();
      if (event.defaultPrevented || !event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      void importDropped(event.dataTransfer);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      end();
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);
  return zone;
}

/** Lets the pointer through, or else nothing below it could be the target. */
function DropHint({ text }: { text: string }) {
  return (
    <div className="pointer-events-none absolute inset-1.5 z-10 flex items-end justify-center rounded-xl border-2 border-dashed border-pencil bg-wash pb-10">
      <p className="rounded-full bg-pencil px-4 py-1.5 font-medium text-paper">{text}</p>
    </div>
  );
}

export function App() {
  const route = useRoute();
  const isPhone = useMedia(PHONE);
  const isWide = useMedia(WIDE);
  const { showPanels, theme } = usePreferences();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const paneRef = useRef<PaneHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const dropZone = useFileDrop();

  useEffect(() => {
    const search = () => {
      const itemId = window.matchMedia(PHONE).matches ? null : currentRoute().itemId;
      // The list may have been hidden. It has to be there at once, or else the first letters of
      // someone who types on would end up in the note.
      flushSync(() => {
        navigate({ view: { type: 'all' }, itemId });
        setPreferences({ showPanels: true });
      });
      searchRef.current?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || document.querySelector('[role="dialog"], [role="alertdialog"]'))
        return;
      if (runShortcut(event, paneRef.current, search)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  // Choosing something in the drawer is the reason it was opened.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closes on every navigation
  useEffect(() => setIsDrawerOpen(false), [route]);

  const { itemId } = route;
  // Without a note there would be nothing left to look at.
  const hasPanels = !itemId || (showPanels && !isPhone);
  const hasNote = !isPhone || itemId !== null;
  const ListFrame = hasNote ? 'div' : 'main';

  return (
    <Tooltip.Provider delay={500}>
      <div className="app-frame relative flex h-full">
        {dropZone === 'library' && <DropHint text="Drop to import" />}
        {isWide && hasPanels && (
          <div className="w-60 shrink-0 border-r border-line print:hidden">
            <Sidebar />
          </div>
        )}
        {hasPanels && (
          <ListFrame className="w-full shrink-0 border-line sm:w-72 sm:border-r lg:w-80 print:hidden">
            <NoteList
              route={route}
              searchRef={searchRef}
              onOpenSidebar={isWide ? undefined : () => setIsDrawerOpen(true)}
            />
          </ListFrame>
        )}
        {hasNote && (
          <main className="relative min-w-0 grow">
            {dropZone === 'note' && <DropHint text="Drop to add to this note" />}
            <NotePane itemId={itemId} isPhone={isPhone} handleRef={paneRef} />
          </main>
        )}
      </div>

      <Dialog.Root open={isDrawerOpen && !isWide} onOpenChange={setIsDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-20 bg-(--veil) transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
          <Dialog.Popup
            aria-label="Library"
            className="fixed inset-y-0 left-0 z-20 w-72 max-w-[85vw] shadow-popup outline-none transition-[translate] duration-200 data-ending-style:-translate-x-full data-starting-style:-translate-x-full"
          >
            <Sidebar />
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      <Dialogs />
      <Toaster
        theme={theme}
        position="bottom-center"
        offset={{ bottom: 44 }}
        mobileOffset={{ bottom: 64 }}
        className="print:hidden"
      />
      <Announcement />
    </Tooltip.Provider>
  );
}
