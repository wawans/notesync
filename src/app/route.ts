import { useSyncExternalStore } from 'react';
import type { Id } from '@/library/types.ts';
import { decodeAddress } from '@/markdown/links.ts';

/** Views that need no more than their name. "outside" is what is elsewhere in Google Drive. */
const NAMED_VIEWS = ['pinned', 'files', 'outside', 'trash'] as const;

export type View =
  | { type: 'all' }
  | { type: (typeof NAMED_VIEWS)[number] }
  | { type: 'folder'; id: Id }
  | { type: 'tag'; tag: string };

export interface Route {
  view: View;
  /** The note or file that is open. */
  itemId: Id | null;
}

/** Understands "#/folder/<id>/note/<id>" and the like. Anything else shows all notes. */
export function parseRoute(hash: string): Route {
  const parts = hash
    .replace(/^#?\/?/, '')
    .split('/')
    .map(decodeAddress);
  const [type, value] = parts;
  const named = NAMED_VIEWS.find((name) => name === type);
  let view: View = { type: 'all' };
  let rest = parts;
  if (named) {
    view = { type: named };
    rest = parts.slice(1);
  } else if (type === 'folder' && value) {
    view = { type, id: value };
    rest = parts.slice(2);
  } else if (type === 'tag' && value) {
    view = { type, tag: value };
    rest = parts.slice(2);
  }
  return { view, itemId: (rest[0] === 'note' && rest[1]) || null };
}

export function hrefOf({ view, itemId }: Route): string {
  let href = '#/';
  if (view.type === 'folder') href += `folder/${encodeURIComponent(view.id)}/`;
  else if (view.type === 'tag') href += `tag/${encodeURIComponent(view.tag)}/`;
  else if (view.type !== 'all') href += `${view.type}/`;
  if (itemId) return `${href}note/${encodeURIComponent(itemId)}`;
  return href === '#/' ? href : href.slice(0, -1);
}

export function navigate(route: Route, { replace = false } = {}): void {
  const href = hrefOf(route);
  if (href === (window.location.hash || '#/')) return;
  // Changing `location.hash` would tell the app about it only a moment later. Whatever someone
  // types until then would end up in the note they are leaving.
  if (replace) window.history.replaceState(null, '', href);
  else window.history.pushState(null, '', href);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function sameView(a: View, b: View): boolean {
  return hrefOf({ view: a, itemId: null }) === hrefOf({ view: b, itemId: null });
}

let current = { hash: '', route: parseRoute('') };

export function currentRoute(): Route {
  const { hash } = window.location;
  if (hash !== current.hash) current = { hash, route: parseRoute(hash) };
  return current.route;
}

function subscribe(listener: () => void): () => void {
  window.addEventListener('hashchange', listener);
  return () => window.removeEventListener('hashchange', listener);
}

export const useRoute = (): Route => useSyncExternalStore(subscribe, currentRoute);
