import { useSyncExternalStore } from 'react';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

const MAC_KEYS: Record<string, string> = { Mod: '⌘', Alt: '⌥', Shift: '⇧', Enter: '↩' };
const OTHER_KEYS: Record<string, string> = { Mod: 'Ctrl' };

/** Turns "Mod-Shift-f" into "⇧⌘F" or "Ctrl+Shift+F". */
export function keyLabel(keys: string): string {
  const parts = keys.split('-').map((key) => (key.length === 1 ? key.toUpperCase() : key));
  if (!isMac) return parts.map((key) => OTHER_KEYS[key] ?? key).join('+');
  // Apple writes the command key last.
  const order = ['Alt', 'Shift', 'Mod'];
  return parts
    .toSorted((a, b) => (order.indexOf(a) + 1 || 9) - (order.indexOf(b) + 1 || 9))
    .map((key) => MAC_KEYS[key] ?? key)
    .join('');
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', listener);
      return () => media.removeEventListener('change', listener);
    },
    () => window.matchMedia(query).matches,
  );
}

/** False on touch screens, where a long press opens menus instead of dragging things. */
export const hasFinePointer = (): boolean => window.matchMedia('(pointer: fine)').matches;

/** One pane at a time. */
export const PHONE = '(max-width: 639px)';
/** Enough room for the sidebar beside the list and the note. */
export const WIDE = '(min-width: 1140px)';

/** Works on plain http too, where the clipboard API does not exist. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const field = document.createElement('textarea');
    field.value = text;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    field.select();
    const isCopied = document.execCommand('copy');
    field.remove();
    return isCopied;
  }
}

/**
 * On iPhones and iPads the keyboard covers the page instead of making it smaller, and the page is
 * pushed up. Fitting the app into the part that is still visible keeps its toolbars in reach.
 */
export function followKeyboard(): void {
  const viewport = window.visualViewport;
  if (!viewport || !CSS.supports('-webkit-touch-callout', 'none')) return;
  const fit = () => {
    // Zoomed in with two fingers, a part of the page is meant to be out of sight.
    if (viewport.scale > 1.01) return;
    document.documentElement.style.setProperty('--app-height', `${viewport.height}px`);
    window.scrollTo(0, 0);
  };
  viewport.addEventListener('resize', fit);
  viewport.addEventListener('scroll', fit);
}

/**
 * Loads the fonts of all views in advance. If one arrived only after changing to its view, the
 * lines would break elsewhere, and the text would move away under the reader's eyes.
 */
export function loadFonts(): void {
  const theme = getComputedStyle(document.documentElement);
  for (const name of ['--font-sans', '--font-source', '--font-mono']) {
    for (const style of ['', 'bold ', 'italic ']) {
      document.fonts.load(`${style}1em ${theme.getPropertyValue(name)}`).catch(() => {});
    }
  }
}
