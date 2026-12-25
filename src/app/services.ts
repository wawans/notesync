import { useSyncExternalStore } from 'react';
import type { Library, LibrarySnapshot } from '@/library/library.ts';
import type { SyncController, SyncStatus } from '@/sync/controller.ts';

interface Services {
  library: Library;
  sync: SyncController;
}

let services: Services | null = null;

/** Called once, before anything is rendered. */
export function provideServices(value: Services): void {
  services = value;
}

export function getServices(): Services {
  if (!services) throw new Error('The app is not ready yet');
  return services;
}

export function useLibrary(): LibrarySnapshot {
  const { library } = getServices();
  return useSyncExternalStore(library.subscribe, library.getSnapshot);
}

export function useSync(): SyncStatus {
  const { sync } = getServices();
  return useSyncExternalStore(sync.subscribe, sync.getSnapshot);
}
