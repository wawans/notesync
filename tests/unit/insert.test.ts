import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { type Insertion, insertAt } from '@/editor/insert.ts';
import { noteLanguage } from '@/editor/language.ts';

const picture: Insertion = { text: '![](cat.png)', isShown: true };
const link: Insertion = { text: '[a.pdf](./a.pdf)', isShown: false };

/** Inserts at the bar. The result has a bar where the cursor is. */
function insert(before: string, ...insertions: Insertion[]): string {
  const pos = before.indexOf('|');
  const state = EditorState.create({
    doc: before.replace('|', ''),
    selection: { anchor: pos },
    extensions: noteLanguage,
  });
  const next = state.update(insertAt(state, pos, insertions)).state;
  const { head } = next.selection.main;
  const text = next.doc.toString();
  return `${text.slice(0, head)}|${text.slice(head)}`;
}

describe('something that is shown', () => {
  it('gets a paragraph of its own', () => {
    expect(insert('|', picture)).toBe('![](cat.png)\n\n|');
    expect(insert('one|', picture)).toBe('one\n\n![](cat.png)\n\n|');
    expect(insert('one\n\n|', picture)).toBe('one\n\n![](cat.png)\n\n|');
    expect(insert('one\n|', picture)).toBe('one\n\n![](cat.png)\n\n|');
    expect(insert('|', picture, link)).toBe('![](cat.png)\n\n[a.pdf](./a.pdf)\n\n|');
  });

  it('uses the empty lines that are there, and leaves one to go on writing', () => {
    expect(insert('one\n\n|\n\ntwo', picture)).toBe('one\n\n![](cat.png)\n\n|\ntwo');
    expect(insert('one|\n\ntwo', picture)).toBe('one\n\n![](cat.png)\n\n|\ntwo');
    expect(insert('one|\ntwo', picture)).toBe('one\n\n![](cat.png)\n\n|\ntwo');
    expect(insert('one|\n\n\ntwo', picture)).toBe('one\n\n![](cat.png)\n\n|\ntwo');
  });

  it('stays in the line if that is a part of something', () => {
    expect(insert('one | two', picture)).toBe('one ![](cat.png)| two');
    expect(insert('- one |', picture)).toBe('- one ![](cat.png)|');
    expect(insert('> one |', picture, picture)).toBe('> one ![](cat.png) ![](cat.png)|');
    expect(insert('# one |', picture)).toBe('# one ![](cat.png)|');
    expect(insert('| a |\n| --- |\n| b |', picture)).toContain('![](cat.png)');
  });
});

describe('a link', () => {
  it('goes where the cursor is', () => {
    expect(insert('see | there', link)).toBe('see [a.pdf](./a.pdf)| there');
    expect(insert('|', link, link)).toBe('[a.pdf](./a.pdf)\n[a.pdf](./a.pdf)|');
  });
});

it('leaves the cursor alone if it has moved on', () => {
  const state = EditorState.create({ doc: 'one\n\ntwo', selection: { anchor: 8 } });
  const next = state.update(insertAt(state, 3, [picture])).state;
  expect(next.doc.toString()).toBe('one\n\n![](cat.png)\n\n\ntwo');
  expect(next.selection.main.head).toBe(next.doc.length);
});
