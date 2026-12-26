import { useEffect, useState } from 'react';
import { openDialog } from '@/app/dialogs.ts';
import { formatDate } from '@/app/notes.ts';
import { getServices, useSync } from '@/app/services.ts';
import type { SyncStatus } from '@/sync/controller.ts';
import { Logo } from './Logo.tsx';
import { cx } from './ui.tsx';

/** One line that always says where the notes are. */
export function describeSync(status: SyncStatus): { text: string; needsAction: boolean } {
  const { phase, progress, lastSyncedAt, issues } = status;
  switch (phase) {
    case 'demo':
      return { text: 'Demo, nothing is kept', needsAction: false };
    case 'starting':
      return { text: 'Checking Google Drive…', needsAction: false };
    case 'unavailable':
      return { text: 'Saved on this device', needsAction: false };
    case 'disconnected':
      return { text: 'Connect Google Drive', needsAction: false };
    case 'signed-out':
      return { text: 'Sign in to Google again', needsAction: true };
    case 'root-missing':
      return { text: 'Drive folder is missing', needsAction: true };
    case 'other-account':
      return { text: 'Different Google account', needsAction: true };
    case 'offline':
      return { text: 'Offline, changes are kept', needsAction: false };
    case 'error':
      return { text: 'Sync failed, will try again', needsAction: true };
    case 'syncing': {
      if (!progress || progress.total < 2) return { text: 'Syncing…', needsAction: false };
      const verb = progress.direction === 'down' ? 'Downloading' : 'Uploading';
      return { text: `${verb} ${progress.done} of ${progress.total}`, needsAction: false };
    }
    case 'idle': {
      if (issues.length) {
        const kind = issues.every(({ isNote }) => isNote) ? 'note' : 'file';
        const count = issues.length === 1 ? `1 ${kind}` : `${issues.length} ${kind}s`;
        return { text: `${count} not synced`, needsAction: true };
      }
      if (!lastSyncedAt) return { text: 'Synced', needsAction: false };
      const when = formatDate(lastSyncedAt);
      return { text: `Synced ${when.toLowerCase()}`, needsAction: false };
    }
  }
}

export function SyncButton() {
  const status = useSync();
  // Keeps "5 min ago" true while nothing else happens.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const { text, needsAction } = describeSync(status);
  const canSync = !needsAction && (status.phase === 'idle' || status.phase === 'offline');
  const isBusy = status.phase === 'syncing' || status.phase === 'starting';
  return (
    <button
      type="button"
      title={canSync ? 'Sync now' : undefined}
      onClick={() => {
        // What is wrong is explained in the settings, together with what to do about it.
        if (canSync) void getServices().sync.syncNow();
        else if (!isBusy) openDialog({ type: 'settings' });
      }}
      className="flex h-8 min-w-0 grow items-center gap-2 rounded-md px-2 text-left text-[0.8125rem] text-soft hover:bg-wash hover:text-ink pointer-coarse:h-10"
    >
      <span className={cx('flex', needsAction ? 'text-red' : 'text-mark')}>
        <Logo size={16} isSyncing={status.phase === 'syncing'} />
      </span>
      <span className="truncate" aria-live="polite">
        {text}
      </span>
    </button>
  );
}
