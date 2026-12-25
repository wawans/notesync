import { useSyncExternalStore } from 'react';
import type { Id } from '@/library/types.ts';

export type View =
  | { type: 'all' }
  | { type: 'pinned' }
  | { type: 'trash' }
  | { type: 'folder'; id: Id }
  | { type: 'tag'; tag: string };

export interface Route {
  view: View;
  noteId: Id | null;
}

/** Notes contain links with stray percent signs, which must not throw. */
export function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/** Understands "#/folder/<id>/note/<id>" and the like. Anything else shows all notes. */
export function parseRoute(hash: string): Route {
  const parts = hash
    .replace(/^#?\/?/, '')
    .split('/')
    .map(decodePart);
  const [type, value] = parts;
  let view: View = { type: 'all' };
  let rest = parts;
  if (type === 'pinned' || type === 'trash') {
    view = { type };
    rest = parts.slice(1);
  } else if (type === 'folder' && value) {
    view = { type, id: value };
    rest = parts.slice(2);
  } else if (type === 'tag' && value) {
    view = { type, tag: value };
    rest = parts.slice(2);
  }
  return { view, noteId: (rest[0] === 'note' && rest[1]) || null };
}

export function hrefOf({ view, noteId }: Route): string {
  let href = '#/';
  if (view.type === 'pinned' || view.type === 'trash') href += `${view.type}/`;
  if (view.type === 'folder') href += `folder/${encodeURIComponent(view.id)}/`;
  if (view.type === 'tag') href += `tag/${encodeURIComponent(view.tag)}/`;
  if (noteId) return `${href}note/${encodeURIComponent(noteId)}`;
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
  return hrefOf({ view: a, noteId: null }) === hrefOf({ view: b, noteId: null });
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
