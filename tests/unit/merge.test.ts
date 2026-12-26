import { describe, expect, test } from 'vitest';
import { mergeText } from '../../src/sync/merge.ts';
import { googleDocsFile } from '../support/google-docs.ts';
import { randomizer } from '../support/random.ts';

describe('mergeText', () => {
  test('takes the only side that changed', () => {
    expect(mergeText('a', 'a', 'b')).toEqual({ clean: true, text: 'b' });
    expect(mergeText('a', 'b', 'a')).toEqual({ clean: true, text: 'b' });
  });

  test('accepts the same change made twice', () => {
    expect(mergeText('one\n', 'one\ntwo\n', 'one\ntwo\n')).toEqual({
      clean: true,
      text: 'one\ntwo\n',
    });
  });

  test('combines edits to different lines', () => {
    const base = '# Title\n\nfirst\n\nsecond\n';
    const ours = '# Title\n\nfirst, edited\n\nsecond\n';
    const theirs = '# Title\n\nfirst\n\nsecond\n\nthird\n';
    expect(mergeText(base, ours, theirs)).toEqual({
      clean: true,
      text: '# Title\n\nfirst, edited\n\nsecond\n\nthird\n',
    });
  });

  test('combines edits to different words of one paragraph', () => {
    const base = 'The quick fox jumps over the dog.';
    const ours = 'The quick brown fox jumps over the dog.';
    const theirs = 'The quick fox jumps over the lazy dog.';
    expect(mergeText(base, ours, theirs)).toEqual({
      clean: true,
      text: 'The quick brown fox jumps over the lazy dog.',
    });
  });

  test('reports a conflict when both sides rewrote the same words', () => {
    expect(mergeText('Meet on Monday', 'Meet on Tuesday', 'Meet on Friday')).toEqual({
      clean: false,
      text: 'Meet on Tuesday',
    });
  });

  test('reports a conflict when both sides wrote different text into an empty note', () => {
    expect(mergeText('', 'mine', 'yours').clean).toBe(false);
  });

  test('keeps the final line break, or its absence', () => {
    expect(mergeText('a\nb', 'a2\nb', 'a\nb').text).toBe('a2\nb');
    expect(mergeText('a\nb\n', 'a\nb\n', 'a\nb').text).toBe('a\nb');
  });

  test('handles text outside the Latin alphabet', () => {
    const merged = mergeText('会議 月曜日 部屋', '会議 火曜日 部屋', '会議 月曜日 部屋 三階');
    expect(merged).toEqual({ clean: true, text: '会議 火曜日 部屋 三階' });
  });
});

describe('a note that Google Docs has rewritten', () => {
  const before = googleDocsFile('typed-word.md');
  const after = googleDocsFile('typed-word.docs.md');

  function tally(...texts: [text: string, sign: 1 | -1][]): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const [text, sign] of texts) {
      for (const word of text.match(/[\p{L}\p{N}]+/gu) ?? []) {
        counts[word] = (counts[word] ?? 0) + sign;
      }
    }
    return Object.fromEntries(Object.entries(counts).filter(([, count]) => count !== 0));
  }

  /** The words of Docs, plus those added here, minus those removed here. */
  const expected = (ours: string) => tally([after, 1], [ours, 1], [before, -1]);

  test.each([
    ['a new paragraph', '## Text\n', '## Text\n\nBrand new\n'],
    ['a word in lines that Docs joined', 'This line follows', 'This sentence follows'],
    ['a word in a line that Docs escaped', 'A snake_case_word', 'One snake_case_word'],
    ['a ticked task', '- [ ] open task', '- [x] open task'],
    ['a changed line of code', '`Hello, ', '`Goodbye, '],
    ['a word right next to the one typed in Docs', 'right after', 'just after'],
  ])('takes in %s', (_what, from, to) => {
    const ours = before.replace(from, () => to);
    expect(ours).not.toBe(before);
    const merged = mergeText(before, ours, after);
    expect(merged.clean).toBe(true);
    expect(merged.text).toContain('this colon: NoteSync');
    expect(tally([merged.text, 1])).toEqual(expected(ours));
  });

  test('loses and doubles no word, whatever was edited here', () => {
    const random = randomizer(7);
    let clean = 0;
    for (let run = 0; run < 1000; run++) {
      let ours = before;
      for (let edits = random.int(1, 3); edits > 0; edits--) {
        const at = random.int(0, ours.length);
        const lines = ours.split('\n');
        const line = random.int(0, lines.length - 1);
        ours = random.pick([
          `${ours.slice(0, at)} added${run} ${ours.slice(at)}`,
          ours.slice(0, at) + ours.slice(at + random.int(1, 12)),
          lines.toSpliced(line, 0, `line ${run} added`).join('\n'),
          lines.toSpliced(line, 1).join('\n'),
        ]);
      }
      const merged = mergeText(before, ours, after);
      // Otherwise both versions are kept, each in a note of its own.
      if (!merged.clean) continue;
      clean++;
      expect(tally([merged.text, 1]), `run ${run}`).toEqual(expected(ours));
    }
    expect(clean).toBeGreaterThan(300);
  });
});
