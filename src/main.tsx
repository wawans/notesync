import './styles/app.css';
import { registerSW } from 'virtual:pwa-register';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { App } from './App.tsx';
import { createNote, purgeOldTrash } from './app/actions.ts';
import { watchInstallPrompt } from './app/install.ts';
import { followKeyboard, loadFonts } from './app/platform.ts';
import { applyTheme } from './app/preferences.ts';
import { provideServices } from './app/services.ts';
import { addWelcomeNote } from './app/welcome.ts';
import { CrashGuard, StartError } from './components/Trouble.tsx';
import { Library } from './library/library.ts';
import { SyncController } from './sync/controller.ts';
import { placeBeforeSignIn } from './sync/session.ts';

/** What the server says after someone comes back from Google. */
const DRIVE_RESULTS: Record<string, { text: string; isError: boolean }> = {
  connected: { text: 'Google Drive is connected.', isError: false },
  denied: { text: 'Google Drive was not connected, because it was not allowed.', isError: true },
  'no-access': {
    text: 'Google left out the access to Drive. Try again, and tick the box for Google Drive on the last page.',
    isError: true,
  },
  expired: { text: 'That sign-in is no longer valid. Please try again.', isError: true },
  failed: {
    text: 'The sign-in with Google failed. The log of the server says why.',
    isError: true,
  },
};

/** Reads "/?drive=connected" and "/?new", and takes them out of the address. */
function readRequest(): URLSearchParams {
  const { pathname, search, hash } = window.location;
  const request = new URLSearchParams(search);
  const place = request.has('drive') ? placeBeforeSignIn() : hash;
  if (search) window.history.replaceState(null, '', pathname + place);
  return request;
}

function reportConflicts(titles: string[]): void {
  toast(
    titles.length === 1
      ? `“${titles[0]}” was changed in two places at once`
      : `${titles.length} notes were changed in two places at once`,
    {
      description: 'Both versions were kept. The other one has “conflict” in its title.',
      duration: 15_000,
    },
  );
}

/** Asks the browser not to clean up the notes when space gets tight. */
function keepStorage(library: Library): void {
  const stop = library.subscribe(() => {
    stop();
    // Firefox shows a question, which makes sense only once there is something to lose.
    void navigator.storage?.persist?.().catch(() => {});
  });
}

function offerUpdates(): void {
  const update = registerSW({
    onNeedRefresh: () => {
      toast('A new version of NoteSync is ready', {
        id: 'update',
        duration: Number.POSITIVE_INFINITY,
        action: { label: 'Reload', onClick: () => void update() },
      });
    },
    onRegisteredSW: (_url, registration) => {
      // Installed apps stay open for days.
      setInterval(() => void registration?.update().catch(() => {}), 60 * 60 * 1000);
    },
  });
}

async function start(): Promise<void> {
  applyTheme();
  followKeyboard();
  watchInstallPrompt();
  const container = document.getElementById('root');
  if (!container) throw new Error('index.html has no element for the app');
  const root = createRoot(container);

  let library: Library;
  try {
    library = await Library.open('notesync', window.localStorage);
  } catch (error) {
    console.error('Could not open the database', error);
    root.render(<StartError />);
    return;
  }

  const sync = new SyncController({ library, onConflicts: reportConflicts });
  provideServices({ library, sync });
  purgeOldTrash();
  const welcome = await addWelcomeNote(library);
  keepStorage(library);

  const save = () => library.flushBeforeClosing();
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => document.hidden && save());

  const request = readRequest();
  if (request.has('new')) createNote({ type: 'all' });
  else if (welcome && !window.location.hash && window.innerWidth >= 640) {
    window.history.replaceState(null, '', `#/note/${welcome.id}`);
  }

  root.render(
    <StrictMode>
      <CrashGuard>
        <App />
      </CrashGuard>
    </StrictMode>,
  );
  void sync.start();
  offerUpdates();
  loadFonts();

  const result = DRIVE_RESULTS[request.get('drive') ?? ''];
  // The toaster has to be on the page first.
  if (result) setTimeout(() => (result.isError ? toast.error : toast.success)(result.text));
}

void start();
