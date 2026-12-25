import { describe, expect, test } from 'vitest';
import { mergeText } from '../../src/sync/merge.ts';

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
