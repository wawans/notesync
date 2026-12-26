import { useSyncExternalStore } from 'react';
import { isDemo } from './demo.ts';

export type ViewMode = 'visual' | 'markdown' | 'split' | 'preview';
export type Theme = 'system' | 'light' | 'dark';
export type Sort = 'updated' | 'created' | 'title';

export interface Preferences {
  mode: ViewMode;
  theme: Theme;
  sort: Sort;
  /** Sidebar and note list. Hiding them leaves only the note. */
  showPanels: boolean;
  closedFolders: readonly string[];
  /** When to warn again about notes that are only in this browser. Zero if that never happened. */
  remindAt: number;
  /** The last thing that whoever runs this copy had to say, once it was read. */
  closedAnnouncement: string;
}

/** Also read by public/theme.js, which runs before anything else. */
const KEY = 'notesync:preferences';

const DEFAULTS: Preferences = {
  mode: 'visual',
  theme: 'system',
  sort: 'updated',
  showPanels: true,
  closedFolders: [],
  remindAt: 0,
  closedAnnouncement: '',
};

const ALLOWED = {
  mode: ['visual', 'markdown', 'split', 'preview'],
  theme: ['system', 'light', 'dark'],
  sort: ['updated', 'created', 'title'],
} as const;

/** Keeps only values this version knows, whatever is stored. */
export function readPreferences(stored: string | null): Preferences {
  const preferences = { ...DEFAULTS };
  try {
    const found = JSON.parse(stored ?? '{}') as Record<string, unknown>;
    for (const key of ['mode', 'theme', 'sort'] as const) {
      if ((ALLOWED[key] as readonly unknown[]).includes(found[key])) {
        Object.assign(preferences, { [key]: found[key] });
      }
    }
    if (typeof found.showPanels === 'boolean') preferences.showPanels = found.showPanels;
    if (Array.isArray(found.closedFolders)) {
      preferences.closedFolders = found.closedFolders.filter((id) => typeof id === 'string');
    }
    if (typeof found.remindAt === 'number') preferences.remindAt = found.remindAt;
    if (typeof found.closedAnnouncement === 'string') {
      preferences.closedAnnouncement = found.closedAnnouncement;
    }
  } catch {
    // Broken settings are not worth an error message.
  }
  return preferences;
}

function load(): Preferences {
  try {
    const stored = readPreferences(window.localStorage.getItem(KEY));
    // The demo looks the same to everyone, apart from the colors of the page around it.
    return isDemo ? { ...DEFAULTS, theme: stored.theme } : stored;
  } catch {
    return DEFAULTS;
  }
}

let current: Preferences = load();
/** Where to go back to from the preview. */
let editingMode: ViewMode = current.mode === 'preview' ? 'visual' : current.mode;
const listeners = new Set<() => void>();

function emit(next: Preferences): void {
  current = next;
  if (next.mode !== 'preview') editingMode = next.mode;
  for (const listener of listeners) listener();
}

// Other tabs follow, except for what is about the note they show.
window.addEventListener('storage', (event) => {
  if (event.key !== KEY || isDemo) return;
  const { mode, showPanels } = current;
  emit({ ...readPreferences(event.newValue), mode, showPanels });
});

export const getPreferences = (): Preferences => current;

export const getEditingMode = (): ViewMode => editingMode;

export function setPreferences(patch: Partial<Preferences>): void {
  emit({ ...current, ...patch });
  if (isDemo) return;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // Private windows may refuse. The choice then lasts until the page is closed.
  }
}

export function onPreferencesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePreferences = (): Preferences =>
  useSyncExternalStore(onPreferencesChange, getPreferences);

/** Follows the choice, and the system if there is none. */
export function applyTheme(): void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = () => {
    const { theme } = current;
    const isDark = theme === 'dark' || (theme === 'system' && media.matches);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
    const color = getComputedStyle(document.documentElement).getPropertyValue('--desk').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  };
  apply();
  media.addEventListener('change', apply);
  onPreferencesChange(apply);
}
