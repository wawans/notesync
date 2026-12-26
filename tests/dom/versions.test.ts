import { describe, expect, it } from 'vitest';
import { compareTexts, type Part } from '@/app/compare.ts';
import { listVersions } from '@/app/versions.ts';
import type { Version } from '@/library/versions.ts';
import type { Revision } from '@/sync/drive.ts';
import { md5 } from '@/sync/md5.ts';
import { randomizer } from '../support/random.ts';

/** "=same", "-removed" and "+added", or the number of lines that are left out. */
function show(parts: Part[]): (string | number)[] {
  const shown: (string | number)[] = [];
  for (const [i, part] of parts.entries()) {
    if (part.type === 'gap') shown.push(part.lines);
    // It makes no difference whether something is in one part or in two.
    else if (parts[i - 1]?.type === part.type) shown.push(`${shown.pop()}${part.text}`);
    else shown.push({ same: '=', removed: '-', added: '+' }[part.type] + part.text);
  }
  return shown;
}

describe('comparing two texts', () => {
  it('finds nothing in texts that say the same', () => {
    expect(compareTexts('', '')).toEqual([]);
    expect(compareTexts('One\nTwo\n', 'One\nTwo\n')).toEqual([]);
    expect(compareTexts('One\nTwo\n', 'One\nTwo')).toEqual([]);
  });

  it('shows changes word by word', () => {
    expect(
      show(compareTexts('We leave on Friday, 6 March.', 'We leave on Monday, 6 March.')),
    ).toEqual(['=We leave on ', '-Friday', '+Monday', '=, 6 March.\n']);
  });

  it('shows whole lines that come and go', () => {
    expect(show(compareTexts('- a\n- c\n', '- a\n- b\n- c\n'))).toEqual([
      '=- a\n',
      '+- b\n',
      '=- c\n',
    ]);
    expect(show(compareTexts('One\n\nTwo\n', 'One\n'))).toEqual(['=One\n', '-\nTwo\n']);
    expect(show(compareTexts('', 'New'))).toEqual(['+New\n']);
  });

  it('puts changes together that are close to each other', () => {
    const parts = compareTexts('The green house is old.', 'The large garden is old.');
    expect(show(parts)).toEqual(['=The ', '-green house', '+large garden', '= is old.\n']);
  });

  it('finds out which lines belong together', () => {
    const now = 'We leave on Monday.\n';
    const before = 'We leave on Friday.\n\nTake the small bag.\n';
    expect(show(compareTexts(now, before))).toEqual([
      '=We leave on ',
      '-Monday',
      '+Friday',
      '=.\n',
      '+\nTake the small bag.\n',
    ]);
    const list = compareTexts('- [ ] milk\n- [x] bread\n', '- [ ] tea\n- [x] milk\n- [ ] bread\n');
    expect(show(list)).toEqual([
      '+- [ ] tea\n',
      '=- [',
      '- ',
      '+x',
      '=] milk\n- [',
      '-x',
      '+ ',
      '=] bread\n',
    ]);
  });

  it('shows a passage one after the other when hardly anything is the same', () => {
    const [before, after] = ['The cat sleeps all day long.', 'Nobody knows what happens tomorrow.'];
    expect(show(compareTexts(before, after))).toEqual([`-${before}\n`, `+${after}\n`]);
  });

  it('leaves out what is far away from any change', () => {
    const lines = Array.from({ length: 30 }, (_, i) => `Line ${i}\n`);
    const changed = lines.with(15, 'Something else\n').join('');
    expect(show(compareTexts(lines.join(''), changed))).toEqual([
      12,
      '=Line 12\nLine 13\nLine 14\n',
      '-Line 15\n',
      '+Something else\n',
      '=Line 16\nLine 17\nLine 18\n',
      11,
    ]);
  });

  it('never leaves out or makes up anything', () => {
    const random = randomizer(7);
    const words = ['one', 'two ', ' ', '\n', '\n\n', '- ', '**', 'three', '.', 'ä', '\n'];
    const text = (length: number) => Array.from({ length }, () => random.pick(words)).join('');
    const closed = (content: string) =>
      content === '' || content.endsWith('\n') ? content : `${content}\n`;
    for (let run = 0; run < 400; run++) {
      const before = text(random.int(0, 60));
      // Partly the same, as with real versions.
      const cut = random.int(0, before.length);
      const after = random.chance(0.2)
        ? text(random.int(0, 60))
        : before.slice(0, cut) + text(random.int(0, 8)) + before.slice(cut + random.int(0, 12));
      const parts = compareTexts(before, after);
      if (parts.length === 0) {
        expect(closed(after)).toBe(closed(before));
        continue;
      }
      for (const [whole, own] of [
        [closed(before), 'removed'],
        [closed(after), 'added'],
      ] as const) {
        let at = 0;
        for (const part of parts) {
          if (part.type === 'gap') {
            for (let i = 0; i < part.lines; i++) at = whole.indexOf('\n', at) + 1;
          } else if (part.type === 'same' || part.type === own) {
            expect(whole.slice(at, at + part.text.length)).toBe(part.text);
            at += part.text.length;
          }
        }
        expect(at).toBe(whole.length);
      }
    }
  });
});

describe('the list of earlier versions', () => {
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const NOW = Date.parse('2026-03-01T12:00:00Z');
  const note = { content: 'Now', updatedAt: NOW };
  const long = 'Something worth keeping. '.repeat(20);

  const here = (age: number, content: string): Version => ({ noteId: 'n', at: NOW - age, content });
  const inDrive = (age: number, content: string, author: string | null = null): Revision => ({
    id: `r${age}`,
    at: NOW - age,
    size: new TextEncoder().encode(content).length,
    md5: md5(content),
    isKept: true,
    author,
  });
  const list = (versions: Version[], revisions: Revision[], current = note) =>
    listVersions(current, versions, revisions, NOW).map(
      ({ at, content, revisionId }) => `${(NOW - at) / MINUTE} ${content ?? revisionId}`,
    );

  it('puts together what this device and Drive know', () => {
    expect(
      list(
        [here(3 * HOUR, 'B'), here(HOUR, 'D')],
        [inDrive(4 * HOUR, 'A'), inDrive(3 * HOUR, 'B'), inDrive(2 * HOUR, 'C')],
      ),
    ).toEqual(['60 D', '120 r7200000', '180 B', '240 r14400000']);
  });

  it('starts with the first one that says something else', () => {
    expect(list([], [inDrive(HOUR, 'Before'), inDrive(0, 'Now')])).toEqual(['60 r3600000']);
    expect(list([], [inDrive(2 * HOUR, 'Now'), inDrive(HOUR, 'Now')])).toEqual([]);
  });

  it('leaves out the steps on the way, the more the older they are', () => {
    const everyTenSeconds = Array.from({ length: 6 * 60 * 3 }, (_, i) =>
      inDrive((i + 1) * 10_000, `Version ${i}`),
    );
    const ages = list([], everyTenSeconds).map((entry) => Number(entry.split(' ')[0]));
    expect(ages.slice(0, 5)).toEqual([1, 2, 3, 4, 5]);
    const gaps = ages.slice(1).map((age, i) => age - (ages[i] as number));
    expect(Math.min(...gaps.slice(-5))).toBeGreaterThanOrEqual(10);
    expect(ages.at(-1)).toBeGreaterThan(165);
    expect(ages.length).toBeLessThan(40);
  });

  it('never leaves out a text that is mostly gone a moment later', () => {
    const versions = [inDrive(2 * HOUR, long), inDrive(2 * HOUR - 1000, 'x'), inDrive(HOUR, 'y')];
    expect(list([], versions)).toEqual([
      '60 r3600000',
      '119.98333333333333 r7199000',
      '120 r7200000',
    ]);
    expect(list([here(1000, long)], [])).toHaveLength(1);
  });

  it('does not show empty ones', () => {
    expect(list([], [inDrive(2 * HOUR, ''), inDrive(HOUR, 'y')])).toEqual(['60 r3600000']);
  });

  it('shows what was there before an older file took its place', () => {
    const old = { content: 'Old', updatedAt: NOW - 100 * HOUR };
    expect(list([here(HOUR, 'Recent')], [inDrive(100 * HOUR, 'Old')], old)).toEqual(['60 Recent']);
  });

  it('prefers the one that is here when both are from the same moment', () => {
    // Google Docs has changed the layout, and NoteSync has put it right again.
    expect(list([here(HOUR, '- a\n- b')], [inDrive(HOUR, '* a\n* b')])).toEqual(['60 - a\n- b']);
  });
});
