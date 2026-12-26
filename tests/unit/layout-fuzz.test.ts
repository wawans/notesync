import MarkdownIt from 'markdown-it';
import footnote from 'markdown-it-footnote';
import { expect, test } from 'vitest';
import { keepLayout } from '../../src/sync/layout.ts';
import { googleDocsFile } from '../support/google-docs.ts';
import { type Random, randomizer } from '../support/random.ts';

test('shows the same as Google Docs, whatever was changed there', { timeout: 30_000 }, () => {
  const before = googleDocsFile('typed-word.md');
  const page = new MarkdownIt({ html: true, linkify: true }).use(footnote);
  /** What a reader sees. Docs shows line breaks inside a paragraph as spaces. */
  const visible = (text: string) =>
    page
      .render(text)
      .replace(/<(?!img)[^>]*>|&nbsp;|[{}\u00a0]/g, ' ')
      .replace(/\s+/g, '');
  const random = randomizer(11);
  let restored = 0;
  for (let run = 0; run < 300; run++) {
    const blocks = googleDocsFile('typed-word.docs.md').split('\n\n');
    for (let edits = random.int(1, 4); edits > 0; edits--) {
      const at = random.int(0, blocks.length - 1);
      const block = blocks[at] ?? '';
      const spaces = [...block.matchAll(/(?<=\p{L}) (?=\p{L})/gu)].map(({ index }) => index);
      const space = spaces.length > 0 ? random.pick(spaces) : null;
      const change = random.int(1, 5);
      if (change === 1) blocks.splice(at, 0, `New paragraph ${run}`);
      else if (change === 2) blocks.splice(at, 1);
      else if (change === 3) blocks.push(...blocks.splice(at, 1));
      else if (space !== null && change === 4) {
        blocks[at] = `${block.slice(0, space)} new${run}${block.slice(space)}`;
      } else if (space !== null) {
        blocks[at] = block.slice(0, space) + block.slice(space).replace(/^ \p{L}+/u, '');
      }
    }
    const after = blocks.join('\n\n');
    const kept = keepLayout(before, after);
    expect(visible(kept), `run ${run}`).toBe(visible(after));
    if (kept !== after) restored++;
  }
  expect(restored).toBe(300);
});

interface Item {
  text: string;
  code: string | null;
  table: string | null;
  list: List | null;
}

interface List {
  marker: string;
  /** The first number, if it has any. */
  start: number | null;
  isLoose: boolean;
  items: Item[];
}

const writeTable = (cell: string): string[] => ['| head |', '| :---- |', `| ${cell} |`];

/** `indent` is what goes in front of everything in an item. Without it, that is as wide as the marker. */
function write(list: List, indent: string, margin = ''): string {
  const items = list.items.map(({ text, code, table, list: inner }, i) => {
    const marker = `${list.start === null ? '' : list.start + i}${list.marker} `;
    const inside = margin + (indent || ' '.repeat(marker.length));
    const lines = [margin + marker + text];
    if (code) lines.push('', `${inside}\`\`\`yaml`, inside + code, `${inside}\`\`\``);
    if (table) lines.push('', ...writeTable(table).map((line) => inside + line));
    if (inner) lines.push(write(inner, indent, inside));
    return lines.join('\n');
  });
  return items.join(list.isLoose ? '\n\n' : '\n');
}

/** The same in the layout of Docs, which takes code and tables out of the list. */
function writeInDocs(list: List, margin = ''): string {
  const items = list.items.map(({ text, code, table, list: inner }, i) => {
    const marker = `${list.start === null ? '' : list.start + i}${list.marker} `;
    const inside = margin + ' '.repeat(marker.length);
    const lines = [`${margin + marker + text}  `];
    if (code) lines.push('', '```', ` ${code}`, '```', '');
    if (table) lines.push('', ...writeTable(table), '');
    if (inner) lines.push(writeInDocs(inner, inside));
    return lines.join('\n') + (list.isLoose ? `\n${inside}` : '');
  });
  return items.join('\n');
}

let count = 0;
const newItem = (): Item => ({ text: `word${count++}`, code: null, table: null, list: null });

function randomList(random: Random, depth = 1): List {
  // Right below a line of text, only a list that starts with 1 is one.
  const start = random.pick(depth === 1 ? [null, 1, 3, 8] : [null, null, 1]);
  return {
    marker: start === null ? random.pick(['-', '*', '+']) : random.pick(['.', ')']),
    start,
    isLoose: random.chance(0.3),
    items: Array.from({ length: random.int(2, 4) }, () => ({
      ...newItem(),
      code: random.chance(0.2) ? `code${count++}: 1` : null,
      table: random.chance(0.1) ? `cell${count++}` : null,
      list: depth < 3 && random.chance(0.4) ? randomList(random, depth + 1) : null,
    })),
  };
}

const listsIn = (list: List): List[] => [
  list,
  ...list.items.flatMap((item) => (item.list ? listsIn(item.list) : [])),
];

test('takes over a change in a list as if it was made here', () => {
  for (let run = 0; run < 1500; run++) {
    const random = randomizer(run);
    const indent = random.pick(['', '', '    ', '\t']);
    const list = randomList(random);
    const note = (text: string) => `Some\nlines\n\n${text}\n\nThe end`;
    const before = note(write(list, indent));

    const { items, start } = random.pick(listsIn(list));
    const at = random.int(0, items.length - 1);
    const item = items[at] as Item;
    const changes = ['nothing', 'new item', 'deleted item', 'text', 'code', 'table'];
    const change = random.pick(changes);
    if (change === 'new item') items.splice(at + random.int(0, 1), 0, newItem());
    // From 10 to 9, everything in the item would stay where it is.
    else if (change === 'deleted item' && start !== 8) items.splice(at, 1);
    else if (change === 'code' && item.code) item.code += '2';
    else if (change === 'table' && item.table) item.table += ' and more';
    else if (change !== 'nothing') item.text += ' and more';

    const after = note(writeInDocs(list)).replace('Some\nlines', 'Some lines');
    expect(keepLayout(before, after), `run ${run}, ${change}`).toBe(note(write(list, indent)));
  }
});

test('never fails, no matter what is in the note', () => {
  const pieces = [
    ...['- ', '* ', '1. ', '2) ', '10. ', '- - ', '1. - ', '- [ ] ', '- [x] a', '> ', '> - '],
    ...['\t', '  ', '    ', '\t- ', '   - ', '    1. ', '```', '```js', '    ```', '~~~'],
    ...['| a | b |', '|---|---|', '---', '===', '# h', '&nbsp;', '[^1]', '[^1]: note', '[x]: y'],
    ...['![][image1]', '[image1]: <data:,A>', '<div>', '-->', 'a  ', 'b\\', '\\#tag', '$$', '\r'],
    ...['word', 'two words', '**bold**', '[[link]]', '\u00a0', '😀', ''],
  ];
  for (let run = 0; run < 1500; run++) {
    const random = randomizer(run);
    const text = () =>
      Array.from({ length: random.int(0, 25) }, () => {
        return random.pick(pieces) + random.pick(['', ' ', '\n', '\n', '\n\n']);
      }).join('');
    const before = text();
    const lines = before.split('\n').filter(() => random.chance(0.9));
    lines.splice(random.int(0, lines.length), 0, text());
    expect(() => keepLayout(before, lines.join('\n')), `run ${run}`).not.toThrow();
  }
});
