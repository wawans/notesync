import { type ReactNode, useState } from 'react';
import { toast } from 'sonner';
import { countAbsent, countItems } from '@/app/actions.ts';
import { confirm } from '@/app/dialogs.ts';
import { getServices, useLibrary, useSync } from '@/app/services.ts';
import { isItemDirty, isOutside } from '@/library/types.ts';
import { type Button, Question } from './ui.tsx';

function useBusy(): [boolean, (work: () => Promise<void>) => void] {
  const [isBusy, setIsBusy] = useState(false);
  const run = (work: () => Promise<void>) => {
    setIsBusy(true);
    work()
      .catch(() => toast.error('That did not work. Check your connection and try again.'))
      .finally(() => setIsBusy(false));
  };
  return [isBusy, run];
}

function Choice({
  label,
  text,
  ...props
}: { label: string; text: ReactNode } & Parameters<typeof Button>[0]) {
  return (
    <button
      type="button"
      {...props}
      className="block w-full rounded-lg border border-line-strong px-3 py-2 text-left hover:bg-wash disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="block font-medium text-ink">{label}</span>
      <span className="block text-[0.8125rem] text-soft">{text}</span>
    </button>
  );
}

const filesAre = (count: number): string => (count === 1 ? '1 file is' : `${count} files are`);

/** Someone signed in with another Google account than the one these notes came from. */
export function AccountQuestion() {
  const { sync } = getServices();
  const { notes, files } = useLibrary();
  const { email, previousEmail } = useSync();
  const [isBusy, run] = useBusy();
  const unsynced = [...notes, ...files].filter(isItemDirty);
  const absent = countAbsent();

  const replace = async () => {
    if (unsynced.length > 0) {
      const { isConfirmed } = await confirm({
        title: 'Some changes are only on this device',
        text: `${countItems(unsynced)} ${unsynced.length === 1 ? 'has' : 'have'} changes that never reached the Drive of ${previousEmail}. They would be lost.`,
        action: 'Remove them anyway',
        isDanger: true,
      });
      if (!isConfirmed) return;
    }
    await sync.acceptAccount('remove');
  };

  return (
    <div className="space-y-2">
      <p className="pb-1 text-soft">
        The notes on this device belong to <b className="font-medium text-ink">{previousEmail}</b>,
        but you are signed in as <b className="font-medium text-ink">{email}</b>.
      </p>
      <Choice
        disabled={isBusy}
        onClick={() => run(replace)}
        label="Switch to the other notes"
        text={`Removes these notes from this device and loads the ones of ${email}. The files in the first Drive stay.`}
      />
      <Choice
        disabled={isBusy}
        onClick={() => run(() => sync.acceptAccount('upload'))}
        label="Take these notes along"
        text={`Copies them to the Drive of ${email}.${absent > 0 ? ` ${filesAre(absent)} left out, because only the first Drive has what is in them.` : ''}`}
      />
      <Choice
        disabled={isBusy}
        onClick={() => run(() => sync.disconnect())}
        label="Sign out again"
        text="Nothing changes. The notes stay on this device."
      />
    </div>
  );
}

/** The NoteSync folder was deleted in Drive. Nobody but the user knows if that was on purpose. */
export function MissingFolderQuestion() {
  const { sync } = getServices();
  useLibrary();
  const [isBusy, run] = useBusy();
  const absent = countAbsent((file) => !isOutside(file));
  return (
    <div className="space-y-2">
      <p className="pb-1 text-soft">
        Someone deleted the NoteSync folder in Google Drive. Your notes are still on this device
        {absent > 0 && `, but ${filesAre(absent)} not`}.
      </p>
      <Choice
        disabled={isBusy}
        onClick={() => run(() => sync.recreateFolder())}
        label="Create the folder again"
        text={`Uploads everything from this device.${absent > 0 ? ' The missing files will be gone.' : ''}`}
      />
      <Choice
        disabled={isBusy}
        onClick={() => run(() => sync.disconnect())}
        label="Disconnect Google Drive"
        text="The notes stay on this device only."
      />
      <p className="pt-1 text-[0.8125rem] text-faint">
        You can also restore the folder from the trash in Google Drive and then come back here.
      </p>
    </div>
  );
}

/** Both questions stop the sync until they are answered, so they are asked right away. */
export function DriveQuestions() {
  const { phase } = useSync();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const isAccount = phase === 'other-account' && dismissed !== phase;
  const isMissing = phase === 'root-missing' && dismissed !== phase;
  return (
    <>
      <Question
        isOpen={isAccount}
        onDismiss={() => setDismissed('other-account')}
        title="Different Google account"
        text={<AccountQuestion />}
      />
      <Question
        isOpen={isMissing}
        onDismiss={() => setDismissed('root-missing')}
        title="The folder in Google Drive is gone"
        text={<MissingFolderQuestion />}
      />
    </>
  );
}
