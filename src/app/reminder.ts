import { isBlank, isNoteDirty, type Note, SEED_REV } from '@/library/types.ts';
import { getPreferences, setPreferences } from './preferences.ts';
import { countOwnLetters } from './welcome.ts';

const DAY = 24 * 60 * 60 * 1000;
/** A few words to try things out are not worth a warning. So many letters are. */
const WORTH_KEEPING = 80;

export interface OnlyHere {
  count: number;
  /** False if there are others that are in Google Drive as well. */
  isAll: boolean;
}

/** Finds out what would be lost with this browser. Null if that is nothing to speak of. */
export function notesOnlyHere(notes: readonly Note[]): OnlyHere | null {
  const own = notes.filter(
    (note) => note.trashedAt === null && note.rev !== SEED_REV && !isBlank(note),
  );
  const onlyHere = own.filter(isNoteDirty);
  const letters = onlyHere.reduce((sum, note) => sum + countOwnLetters(note), 0);
  return letters < WORTH_KEEPING
    ? null
    : { count: onlyHere.length, isAll: onlyHere.length === own.length };
}

/** Someone who puts it off a second time has made up their mind. */
export function remindLater(now = Date.now()): void {
  setPreferences({ remindAt: now + (getPreferences().remindAt ? 90 : 14) * DAY });
}

/**
 * Browsers with the engine of Safari delete what a site has stored after seven days without a visit
 * (https://webkit.org/tracking-prevention/). Apps on the Home Screen are exempt.
 */
export function forgetsAfterAWeek(userAgent: string, isInstalled: boolean): boolean {
  return /AppleWebKit/.test(userAgent) && !/Chrom/.test(userAgent) && !isInstalled;
}
