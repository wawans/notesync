import { ChangeSet, Text } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { changesBetween } from '@/editor/changes.ts';

const apply = (before: string, after: string) =>
  ChangeSet.of(changesBetween(before, after), before.length, '\n')
    .apply(Text.of(before.split('\n')))
    .toString();

describe('changesBetween', () => {
  it('touches only what is different', () => {
    expect(changesBetween('one\ntwo\nthree', 'one\ntwo!\nthree')).toEqual([
      { from: 7, to: 7, insert: '!' },
    ]);
    expect(changesBetween('a\nb', 'x\na\nb')).toEqual([{ from: 0, to: 0, insert: 'x\n' }]);
    expect(changesBetween('a\nb\nc', 'a\nc')).toHaveLength(1);
    expect(changesBetween('same', 'same')).toEqual([]);
  });

  it('keeps changes in different places apart', () => {
    expect(changesBetween('a\nb\nc\nd', 'A\nb\nc\nD')).toHaveLength(2);
  });

  it('always arrives at the new text', () => {
    const texts = ['', '\n', 'a', 'a\n', '\na', 'a\nb', 'b\na', 'a\n\nb\n', 'ab\nba\nab', '\n\n\n'];
    for (const before of texts) {
      for (const after of texts) expect(apply(before, after)).toBe(after);
    }
  });
});
