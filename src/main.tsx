import './styles/app.css';
import { registerSW } from 'virtual:pwa-register';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from 'sonner';
import { App } from './App.tsx';
import { createNote, purgeOldTrash } from './app/actions.ts';
import { watchInstallPrompt } from './app/install.ts';
import { pickFiles, receivePicked, showOpened } from './app/outside.ts';
import { followKeyboard, loadFonts } from './app/platform.ts';
import { applyTheme } from './app/preferences.ts';
import { provideServices } from './app/services.ts';
import { addWelcomeNote } from './app/welcome.ts';
import { CrashGuard, StartError } from './components/Trouble.tsx';
import { Library } from './library/library.ts';
import { SyncController } from './sync/controller.ts';
import { placeBeforeSignIn } from './sync/session.ts';

/** What can go wrong while someone is at Google. The server says so when they come back. */
const DRIVE_ERRORS = new Map([
  ['denied', 'Google Drive was not connected, because it was not allowed.'],
  [
    'no-access',
    'Google left out the access to Drive. Try again, and tick the box for Google Drive on the last page.',
  ],
  ['expired', 'That sign-in is no longer valid. Please try again.'],
  ['failed', 'The sign-in with Google failed. The log of the server says why.'],
]);

function reportResult(result: string): void {
  const error = DRIVE_ERRORS.get(result);
  if (error) toast.error(error);
  if (result === 'unpicked') toast('No files were chosen.');
  if (result === 'no-files') {
    toast('No files were chosen.', {
      description:
        'Did Google show no list of files? Then the Google Picker API has to be enabled for this copy of NoteSync. Its README says how.',
      duration: 20_000,
    });
  }
  if (result === 'connected') {
    toast.success('Google Drive is connected.', {
      description: 'Markdown files that are in it already can be opened where they are.',
      action: { label: 'Choose files', onClick: () => void pickFiles() },
      duration: 12_000,
    });
  }
}

interface StartRequest {
  /** Someone wants to write a new note. */
  isNew: boolean;
  /** What has happened at Google, if someone comes from there. */
  result: string;
  /** The files they have picked in their Drive. */
  fileIds: string[];
}

/** Reads "/?new" and "/?drive=picked#files=<id>,<id>", and takes them out of the address. */
function readRequest(): StartRequest {
  const { pathname, search, hash } = window.location;
  const request = new URLSearchParams(search);
  const result = request.get('drive') ?? '';
  const files = result === 'picked' && new URLSearchParams(hash.slice(1)).get('files');
  const place = result ? placeBeforeSignIn() : hash;
  if (search) window.history.replaceState(null, '', pathname + place);
  return { isNew: request.has('new'), result, fileIds: files ? files.split(',') : [] };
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

  const sync = new SyncController({ library, onConflicts: reportConflicts, onOpened: showOpened });
  provideServices({ library, sync });
  purgeOldTrash();
  const welcome = await addWelcomeNote(library);
  keepStorage(library);

  const save = () => library.flushBeforeClosing();
  window.addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => document.hidden && save());

  const { isNew, result, fileIds } = readRequest();
  if (isNew) createNote({ type: 'all' });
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
  void sync.start(fileIds.length > 0 ? receivePicked(fileIds) : null);
  offerUpdates();
  loadFonts();
  // The toaster has to be on the page first.
  setTimeout(() => reportResult(result));
}

void start();
