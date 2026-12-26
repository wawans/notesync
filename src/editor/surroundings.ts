import { Facet, StateEffect } from '@codemirror/state';
import { NOWHERE, type Surroundings } from '@/markdown/embeds.ts';
import { isLocal } from '@/markdown/links.ts';

/** What the note refers to: other notes, pictures and files. */
export const surroundings = Facet.define<Surroundings, Surroundings>({
  combine: (values) => values[0] ?? NOWHERE,
});

/** Has to be sent when links may lead somewhere else than before. */
export const libraryChanged = StateEffect.define<null>();

/** Whether a link leads to a note or file that does not exist. */
export const isDead = (address: string, source: Surroundings): boolean =>
  isLocal(address) && !address.startsWith('#') && !source.find(address);
