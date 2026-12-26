import { useSyncExternalStore } from 'react';
import type { Id } from '@/library/types.ts';

export interface Confirmation {
  title: string;
  text: string;
  action: string;
  isDanger?: boolean;
  /** An extra choice, shown as a checkbox. */
  option?: string;
}

export type DialogState =
  | { type: 'settings' }
  | { type: 'shortcuts' }
  | { type: 'plans' }
  /** For the admin only. */
  | { type: 'prices' }
  | { type: 'move-item'; id: Id }
  | { type: 'move-folder'; id: Id }
  | { type: 'rename-file'; id: Id }
  | { type: 'picture'; id: Id }
  | { type: 'versions'; id: Id }
  | ({ type: 'confirm'; answer: (result: ConfirmResult) => void } & Confirmation);

export interface ConfirmResult {
  isConfirmed: boolean;
  isOptionSet: boolean;
}

let current: DialogState | null = null;
const listeners = new Set<() => void>();

function set(next: DialogState | null): void {
  current = next;
  for (const listener of listeners) listener();
}

export const openDialog = (dialog: DialogState): void => set(dialog);
export const closeDialog = (): void => set(null);

/** Asks before something that is hard to take back. */
export function confirm(confirmation: Confirmation): Promise<ConfirmResult> {
  return new Promise((resolve) => {
    set({
      type: 'confirm',
      ...confirmation,
      answer: (result) => {
        set(null);
        resolve(result);
      },
    });
  });
}

export const useDialog = (): DialogState | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );
