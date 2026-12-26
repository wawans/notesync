import { toast } from 'sonner';
import { stampedTitle } from '@/library/names.ts';
import type { Id, Note } from '@/library/types.ts';
import { isMostlyGone, type Version } from '@/library/versions.ts';
import type { Revision } from '@/sync/drive.ts';
import { md5 } from '@/sync/md5.ts';
import { formatFullDate } from './notes.ts';
import { mayAddNote } from './plan.ts';
import { currentRoute, navigate } from './route.ts';
import { getServices } from './services.ts';

/** What a note said before, no matter who remembers it. */
export interface EarlierVersion {
  key: string;
  at: number;
  /** In bytes */
  size: number;
  md5: string;
  /** Null for the person who is signed in. */
  author: string | null;
  /** Null if it has to come from Drive. */
  content: string | null;
  revisionId: string | null;
}

const MINUTE = 60_000;

/** Drive has one for every few seconds of writing. The older they are, the fewer are of interest. */
const shortestGap = (age: number): number => Math.min(10 * MINUTE, Math.max(MINUTE, age / 10));

const bytesIn = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Puts together what this device and Drive know, the latest first. Leaves out what is empty, what
 * says the same as the one after it, and what was only a step on the way.
 */
export function listVersions(
  note: Pick<Note, 'content' | 'updatedAt'>,
  here: readonly Version[],
  inDrive: readonly Revision[],
  now = Date.now(),
): EarlierVersion[] {
  const all: EarlierVersion[] = [
    // The ones that are here come first, because they can be read without a connection.
    ...here.map(({ at, content }) => {
      const checksum = md5(content);
      const key = `${at}-${checksum}`;
      const size = bytesIn(content);
      return { key, at, size, md5: checksum, author: null, content, revisionId: null };
    }),
    ...inDrive.map(({ id, at, size, md5: checksum, author }) => {
      const key = `${at}-${checksum}`;
      return { key, at, size, md5: checksum, author, content: null, revisionId: id };
    }),
  ].sort((a, b) => b.at - a.at);

  const shown: EarlierVersion[] = [];
  const current = { at: note.updatedAt, size: bytesIn(note.content), md5: md5(note.content) };
  let next = current;
  for (const version of all) {
    // It is not always the latest one: people also replace a file with an older one.
    const isCurrent = version.at === current.at && version.md5 === current.md5;
    if (isCurrent || version.size === 0 || version.md5 === next.md5) continue;
    const isFarAway = Math.abs(next.at - version.at) >= shortestGap(now - version.at);
    if (!isFarAway && !isMostlyGone(version.size, next.size)) continue;
    shown.push(version);
    next = version;
  }
  return shown;
}

/** The text of a version, wherever it is. */
export async function readVersion(note: Note, version: EarlierVersion): Promise<string> {
  return version.content ?? getServices().sync.readRevision(note, version.revisionId ?? '');
}

export function restoreVersion(id: Id, at: number, content: string): void {
  const { library } = getServices();
  const before = library.notes.get(id)?.content;
  if (before === undefined) return;
  library.setVersion(id, content);
  toast('Restored an earlier version', {
    description: formatFullDate(at),
    action: { label: 'Undo', onClick: () => library.setVersion(id, before) },
  });
}

/** For someone who wants to have a look, or needs something from both. */
export function copyVersion(id: Id, at: number, content: string): void {
  const { library } = getServices();
  const note = library.notes.get(id);
  if (!note || !mayAddNote()) return;
  const title = stampedTitle(note.title, 'version', at);
  const copy = library.createNote({ title, content, folderId: note.folderId });
  navigate({ view: currentRoute().view, itemId: copy.id });
}
