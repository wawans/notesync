import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { noteLanguage } from '@/editor/language.ts';
import { readLook } from '@/editor/look.ts';

/** Splits every line where the editor's part ends and the text starts. */
function split(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: noteLanguage });
  ensureSyntaxTree(state, doc.length, 1000);
  return Array.from({ length: state.doc.lines }, (_, index) => {
    const line = state.doc.line(index + 1);
    const { start } = readLook(state, line);
    return `${doc.slice(line.from, start)}|${doc.slice(start, line.to)}`;
  });
}

function kinds(doc: string): string[] {
  const state = EditorState.create({ doc, extensions: noteLanguage });
  ensureSyntaxTree(state, doc.length, 1000);
  return Array.from(
    { length: state.doc.lines },
    (_, index) => readLook(state, state.doc.line(index + 1)).kind,
  );
}

describe('what the editor draws by itself', () => {
  it('covers headings, lists, tasks and quotes', () => {
    expect(split('## Title')).toEqual(['## |Title']);
    expect(split('- a\n  - b\n    c')).toEqual(['- |a', '  - |b', '    |c']);
    expect(split('- [ ] a\n\n12. b')).toEqual(['- [ ] |a', '|', '12. |b']);
    expect(split('> a\n> - b\n> > c')).toEqual(['> |a', '> - |b', '> > |c']);
    expect(split('- # Title')).toEqual(['- # |Title']);
  });

  it('leaves text alone that only looks like a mark', () => {
    expect(split('#tag')).toEqual(['|#tag']);
    expect(split('-dash')).toEqual(['|-dash']);
    expect(split('a - b')).toEqual(['|a - b']);
    expect(split('---')).toEqual(['|---']);
    expect(split('```\n- code\n# code\n```')).toEqual(['|```', '|- code', '|# code', '|```']);
  });

  it('draws items before there is any text in them', () => {
    const depths = (doc: string) => {
      const state = EditorState.create({ doc, extensions: noteLanguage });
      const lines = Array.from({ length: state.doc.lines }, (_, index) => index + 1);
      return lines.map((number) => {
        const { depth, heading } = readLook(state, state.doc.line(number));
        return heading ? 'heading' : depth;
      });
    };
    expect(depths('- a\n  - ')).toEqual([1, 2]);
    expect(depths('1. a\n   1. ')).toEqual([1, 2]);
    // By the book, the dash would turn the text above into a heading.
    expect(depths('text\n-')).toEqual([0, 1]);
    expect(depths('text\n- ')).toEqual([0, 1]);
    expect(depths('text\n1. ')).toEqual([0, 1]);
    expect(depths('text\n--')).toEqual(['heading', 'heading']);
  });

  it('only takes away as much indentation as the item has', () => {
    expect(split('- a\n\n      deep')).toEqual(['- |a', '|', '  |    deep']);
    expect(split('- a\nlazy')).toEqual(['- |a', '|lazy']);
  });

  it('knows what kind of line it is', () => {
    expect(kinds('```js\nx\n```\ntext')).toEqual(['code-open', 'code', 'code-close', 'text']);
    expect(kinds('```js\nx')).toEqual(['code-open', 'code']);
    expect(kinds('1. ```\n   x\n   ```')).toEqual(['code-open', 'code', 'code-close']);
    expect(kinds('---\ntitle: x\n---\ntext')).toEqual([
      'front-matter',
      'front-matter',
      'front-matter',
      'text',
    ]);
    expect(kinds('| a |\n| - |\n| b |')).toEqual(['table', 'table', 'table']);
    expect(kinds('<div>\nx\n</div>')).toEqual(['html', 'html', 'html']);
    expect(kinds('[a]: https://example.com')).toEqual(['reference']);
  });
});
