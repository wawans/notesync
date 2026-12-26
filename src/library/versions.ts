import type { Id } from './types.ts';

/** What a note said at some time. */
export interface Version {
  noteId: Id;
  /** When that was written. */
  at: number;
  content: string;
}

export type Text = Omit<Version, 'noteId'>;

const MINUTE = 60_000;
/** Whoever goes on after a break as long as this finds what was there before it. */
export const BREAK = 10 * MINUTE;
/** Without a break, a version is kept this often. */
export const LONGEST_SPELL = 30 * MINUTE;

/** In characters. Less than that is written again in no time. */
const WORTH_KEEPING = 200;

/** True when most of a text is gone. Accidents look like that. */
export const isMostlyGone = (sizeBefore: number, sizeNow: number): boolean =>
  sizeBefore >= WORTH_KEEPING && sizeNow < sizeBefore / 2;

/** A time of writing without longer breaks. */
export interface Spell {
  changedAt: number;
  /** When the last version was kept. */
  keptAt: number;
  /** The longest text since then. Empty as long as there was only something taken away. */
  longest: Text;
}

/**
 * Decides with every change of a note whether an earlier text has to be kept, which is hardly ever
 * the case. `before` is what the note has said until now.
 */
export function follow(
  spell: Spell | undefined,
  before: Text,
  after: Text,
  now = Date.now(),
): { spell: Spell; kept: Text | null } {
  const isGone = ({ content }: Text) => isMostlyGone(content.length, after.content.length);
  let kept: Text | null = null;
  if (
    !spell ||
    now - spell.changedAt > BREAK ||
    now - spell.keptAt > LONGEST_SPELL ||
    isGone(before)
  ) {
    kept = before;
  } else if (isGone(spell.longest)) {
    // It went bit by bit.
    kept = spell.longest;
  }
  const { keptAt, longest } =
    kept || !spell ? { keptAt: now, longest: { content: '', at: now } } : spell;
  const mostUntilNow = Math.max(before.content.length, longest.content.length);
  return {
    spell: {
      changedAt: now,
      keptAt,
      longest: after.content.length > mostUntilNow ? after : longest,
    },
    kept: kept?.content.trim() ? kept : null,
  };
}

const MOST_VERSIONS = 50;
/** In characters, for all versions of a note together. */
const MOST_TEXT = 4_000_000;

/** How many versions of a note this device keeps. Fewer of a long one. */
export const roomFor = (length: number): number =>
  Math.max(3, Math.min(MOST_VERSIONS, Math.floor(MOST_TEXT / Math.max(1, length))));

/**
 * Picks the versions to give up when there are more than `most`. They thin out with age: the ones
 * of today stay closer together than those of last year. The first and the last one always stay.
 */
export function pickSuperfluous(
  times: readonly number[],
  most: number,
  now = Date.now(),
): number[] {
  const left = [...times].sort((a, b) => a - b);
  const superfluous: number[] = [];
  while (left.length > Math.max(2, most)) {
    let pick = 1;
    let smallest = Number.POSITIVE_INFINITY;
    for (let i = 1; i < left.length - 1; i++) {
      const [previous = 0, at = 0, next = 0] = left.slice(i - 1, i + 2);
      const gap = (next - previous) / Math.max(1, now - at);
      if (gap < smallest) {
        smallest = gap;
        pick = i;
      }
    }
    superfluous.push(...left.splice(pick, 1));
  }
  return superfluous;
}
