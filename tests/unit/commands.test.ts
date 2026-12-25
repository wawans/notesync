import { deleteMarkupBackward } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { codeInPlace, enterInCode, indentCode, toggleCodeBlock } from '@/editor/code.ts';
import {
  activeFormats,
  clearBlock,
  insertImage,
  insertLink,
  insertRule,
  insertTable,
  toggleBlock,
  toggleInline,
} from '@/editor/format.ts';
import { noteLanguage } from '@/editor/language.ts';
import { enterInList as enter, moveItems, toggleTasks } from '@/editor/lists.ts';

/** "¦" is the cursor. A selection goes from "‹" to "›". */
function read(marked: string): EditorState {
  const doc = marked.replace(/[¦‹›]/g, '');
  const cursor = marked.indexOf('¦');
  const from = marked.indexOf('‹');
  const selection =
    from >= 0
      ? EditorSelection.range(from, marked.indexOf('›') - 1)
      : EditorSelection.cursor(Math.max(0, cursor));
  const state = EditorState.create({
    doc,
    selection: EditorSelection.create([selection]),
    extensions: [noteLanguage, codeInPlace],
  });
  ensureSyntaxTree(state, doc.length, 1000);
  return state;
}

function write(state: EditorState): string {
  const { from, to, empty } = state.selection.main;
  const doc = state.doc.toString();
  if (empty) return `${doc.slice(0, from)}¦${doc.slice(from)}`;
  return `${doc.slice(0, from)}‹${doc.slice(from, to)}›${doc.slice(to)}`;
}

function run(marked: string, ...commands: StateCommand[]): string {
  let state = read(marked);
  for (const command of commands) {
    command({
      state,
      dispatch: (transaction) => {
        state = transaction.state;
        ensureSyntaxTree(state, state.doc.length, 1000);
      },
    });
  }
  return write(state);
}

const bold = toggleInline('bold');
const italic = toggleInline('italic');
const code = toggleInline('code');

describe('bold, italic and code', () => {
  it.each([
    ['wraps the selection', 'a ‹word› b', 'a **‹word›** b'],
    ['leaves spaces outside', 'a‹ word ›b', 'a‹ **word** ›b'],
    ['wraps the word around the cursor', 'one w¦ord two', 'one **w¦ord** two'],
    ['opens a pair next to a word', 'one¦', 'one**¦**'],
    ['closes an empty pair again', 'one **¦**', 'one ¦'],
    ['steps out at the end', '**bold¦** x', '**bold**¦ x'],
    ['removes marks around the cursor', '**bo¦ld** x', 'bo¦ld x'],
    ['removes marks around the selection', '**‹bold›** x', '‹bold› x'],
    ['removes marks inside the selection', '‹**bold**› x', '‹bold› x'],
    ['swallows partly bold text', '‹a **b** c›', '**‹a b c›**'],
    ['treats every line on its own', '- ‹one\n- two›', '- **‹one**\n- **two›**'],
  ])('%s', (_name, before, after) => {
    expect(run(before, bold)).toBe(after);
  });

  it('is its own opposite', () => {
    expect(run('a ‹word› b', bold, bold)).toBe('a ‹word› b');
    expect(run('‹- one\n- two›', bold, bold)).toBe('‹- one\n- two›');
    expect(run('a ‹word› b', code, code)).toBe('a ‹word› b');
  });

  it('combines bold and italic without mixing up their marks', () => {
    expect(run('‹word›', bold, italic)).toBe('***‹word›***');
    expect(run('***‹word›***', bold)).toBe('*‹word›*');
    expect(run('***‹word›***', italic)).toBe('**‹word›**');
    expect(run('**¦**', italic)).toBe('***¦***');
  });
});

describe('links and images', () => {
  it.each([
    ['uses the selection as text', 'see ‹this›', 'see [this](‹https://›)'],
    ['uses a selected address', '‹https://a.b/c›', '[‹link text›](https://a.b/c)'],
    ['has something to type over', '¦', '[‹link text›](https://)'],
    ['selects the address of a link', '[a](https://¦a.b)', '[a](‹https://a.b›)'],
  ])('%s', (_name, before, after) => {
    expect(run(before, insertLink)).toBe(after);
  });

  it('inserts images', () => {
    expect(run('‹cat›', insertImage)).toBe('![cat](‹https://›)');
    expect(run('‹https://a.b/c.png›', insertImage)).toBe('![¦](https://a.b/c.png)');
  });
});

describe('headings, lists and quotes', () => {
  it.each([
    ['h2', 'te¦xt', '## te¦xt'],
    ['h2', '## te¦xt', 'te¦xt'],
    ['h1', '### te¦xt', '# te¦xt'],
    ['h1', '- te¦xt', '# te¦xt'],
    ['h3', '> te¦xt', '> ### te¦xt'],
    ['bullet', '¦', '- ¦'],
    ['bullet', '‹a\n\nb›', '- ‹a\n\n- b›'],
    ['bullet', '- [x] te¦xt', '- te¦xt'],
    ['bullet', '  1. te¦xt', '  - te¦xt'],
    ['ordered', '‹a\nb\nc›', '1. ‹a\n2. b\n3. c›'],
    ['ordered', '- ‹a\n  - b\n  - c\n- d›', '1. ‹a\n   1. b\n   2. c\n2. d›'],
    ['ordered', '1. a\n2. b\n- ¦c', '1. a\n2. b\n3. ¦c'],
    ['task', '- te¦xt', '- [ ] te¦xt'],
    ['task', '- [x] te¦xt', 'te¦xt'],
    ['quote', '‹a\n\nb›', '> ‹a\n>\n> b›'],
    ['quote', '> ‹a\n>\n> b›', '‹a\n\nb›'],
  ] as const)('%s turns %j into %j', (format, before, after) => {
    expect(run(before, toggleBlock(format))).toBe(after);
  });

  it('keeps what is inside of an item inside of it', () => {
    const doc = '- ‹a\n\n  more\n\n  ```\n  - code\n  ```\n- b›';
    const numbered = '1. ‹a\n\n   more\n\n   ```\n   - code\n   ```\n2. b›';
    expect(run(doc, toggleBlock('ordered'))).toBe(numbered);
    expect(run(numbered, toggleBlock('bullet'))).toBe(doc);
    // Left where it was, the last item would turn into a code block.
    expect(run('- a\n  - ¦b\n    - c', toggleBlock('h2'))).toBe('- a\n## ¦b\n- c');
  });

  it('does not let the lines around it become part of a list', () => {
    expect(run('milk\n¦eggs\nthen go home', toggleBlock('bullet'))).toBe(
      'milk\n- ¦eggs\n\nthen go home',
    );
    expect(run('- a\n- ¦b', toggleBlock('bullet'))).toBe('- a\n\n¦b');
    expect(run('1. a\n2. ¦b\n3. c', toggleBlock('ordered'))).toBe('1. a\n\n¦b\n\n2. c');
    expect(run('- a\n- ¦', toggleBlock('bullet'))).toBe('- a\n\n¦');
  });

  it('clears any of them', () => {
    expect(run('‹# a\n- b\n1. [x] c›', clearBlock)).toBe('‹a\nb\nc›');
  });

  it('does not take a rule for a list', () => {
    expect(run('- - -¦', toggleBlock('bullet'))).toBe('- - - -¦');
  });
});

describe('blocks', () => {
  it('go below a table, not in the middle of it', () => {
    const table = (row: string) => `| a |\n|---|\n| ${row} |\n| c |`;
    expect(run(table('b¦'), insertRule)).toBe(`${table('b')}\n\n---\n\n¦`);
    expect(run(table('b¦'), toggleCodeBlock)).toBe(`${table('b')}\n\n\`\`\`\n¦\n\`\`\``);
  });

  it('get lines of their own', () => {
    expect(run('text¦\nmore', insertRule)).toBe('text\n\n---\n\n¦\n\nmore');
    expect(run('¦', insertTable)).toMatch(/^\| ‹Column 1› \|/);
    expect(run('text¦', toggleCodeBlock)).toBe('text\n\n```\n¦\n```');
  });
});

describe('code blocks', () => {
  it.each([
    ['below text', 'a¦\nb', 'a\n\n```\n¦\n```\n\nb'],
    ['on an empty line', 'a\n¦\nb', 'a\n\n```\n¦\n```\n\nb'],
    ['in a list item', '1. a¦\n2. b', '1. a\n   ```\n   ¦\n   ```\n2. b'],
    ['in a task', '- [ ] a¦', '- [ ] a\n  ```\n  ¦\n  ```'],
    ['on an empty line of an item', '- a\n  ¦', '- a\n  ```\n  ¦\n  ```'],
    ['in further text of an item', '- a\nb¦', '- a\nb\n  ```\n  ¦\n  ```'],
    ['in an item without text', '- a\n- ¦', '- a\n- ```\n  ¦\n  ```'],
    ['below a list', '- a\n\n¦', '- a\n\n```\n¦\n```'],
    ['in a quote', '> a¦\n> b', '> a\n>\n> ```\n> ¦\n> ```\n>\n> b'],
  ])('start %s', (_name, before, after) => {
    expect(run(before, toggleCodeBlock)).toBe(after);
  });

  it.each([
    ['lines', '‹a\n\nb›', '```\n‹a\n\nb›\n```'],
    ['the text of an item', '1. ‹a›\n2. b', '1. ```\n   ‹a›\n   ```\n2. b'],
    ['all text of an item', '- ‹a\n  b›', '- ```\n  ‹a\n  b›\n  ```'],
    ['more text of an item', '- a\n\n  ‹b›', '- a\n\n  ```\n  ‹b›\n  ```'],
    ['whole items', '- a\n  - ‹b\n  - c›', '- a\n  ```\n  - ‹b\n  - c›\n  ```'],
    ['quoted text', '> ‹a\n> b›', '> ```\n> ‹a\n> b›\n> ```'],
  ])('hold %s, and let go of it', (_name, before, after) => {
    expect(run(before, toggleCodeBlock)).toBe(after);
    expect(run(after, toggleCodeBlock)).toBe(before);
  });

  it('hold quotes and tasks with their marks if they are not alone', () => {
    expect(run('‹a\n> b›', toggleCodeBlock)).toBe('```\n‹a\n> b›\n```');
    expect(run('- [ ] ‹a›', toggleCodeBlock)).toBe('```\n- [ ] ‹a›\n```');
  });

  it('hold other code blocks', () => {
    const block = '```\na\n```';
    expect(run(`‹${block}\nb›`, toggleCodeBlock)).toBe(`\`\`\`\`\n‹${block}\nb›\n\`\`\`\``);
    expect(run(`‹${block}\nb›`, toggleCodeBlock, toggleCodeBlock)).toBe(`‹${block}\nb›`);
  });

  it('end without a closing line, or without a line of code', () => {
    expect(run('```js\n¦a\nb\n```\nc', toggleCodeBlock)).toBe('¦a\nb\nc');
    expect(run('```\n¦never closed', toggleCodeBlock)).toBe('¦never closed');
    expect(run('- ```¦\n  ```\n- b', toggleCodeBlock)).toBe('- ¦\n- b');
    expect(run('- ```¦', toggleCodeBlock)).toBe('- ¦');
  });
});

describe('moving list items', () => {
  const inward = moveItems(1);
  const outward = moveItems(-1);

  it.each([
    ['below a bullet', '- a\n- ¦b', '- a\n  - ¦b'],
    ['below a number', '1. a\n2. ¦b\n3. c', '1. a\n   1. ¦b\n2. c'],
    ['below a wide number', '10. a\n11. ¦b', '10. a\n    1. ¦b'],
    ['next to an existing child', '- a\n  - b\n- ¦c', '- a\n  - b\n  - ¦c'],
    ['next to a numbered child', '1. a\n   1. b\n2. ¦c', '1. a\n   1. b\n   2. ¦c'],
    [
      'with everything below it',
      '- a\n- ¦b\n  - c\n\n    text\n- d',
      '- a\n  - ¦b\n    - c\n\n      text\n- d',
    ],
    ['several at once', '- a\n- ‹b\n- c›', '- a\n  - ‹b\n  - c›'],
    ['inside a quote', '> - a\n> - ¦b', '> - a\n>   - ¦b'],
    ['with a checkbox', '- [ ] a\n- [ ] ¦b', '- [ ] a\n  - [ ] ¦b'],
    ['below a marker with more space', '-   a\n-   ¦b', '-   a\n    -   ¦b'],
    ['below text without indentation', '- a\nmore\n- ¦b', '- a\nmore\n  - ¦b'],
    ['into a list of another kind', '- a\n  1. b\n- ¦c', '- a\n  1. b\n  2. ¦c'],
    [
      'without counting in code',
      '- a\n- ¦b\n  ```\n  2. x\n  4. y\n  ```',
      '- a\n  - ¦b\n    ```\n    2. x\n    4. y\n    ```',
    ],
  ])('in: %s', (_name, before, after) => {
    expect(run(before, inward)).toBe(after);
  });

  it.each([
    ['one level', '- a\n  - ¦b', '- a\n- ¦b'],
    ['with everything below it', '- a\n  - ¦b\n    - c', '- a\n- ¦b\n  - c'],
    ['continues the numbers', '1. a\n   1. ¦b\n2. c', '1. a\n2. ¦b\n3. c'],
    ['keeps every number at 1', '1. a\n1. b\n   1. ¦c\n1. d', '1. a\n1. b\n1. ¦c\n1. d'],
    ['from the middle', '- a\n  - b\n    - ¦c', '- a\n  - b\n  - ¦c'],
    ['into a list of another kind', '1. a\n   - ¦b\n2. c', '1. a\n2. ¦b\n3. c'],
    ['with its checkbox', '1. a\n   - [x] ¦b', '1. a\n2. [x] ¦b'],
  ])('out: %s', (_name, before, after) => {
    expect(run(before, outward)).toBe(after);
  });

  it('stops where there is nowhere to go', () => {
    expect(run('- ¦a', inward)).toBe('- ¦a');
    expect(run('- a\n  - ¦b', inward)).toBe('- a\n  - ¦b');
    expect(run('- ¦a', outward)).toBe('- ¦a');
  });

  it('leaves lists alone where every item has the number 1', () => {
    expect(run('1. a\n1. b\n1. c\n1. ¦d', inward)).toBe('1. a\n1. b\n1. c\n   1. ¦d');
  });

  it('is not responsible for other text', () => {
    const state = read('te¦xt');
    expect(inward({ state, dispatch: () => {} })).toBe(false);
  });
});

describe('typing in lists', () => {
  it('goes on with the next item', () => {
    expect(run('- a¦', enter)).toBe('- a\n- ¦');
    expect(run('1. a¦\n2. b', enter)).toBe('1. a\n2. ¦\n3. b');
    expect(run('- [x] a¦', enter)).toBe('- [x] a\n- [ ] ¦');
    expect(run('> a¦', enter)).toBe('> a\n> ¦');
    expect(run('-    a¦', enter)).toBe('-    a\n-    ¦');
    expect(run('- ¦a', enter)).toBe('- \n- ¦a');
  });

  it('counts on, and makes room when a number gets longer', () => {
    expect(run('9. a¦\n   - b\n10. c', enter)).toBe('9. a\n10. ¦\n    - b\n11. c');
    expect(run('01. a¦\n02. b', enter)).toBe('01. a\n02. ¦\n03. b');
    expect(run('1. a¦\n1. b', enter)).toBe('1. a\n1. ¦\n1. b');
  });

  it('only counts if there is a new item, and leaves gaps alone', () => {
    expect(run('1. a\n   more¦\n2. b', enter)).toBe('1. a\n   more\n   ¦\n2. b');
    expect(run('1990. a\n1995. b¦\n2000. c', enter)).toBe('1990. a\n1995. b\n1996. ¦\n2000. c');
  });

  it('ends the list on an empty item, apart from the text that follows', () => {
    expect(run('- a¦', enter, enter)).toBe('- a\n\n¦');
    expect(run('- [ ] a¦\n\nb', enter, enter)).toBe('- [ ] a\n\n¦\n\nb');
    expect(run('- a\n- ¦\n- b', enter)).toBe('- a\n\n¦\n\n- b');
    expect(run('- a\n  - ¦', enter)).toBe('- a\n- ¦');
    expect(run('1. a\n   - ¦', enter)).toBe('1. a\n2. ¦');
    expect(run('1. a\n2. ¦\n3. b', enter)).toBe('1. a\n\n¦\n\n2. b');
    expect(run('- a\n  ¦\n- b', enter)).toBe('- a\n\n¦\n\n- b');
    expect(run('text\n\n- ¦', enter)).toBe('text\n\n¦');
  });

  it('ends a quote after two empty lines', () => {
    expect(run('> a¦', enter, enter)).toBe('> a\n>\n> ¦');
    expect(run('> a¦', enter, enter, enter)).toBe('> a\n\n¦');
    expect(run('> - a¦', enter, enter, enter, enter)).toBe('> - a\n\n¦');
  });

  it('removes the marker with backspace', () => {
    expect(run('- ¦a', deleteMarkupBackward)).toMatch(/^ *¦a$/);
  });

  it('checks off tasks', () => {
    expect(run('- [ ] ¦a', toggleTasks)).toBe('- [x] ¦a');
    expect(run('‹- [ ] a\n- [x] b›', toggleTasks)).toBe('‹- [x] a\n- [x] b›');
    expect(run('‹- [x] a\n- [x] b›', toggleTasks)).toBe('‹- [ ] a\n- [ ] b›');
  });
});

describe('Enter in a code block', () => {
  it.each([
    ['as far in as the line above', '```\n  a¦\n```', '```\n  a\n  ¦\n```'],
    ['in a list item', '- a\n  ```\n  b¦\n  ```', '- a\n  ```\n  b\n  ¦\n  ```'],
    ['on an empty line', '- a\n  ```\n  ¦\n  ```', '- a\n  ```\n  \n  ¦\n  ```'],
    ['on a line without spaces', '- a\n  ```\n¦\n  ```', '- a\n  ```\n\n  ¦\n  ```'],
    ['on a dash that is code', '- a\n  ```\n  - ¦\n  ```', '- a\n  ```\n  - \n  ¦\n  ```'],
    ['right behind a bullet', '- ```js¦', '- ```js\n  ¦'],
    ['right behind a number', '> 10. ```¦', '> 10. ```\n>     ¦'],
    ['in a quote', '> ```\n>   a¦b\n> ```', '> ```\n>   a\n>   ¦b\n> ```'],
    ['in front of the quote mark', '> ```\n¦> a\n> ```', '> ```\n> \n> ¦a\n> ```'],
    ['behind the end', '> ```\n> a\n> ```¦', '> ```\n> a\n> ```\n> ¦'],
    ['next to a quote mark that is code', '```\n> a¦\n```', '```\n> a\n¦\n```'],
    ['with indented code', '- a\n\n      b¦', '- a\n\n      b\n      ¦'],
  ])('%s', (_name, before, after) => {
    expect(run(before, enterInCode)).toBe(after);
  });

  it('is not responsible for other text', () => {
    const state = read('- `a¦`');
    expect(enterInCode({ state, dispatch: () => {} })).toBe(false);
  });
});

describe('code inside of lists and quotes', () => {
  const type =
    (text: string, userEvent = 'input.type'): StateCommand =>
    ({ state, dispatch }) => {
      dispatch(state.update(state.replaceSelection(text), { userEvent }));
      return true;
    };
  const paste =
    (text: string): StateCommand =>
    (target) => {
      const filters = target.state.facet(EditorView.clipboardInputFilter);
      const input = filters.reduce((before, filter) => filter(before, target.state), text);
      return type(input, 'input.paste')(target);
    };
  const copy = (marked: string) => {
    const state = read(marked);
    const { from, to } = state.selection.main;
    return state
      .facet(EditorView.clipboardOutputFilter)
      .reduce((text, filter) => filter(text, state), state.sliceDoc(from, to));
  };

  it('stays there when it is pasted', () => {
    const lines = 'b\r\n  c\r\n\r\nd';
    expect(run('1. a\n   ```\n   ¦\n   ```', paste(lines))).toBe(
      '1. a\n   ```\n   b\n     c\n\n   d¦\n   ```',
    );
    expect(run('> ```\n> ¦\n> ```', paste(lines))).toBe('> ```\n> b\n>   c\n>\n> d¦\n> ```');
    expect(run('- ```\n  ¦\n  ```', paste('a\n'))).toBe('- ```\n  a\n  ¦\n  ```');
    expect(run('```\n¦\n```', paste('a\nb'))).toBe('```\na\nb¦\n```');
    expect(run('- ¦', paste('a\nb'))).toBe('- a\nb¦');
  });

  it('is copied without what is in front of its lines', () => {
    expect(copy('- a\n  ```\n  ‹b\n    c\n\n  d›\n  ```')).toBe('b\n  c\n\nd');
    expect(copy('> ```\n> b‹b\n> c\n> ›d\n> ```')).toBe('b\nc\n');
    expect(copy('1. ‹```\n   a\n   ```›')).toBe('```\na\n```');
    expect(copy('```\n‹a\n  b›\n```')).toBe('a\n  b');
    expect(copy('- ‹a\n  b›')).toBe('a\n  b');
  });

  it('gets back the space that an empty line has lost', () => {
    expect(run('- a\n  ```\n¦\n  ```', type('b'))).toBe('- a\n  ```\n  b¦\n  ```');
    expect(run('- a\n  ```\n¦\n  ```', paste('b\nc'))).toBe('- a\n  ```\n  b\n  c¦\n  ```');
    expect(run('- a\n  ```\n¦\n  ```', type('か', 'input.type.compose'))).toBe(
      '- a\n  ```\nか¦\n  ```',
    );
    expect(run('- a\n\n¦', type('b'))).toBe('- a\n\nb¦');
    expect(run('```\n¦\n```', type('b'))).toBe('```\nb¦\n```');
  });

  it.each([
    ['in', '- a\n  ```\n  ‹b\n\n  c›\n  ```', '- a\n  ```\n    ‹b\n\n    c›\n  ```', 1],
    ['in, behind the quote marks', '> ```\n> ‹a\n> b›\n> ```', '> ```\n>   ‹a\n>   b›\n> ```', 1],
    ['in, without the fences', '- ‹```\n  a\n  ```›', '- ‹```\n    a\n  ```›', 1],
    ['out', '- a\n  ```\n     ¦b\n  ```', '- a\n  ```\n   ¦b\n  ```', -1],
    ['out, but not out of the item', '- a\n  ```\n  ¦b\n  ```', '- a\n  ```\n  ¦b\n  ```', -1],
  ] as const)('moves %s', (_name, before, after, direction) => {
    expect(run(before, indentCode(direction))).toBe(after);
  });

  it('gets a tab at the cursor, and leaves other text to other commands', () => {
    expect(run('```\na¦\n```', indentCode(1))).toBe('```\na\t¦\n```');
    const state = read('- a¦');
    expect(indentCode(1)({ state, dispatch: () => {} })).toBe(false);
  });
});

describe('toolbar state', () => {
  const active = (marked: string) => [...activeFormats(read(marked))].sort();

  it('follows the cursor', () => {
    expect(active('**a *b¦* c**')).toEqual(['bold', 'italic']);
    expect(active('> - [ ] [a¦](https://a.b)')).toEqual(['link', 'quote', 'task']);
    expect(active('## a¦')).toEqual(['h2']);
    expect(active('```\n- a¦\n```')).toEqual(['codeblock']);
    expect(active('pla¦in [note]')).toEqual([]);
  });
});
