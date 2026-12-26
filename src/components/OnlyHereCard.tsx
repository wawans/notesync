import { X } from 'lucide-react';
import { useMemo } from 'react';
import { exportAll } from '@/app/actions.ts';
import { openDialog } from '@/app/dialogs.ts';
import { isInstalled } from '@/app/install.ts';
import { usePreferences } from '@/app/preferences.ts';
import { forgetsAfterAWeek, notesOnlyHere, remindLater } from '@/app/reminder.ts';
import { useLibrary, useSync } from '@/app/services.ts';
import { Button, IconButton } from './ui.tsx';

/** Warns people whose notes would be gone together with this browser. */
export function OnlyHereCard() {
  const { notes } = useLibrary();
  const { phase } = useSync();
  const { remindAt } = usePreferences();
  const canConnect = phase === 'disconnected';
  const isDue = (canConnect || phase === 'unavailable') && remindAt < Date.now();
  const found = useMemo(() => (isDue ? notesOnlyHere(notes) : null), [isDue, notes]);
  if (!found) return null;

  const isApp = isInstalled();
  const place = isApp ? 'on this device' : 'in this browser';
  const { count, isAll } = found;
  const subject = isAll ? 'Your notes are' : count === 1 ? 'One note is' : `${count} notes are`;
  const danger = isApp
    ? 'If it gets lost or breaks, they are gone.'
    : forgetsAfterAWeek(navigator.userAgent, isApp)
      ? 'It can delete them after 7 days without a visit.'
      : 'If its data is cleared or this device breaks, they are gone.';
  return (
    <section
      aria-labelledby="only-here"
      className="relative mx-2 mb-2 shrink-0 rounded-lg border border-line-strong bg-paper p-3 max-sm:mb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <h2 id="only-here" className="pr-8 font-semibold">
        {subject} only {place}
      </h2>
      <IconButton
        label="Not now"
        icon={X}
        isSmall
        onClick={() => remindLater()}
        className="absolute top-2 right-2 pointer-coarse:top-1 pointer-coarse:right-1"
      />
      <p className="mt-0.5 text-[0.8125rem] text-soft">
        {danger}{' '}
        {canConnect
          ? 'Google Drive keeps them safe, and brings them to your other devices.'
          : 'Save a backup from time to time.'}
      </p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {canConnect && (
          <Button look="primary" onClick={() => openDialog({ type: 'settings' })}>
            Connect Google Drive
          </Button>
        )}
        <Button onClick={() => void exportAll().then((isDone) => isDone && remindLater())}>
          Save a backup
        </Button>
      </div>
    </section>
  );
}
