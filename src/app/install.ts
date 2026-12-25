import { useSyncExternalStore } from 'react';

/** Chromium offers to install the app through this event. It is not part of any standard yet. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();

function set(next: InstallPromptEvent | null): void {
  offer = next;
  for (const listener of listeners) listener();
}

export function watchInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    set(event as InstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => set(null));
}

export const useCanInstall = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => offer !== null,
  );

export async function installApp(): Promise<void> {
  const { outcome } = (await offer?.prompt()) ?? { outcome: 'dismissed' };
  if (outcome === 'accepted') set(null);
}

export const isInstalled = (): boolean => window.matchMedia('(display-mode: standalone)').matches;
