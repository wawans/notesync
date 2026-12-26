import {
  Check,
  Copy,
  ExternalLink,
  FileDown,
  FileSearch,
  FileUp,
  FolderUp,
  RefreshCw,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { disconnectDrive, exportAll, importFiles } from '@/app/actions.ts';
import { closeDialog, openDialog } from '@/app/dialogs.ts';
import { installApp, isInstalled, useCanInstall } from '@/app/install.ts';
import { formatDate } from '@/app/notes.ts';
import { connectDrive, pickFiles } from '@/app/outside.ts';
import { copyText } from '@/app/platform.ts';
import { setPreferences, type Theme, usePreferences } from '@/app/preferences.ts';
import { navigate } from '@/app/route.ts';
import { getServices, useSync } from '@/app/services.ts';
import { displayTitle } from '@/library/names.ts';
import { AccountQuestion, MissingFolderQuestion } from './DriveQuestions.tsx';
import { Button, buttonClass, cx, Modal } from './ui.tsx';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line px-5 py-4">
      <h3 className="mb-2.5 font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function CopyField({ value }: { value: string }) {
  const [isCopied, setIsCopied] = useState(false);
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setIsCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [isCopied]);
  return (
    <span className="mt-1 flex items-center gap-1 rounded-md bg-code pl-2.5">
      <code className="min-w-0 grow py-1.5 font-mono text-xs break-all text-ink select-all">
        {value}
      </code>
      <button
        type="button"
        aria-label={isCopied ? 'Copied' : 'Copy the address'}
        className="flex size-8 shrink-0 items-center justify-center text-soft hover:text-ink"
        onClick={() => void copyText(value).then(setIsCopied)}
      >
        {isCopied ? <Check size={15} /> : <Copy size={15} />}
      </button>
    </span>
  );
}

/** What Google says about a problem often contains the address of the page that solves it. */
function Explained({ text }: { text: string }) {
  return text.split(/(https:\/\/\S*[^\s.,])/).map((part) =>
    part.startsWith('https://') ? (
      <a
        key={part}
        href={part}
        target="_blank"
        rel="noreferrer"
        className="break-all underline underline-offset-2"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

/** For whoever runs the server. Everyone else never gets to see this. */
function SetupHelp({ redirectUri }: { redirectUri: string }) {
  if (!redirectUri) {
    return (
      <p className="text-soft">
        This copy of NoteSync runs without its server, so it can’t connect to Google Drive. Your
        notes are stored in this browser.
      </p>
    );
  }
  return (
    <div className="space-y-2.5 text-soft">
      <p>
        Your notes are stored in this browser. To keep them in Google Drive, this server needs its
        own access to Google once:
      </p>
      <ol className="list-decimal space-y-2 pl-5 marker:text-faint">
        <li>
          In the{' '}
          <a
            href="https://console.cloud.google.com/auth/clients"
            target="_blank"
            rel="noreferrer"
            className="text-pencil underline underline-offset-2"
          >
            Google Cloud console
          </a>
          , enable the Google Drive API and the Google Picker API, and create an OAuth client of the
          type “Web application”.
        </li>
        <li>
          Add this authorized redirect URI:
          <CopyField value={redirectUri} />
        </li>
        <li>
          Set <code className="font-mono text-xs text-ink">GOOGLE_CLIENT_ID</code> and{' '}
          <code className="font-mono text-xs text-ink">GOOGLE_CLIENT_SECRET</code> on the server and
          restart it.
        </li>
      </ol>
      <p>The README explains every step.</p>
    </div>
  );
}

function DriveSection() {
  const status = useSync();
  const { sync } = getServices();
  const { phase, email, rootId, lastSyncedAt, message, issues, redirectUri } = status;

  if (phase === 'unavailable') return <SetupHelp redirectUri={redirectUri} />;
  if (phase === 'starting') return <p className="text-soft">Checking…</p>;
  if (phase === 'disconnected') {
    return (
      <div className="space-y-3">
        <p className="text-soft">
          Your notes are only in this browser. Connect Google Drive to keep them safe and to use
          them on all your devices. They are saved as Markdown files in a folder called NoteSync. Of
          your other files, NoteSync only sees what you open with it.
        </p>
        <Button look="primary" onClick={() => void connectDrive()}>
          Connect Google Drive
        </Button>
      </div>
    );
  }
  if (phase === 'other-account') return <AccountQuestion />;
  if (phase === 'root-missing') return <MissingFolderQuestion />;

  const isSignedOut = phase === 'signed-out';
  return (
    <div className="space-y-3">
      <div>
        <p className="font-medium">{email ?? 'Connected'}</p>
        <p
          className={cx(
            'text-[0.8125rem]',
            phase === 'error' || isSignedOut ? 'text-red' : 'text-soft',
          )}
        >
          {isSignedOut
            ? 'Google ended the session. Changes are kept on this device until you sign in again.'
            : phase === 'syncing'
              ? 'Syncing…'
              : phase === 'offline'
                ? 'Offline. Changes are kept on this device and synced later.'
                : phase === 'error'
                  ? message && <Explained text={message} />
                  : lastSyncedAt
                    ? `Last synced: ${formatDate(lastSyncedAt).toLowerCase()}`
                    : 'Not synced yet'}
        </p>
      </div>

      {issues.length > 0 && (
        <div className="rounded-md bg-red-wash px-3 py-2">
          <p className="font-medium">Google Drive did not accept:</p>
          <ul className="mt-1 space-y-1 text-[0.8125rem]">
            {issues.map((issue) => (
              <li key={issue.itemId}>
                <button
                  type="button"
                  className="text-pencil underline underline-offset-2"
                  onClick={() => {
                    closeDialog();
                    navigate({ view: { type: 'all' }, itemId: issue.itemId });
                  }}
                >
                  {displayTitle(issue.title)}
                </button>{' '}
                <span className="text-soft">
                  <Explained text={issue.message} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {isSignedOut ? (
          <Button look="primary" onClick={() => void connectDrive()}>
            Sign in again
          </Button>
        ) : (
          <Button disabled={phase === 'syncing'} onClick={() => void sync.syncNow()}>
            <RefreshCw size={14} aria-hidden="true" />
            Sync now
          </Button>
        )}
        {rootId && (
          <a
            href={`https://drive.google.com/drive/folders/${encodeURIComponent(rootId)}`}
            target="_blank"
            rel="noreferrer"
            className={buttonClass()}
          >
            <ExternalLink size={14} aria-hidden="true" />
            Open the folder
          </a>
        )}
        <Button onClick={() => void disconnectDrive()}>Disconnect…</Button>
      </div>

      {!isSignedOut && (
        <div className="space-y-2.5 pt-1.5">
          <p className="text-soft">
            Is there Markdown in other folders of your Drive? NoteSync can open the files you
            choose. They stay where they are, and your changes are saved there. If you choose a
            Google document, you get a Markdown copy of it.
          </p>
          <Button onClick={() => void pickFiles()}>
            <FileSearch size={14} aria-hidden="true" />
            Open files from Drive…
          </Button>
        </div>
      )}
    </div>
  );
}

const THEMES: { value: Theme; label: string }[] = [
  { value: 'system', label: 'Like the system' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

function AppearanceSection() {
  const { theme } = usePreferences();
  return (
    <fieldset className="flex flex-wrap gap-x-5 gap-y-2">
      <legend className="sr-only">Theme</legend>
      {THEMES.map(({ value, label }) => (
        <label key={value} className="flex items-center gap-2 pointer-coarse:py-1.5">
          <input
            type="radio"
            name="theme"
            value={value}
            checked={theme === value}
            onChange={() => setPreferences({ theme: value })}
            className="size-4 accent-pencil"
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

function FilesSection() {
  const filesRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const take = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])];
    input.value = '';
    if (!files.length) return;
    closeDialog();
    void importFiles(files);
  };
  return (
    <div className="space-y-3">
      <p className="text-soft">
        Bring in Markdown files, or a whole folder with everything in it, such as an Obsidian vault.
        A zip archive of the folder works as well. Exporting saves all notes and files the same way,
        for any other app.
      </p>
      <div className="flex flex-wrap gap-2">
        <input
          ref={filesRef}
          type="file"
          multiple
          hidden
          onChange={(event) => take(event.target)}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          hidden
          // React knows this attribute only under its lowercase name.
          {...{ webkitdirectory: '' }}
          onChange={(event) => take(event.target)}
        />
        <Button onClick={() => filesRef.current?.click()}>
          <FileUp size={14} aria-hidden="true" />
          Import files…
        </Button>
        <Button className="pointer-coarse:hidden" onClick={() => folderRef.current?.click()}>
          <FolderUp size={14} aria-hidden="true" />
          Import a folder…
        </Button>
        <Button onClick={() => void exportAll()}>
          <FileDown size={14} aria-hidden="true" />
          Export everything
        </Button>
      </div>
    </div>
  );
}

function AppSection() {
  const canInstall = useCanInstall();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {canInstall && <Button onClick={() => void installApp()}>Install the app</Button>}
      <Button onClick={() => openDialog({ type: 'shortcuts' })}>Keyboard shortcuts</Button>
      {!canInstall && !isInstalled() && window.isSecureContext && (
        <p className="basis-full pt-1 text-[0.8125rem] text-faint">
          You can install NoteSync from the menu of your browser (“Install app” or “Add to Home
          Screen”). It also works without a connection.
        </p>
      )}
      {!window.isSecureContext && (
        <p className="basis-full pt-1 text-[0.8125rem] text-faint">
          Installing and working offline need an address that starts with https://.
        </p>
      )}
    </div>
  );
}

export function SettingsDialog({ isOpen }: { isOpen: boolean }) {
  return (
    <Modal isOpen={isOpen} onClose={closeDialog} title="Settings" className="max-w-xl">
      <div className="min-h-0 overflow-y-auto pb-2">
        <Section title="Google Drive">
          <DriveSection />
        </Section>
        <Section title="Appearance">
          <AppearanceSection />
        </Section>
        <Section title="Import and export">
          <FilesSection />
        </Section>
        <Section title="App">
          <AppSection />
        </Section>
      </div>
    </Modal>
  );
}
