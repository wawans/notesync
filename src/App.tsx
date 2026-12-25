import { Dialog } from '@base-ui/react/dialog';
import { Tooltip } from '@base-ui/react/tooltip';
import { type DragEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Toaster } from 'sonner';
import { createNote, importFiles, saveNow } from './app/actions.ts';
import { openDialog } from './app/dialogs.ts';
import { PHONE, useMedia, WIDE } from './app/platform.ts';
import { getPreferences, setPreferences, usePreferences } from './app/preferences.ts';
import { currentRoute, navigate, useRoute } from './app/route.ts';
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
    case '/':
      openDialog({ type: 'shortcuts' });
      return true;
    case '\\':
      setPreferences({ showPanels: !getPreferences().showPanels });
      return true;
  }
  return false;
}

/** Files dropped anywhere become notes. */
function useFileDrop() {
  const [isDropping, setIsDropping] = useState(false);
  const isFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  return {
    isDropping,
    dropProps: {
      onDragEnterCapture: (event: DragEvent) => {
        if (isFiles(event)) setIsDropping(true);
      },
    },
    overlayProps: {
      onDragOver: (event: DragEvent) => event.preventDefault(),
      onDragLeave: () => setIsDropping(false),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setIsDropping(false);
        void importFiles([...event.dataTransfer.files]);
      },
    },
  };
}

export function App() {
  const route = useRoute();
  const isPhone = useMedia(PHONE);
  const isWide = useMedia(WIDE);
  const { showPanels, theme } = usePreferences();
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const paneRef = useRef<PaneHandle>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const { isDropping, dropProps, overlayProps } = useFileDrop();

  useEffect(() => {
    const search = () => {
      const noteId = window.matchMedia(PHONE).matches ? null : currentRoute().noteId;
      // The list may have been hidden. It has to be there at once, or else the first letters of
      // someone who types on would end up in the note.
      flushSync(() => {
        navigate({ view: { type: 'all' }, noteId });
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

  const { noteId } = route;
  // Without a note there would be nothing left to look at.
  const hasPanels = !noteId || (showPanels && !isPhone);
  const hasNote = !isPhone || noteId !== null;
  const ListFrame = hasNote ? 'div' : 'main';

  return (
    <Tooltip.Provider delay={500}>
      <div className="app-frame flex h-full" {...dropProps}>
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
          <main className="min-w-0 grow">
            <NotePane noteId={noteId} isPhone={isPhone} handleRef={paneRef} />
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

      {isDropping && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-paper/85 p-4"
          {...overlayProps}
        >
          <p className="pointer-events-none rounded-xl border-2 border-dashed border-pencil px-10 py-8 text-base font-medium">
            Drop to import as notes
          </p>
        </div>
      )}

      <Dialogs />
      <Toaster
        theme={theme}
        position="bottom-center"
        offset={{ bottom: 44 }}
        mobileOffset={{ bottom: 64 }}
        className="print:hidden"
      />
    </Tooltip.Provider>
  );
}
