import { useEffect, useState } from 'react';
import { notesWithLinkTo } from '@/app/links.ts';
import { currentRoute, hrefOf } from '@/app/route.ts';
import { useLibrary } from '@/app/services.ts';
import { displayTitle } from '@/library/names.ts';
import type { Id, Note } from '@/library/types.ts';

const SHOWN_AT_FIRST = 20;

/** The notes that link to something or show it. Null until they are known. */
export function useLinksTo(id: Id): readonly Note[] | null {
  const { notes } = useLibrary();
  const [found, setFound] = useState<{ id: Id; notes: Note[] } | null>(null);
  const isFirst = found?.id !== id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: any note can have a new link
  useEffect(() => {
    // Looking through all notes must not get in the way of someone who is typing.
    const look = () => {
      const links = notesWithLinkTo(id).sort((a, b) => b.updatedAt - a.updatedAt);
      setFound({ id, notes: links });
    };
    const timer = setTimeout(look, isFirst ? 0 : 400);
    return () => clearTimeout(timer);
  }, [id, notes]);
  return isFirst ? null : found.notes;
}

export function LinkedFrom({ title, notes }: { title: string; notes: readonly Note[] }) {
  const [isAll, setIsAll] = useState(false);
  if (notes.length === 0) return null;
  const shown = isAll ? notes : notes.slice(0, SHOWN_AT_FIRST);
  const { view } = currentRoute();
  return (
    <section aria-label={title} className="mt-12 border-t border-line pt-3 print:hidden">
      <h2 className="mb-1 text-[0.8125rem] font-medium text-faint">{title}</h2>
      <ul className="-mx-2">
        {shown.map((note) => (
          <li key={note.id}>
            <a
              href={hrefOf({ view, itemId: note.id })}
              className="block truncate rounded-md px-2 py-1 text-pencil hover:bg-wash pointer-coarse:py-2"
            >
              {displayTitle(note.title)}
            </a>
          </li>
        ))}
      </ul>
      {notes.length > shown.length && (
        <button
          type="button"
          onClick={() => setIsAll(true)}
          className="-mx-2 rounded-md px-2 py-1 text-[0.8125rem] text-soft hover:bg-wash"
        >
          Show all {notes.length}
        </button>
      )}
    </section>
  );
}
