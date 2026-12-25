import { ensureSyntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state';
import MarkdownIt from 'markdown-it';
import { describe, expect, it } from 'vitest';
import { codeInPlace, enterInCode } from '@/editor/code.ts';
import { clearBlock, toggleBlock } from '@/editor/format.ts';
import { noteLanguage } from '@/editor/language.ts';
import { enterInList, moveItems } from '@/editor/lists.ts';

/** Always the same numbers for the same seed, so that a failure can be repeated. */
function randomizer(seed: number) {
  let state = seed + 1;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  return {
    chance: (share: number) => next() < share,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)] as T,
  };
}

type Random = ReturnType<typeof randomizer>;

/** A list as people write it: nested, numbered from anywhere, wrapped, with text and code inside. */
function writeList(random: Random, count: { value: number }, indent: string, depth: number) {
  const lines: string[] = [];
  const isOrdered = random.chance(0.5);
  const isTask = random.chance(0.2);
  const spaces = random.chance(0.15) ? ' '.repeat(random.int(2, 4)) : ' ';
  const isLoose = random.chance(0.15);
  let number = random.pick([1, 1, 1, 1, 7, 98]);
  // Right below text, only a list that starts with 1 is taken for a list.
  if (depth > 1 && isOrdered && number !== 1) lines.push('');
  for (let left = random.int(1, 5); left > 0; left--) {
    const marker = isOrdered ? `${number++}.` : '-';
    const inside = indent + ' '.repeat(marker.length + spaces.length);
    const id = count.value++;
    lines.push(`${indent}${marker}${spaces}${isTask ? '[ ] ' : ''}item${id}`);
    if (random.chance(0.1)) lines.push(`${inside}wrapped${id}`);
    if (random.chance(0.05)) lines.push(`${indent && inside}lazy${id}`);
    if (random.chance(0.1)) lines.push('', `${inside}text${id}`);
    if (random.chance(0.05)) {
      const code = ['```', `5. code${id}`, '', '- ', '```'];
      lines.push('', ...code.map((line) => line && inside + line));
    }
    if (depth < 4 && random.chance(0.4)) {
      if (isLoose) lines.push('');
      const more = spaces === ' ' && random.chance(0.2) ? ' '.repeat(random.int(1, 2)) : '';
      lines.push(...writeList(random, count, inside + more, depth + 1));
    }
    if (isLoose && left > 1) lines.push('');
  }
  return lines;
}

interface Place {
  kind: 'item' | 'text' | 'heading' | 'code';
  /** The items around it, from the outside to the inside. */
  path: string;
  /** What the reader sees in front of an item. */
  number: number | null;
}

const md = new MarkdownIt({ html: true });

/** Where every word ends up in the preview. */
function places(text: string): Map<string, Place> {
  const found = new Map<string, Place>();
  const items: { name: string | null; number: number | null }[] = [];
  const lists: (number | null)[] = [];
  let isHeading = false;
  for (const token of md.parse(text, {})) {
    if (token.type === 'ordered_list_open') lists.push(Number(token.attrGet('start') ?? 1));
    if (token.type === 'bullet_list_open') lists.push(null);
    if (token.type.endsWith('_list_close')) lists.pop();
    if (token.type === 'list_item_open') {
      const number = lists.at(-1) ?? null;
      items.push({ name: null, number });
      if (number !== null) lists[lists.length - 1] = number + 1;
    }
    if (token.type === 'list_item_close') items.pop();
    if (token.type === 'heading_open') isHeading = true;
    if (token.type === 'heading_close') isHeading = false;
    if (!['inline', 'fence', 'code_block'].includes(token.type)) continue;
    for (const word of token.content.match(/[a-z]+\d+\w*/g) ?? []) {
      const item = items.at(-1);
      const isFirst = item && item.name === null;
      if (isFirst) item.name = word;
      const around = isFirst ? items.slice(0, -1) : items;
      let kind: Place['kind'] = isFirst ? 'item' : 'text';
      if (token.type !== 'inline') kind = 'code';
      else if (isHeading) kind = 'heading';
      const path = around.map(({ name }) => name).join('/');
      found.set(word, { kind, path, number: isFirst ? item.number : null });
    }
  }
  return found;
}

function run(doc: string, from: number, to: number, command: StateCommand): EditorState {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.range(from, to),
    extensions: [noteLanguage, codeInPlace],
  });
  // The state only takes over what has been parsed when it is updated.
  ensureSyntaxTree(state, doc.length, 1000);
  state = state.update({}).state;
  command({
    state,
    dispatch: (transaction) => {
      state = transaction.state;
    },
  });
  return state;
}

/** The numbers in the text, by the word behind them. */
const written = (text: string) =>
  new Map(
    [...text.matchAll(/^[>\s]*(\d+)\. +(?:\[.\] )?([a-z]+\d+)/gm)].map(([, number, word]) => [
      word ?? '',
      Number(number),
    ]),
  );

interface Case {
  random: Random;
  doc: string;
  before: Map<string, Place>;
  /** Names of all items, in order. */
  names: string[];
  end: (name: string) => number;
}

const tabs = (spaces: string) => '\t'.repeat(spaces.length / 4);

const FIRST_SEED = Number(process.env.SEED ?? 0);
const CASES = Number(process.env.CASES ?? 300);

function eachCase(check: (test: Case) => void) {
  for (let seed = FIRST_SEED; seed < FIRST_SEED + CASES; seed++) {
    const random = randomizer(seed);
    let lines = writeList(random, { value: 1 }, '', 1);
    if (random.chance(0.3)) lines.unshift('text0', '');
    if (random.chance(0.3)) lines.push('', 'text9999');
    const style = random.int(0, 9);
    if (style === 0) lines = lines.map((line) => line.replace(/^(?: {4})+/, tabs));
    if (style === 1) lines = lines.map((line) => (line ? `> ${line}` : '>'));
    const doc = lines.join('\n');
    const before = places(doc);
    const names = [...before].filter(([, { kind }]) => kind === 'item').map(([name]) => name);
    const end = (name: string) => doc.search(new RegExp(`${name}\\b`)) + name.length;
    try {
      check({ random, doc, before, names, end });
    } catch (error) {
      if (error instanceof Error) error.message = `Seed ${seed}\n${doc}\n\n${error.message}`;
      throw error;
    }
  }
}

const paths = (all: Map<string, Place>) =>
  Object.fromEntries([...all].map(([name, { path }]) => [name, path]));

describe('any list', () => {
  it('keeps its structure when its items get other markers', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const first = random.int(0, names.length - 1);
      const last = random.int(first, names.length - 1);
      const [from, to] = [end(names[first] ?? ''), end(names[last] ?? '')];
      const format = random.pick(['bullet', 'ordered', 'task'] as const);
      const state = run(doc, from, to, toggleBlock(format));
      const text = state.doc.toString();
      const marker = {
        bullet: /^[>\s]*- +(?!\[)/,
        ordered: /^[>\s]*\d+\. +(?!\[)/,
        task: /^[>\s]*\S+ +\[ \]/,
      };
      const wasSet = names.slice(first, last + 1).every((name) => {
        return marker[format].test(doc.split('\n').find((line) => line.endsWith(name)) ?? '');
      });
      if (wasSet) return;
      const after = places(text);
      expect(paths(after), text).toEqual(paths(before));
      expect([...after].map(([, { kind }]) => kind)).toEqual(
        [...before].map(([, { kind }]) => kind),
      );
      for (const [name, number] of written(text)) {
        if (after.get(name)?.kind === 'item')
          expect(`${name} ${number}`, text).toBe(`${name} ${after.get(name)?.number}`);
      }
    });
  });

  /** Replaces the end of a path, for everything inside of an item that has moved. */
  const moved = (path: string, from: string, to: string) =>
    path === from || path.startsWith(`${from}/`) ? to + path.slice(from.length) : path;
  const join = (...names: string[]) => names.filter(Boolean).join('/');

  it('moves an item inward with everything inside of it, and nothing else', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const name = random.pick(names);
      const { path = '' } = before.get(name) ?? {};
      const siblings = names.filter((other) => before.get(other)?.path === path);
      const previous = siblings[siblings.indexOf(name) - 1];
      const text = run(doc, end(name), end(name), moveItems(1)).doc.toString();
      if (!previous) {
        expect(text).toBe(doc);
        return;
      }
      const expected = Object.fromEntries(
        [...before].map(([other, place]) => [
          other,
          other === name
            ? join(path, previous)
            : moved(place.path, join(path, name), join(path, previous, name)),
        ]),
      );
      expect(paths(places(text)), text).toEqual(expected);
    });
  });

  it('moves an item outward, where it takes in the items that followed it', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const name = random.pick(names);
      const { path = '' } = before.get(name) ?? {};
      const text = run(doc, end(name), end(name), moveItems(-1)).doc.toString();
      if (!path) {
        expect(text).toBe(doc);
        return;
      }
      const after = places(text);
      const outer = path.split('/').slice(0, -1).join('/');
      expect(after.get(name), text).toMatchObject({ kind: 'item', path: outer });
      for (const [other, place] of before) {
        const now = after.get(other);
        expect(now?.kind, `${other}\n${text}`).toBe(place.kind);
        if (other === name) continue;
        const isInside = moved(place.path, join(path, name), '#') !== place.path;
        const isBehind = place.path.startsWith(path) && names.indexOf(other) > names.indexOf(name);
        if (isInside) {
          expect(now?.path).toBe(moved(place.path, join(path, name), join(outer, name)));
        } else if (!isBehind && place.kind === 'item') {
          expect(now?.path, `${other}\n${text}`).toBe(place.path);
        }
      }
    });
  });

  it('starts another item without losing what is inside of the old one', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const name = random.pick(names);
      const { path = '' } = before.get(name) ?? {};
      const state = run(doc, end(name), end(name), enterInList);
      const { head } = state.selection.main;
      const text = `${state.doc.sliceString(0, head)}new0${state.doc.sliceString(head)}`;
      const after = places(text);
      expect(after.get('new0'), text).toMatchObject({ kind: 'item', path });
      for (const [other, place] of before) {
        const isInside = other !== name && moved(place.path, join(path, name), '#') !== place.path;
        const expected = isInside
          ? moved(place.path, join(path, name), join(path, 'new0'))
          : place.path;
        expect(after.get(other), `${other}\n${text}`).toMatchObject({
          kind: place.kind,
          path: expected,
        });
      }
      for (const [other, number] of written(text)) {
        if (after.get(other)?.kind === 'item') {
          expect(`${other} ${number}`, text).toBe(`${other} ${after.get(other)?.number}`);
        }
      }
    });
  });

  it('lets go of the items that become text or headings, and only of those', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const first = random.int(0, names.length - 1);
      const last = Math.min(names.length - 1, first + random.int(0, 2));
      const isHeading = random.chance(0.5);
      const command = isHeading ? toggleBlock('h2') : clearBlock;
      const [from, to] = [end(names[first] ?? ''), end(names[last] ?? '')];
      const words = doc.slice(from, to).match(/[a-z]+\d+/g) ?? [];
      const chosen = new Set([
        ...names.slice(first, last + 1),
        ...words.filter((word) => isHeading && before.get(word)?.kind === 'text'),
      ]);
      const text = run(doc, from, to, command).doc.toString();
      const after = places(text);
      for (const [name, { kind }] of before) {
        const place = after.get(name);
        if (!chosen.has(name)) expect(place?.kind, `${name}\n${text}`).toBe(kind);
        else {
          expect(place, `${name}\n${text}`).toMatchObject({
            kind: isHeading ? 'heading' : 'text',
            path: '',
          });
        }
      }
      expect(after.size).toBe(before.size);
    });
  });

  it('ends where an empty item is left', () => {
    eachCase(({ random, doc, before, names, end }) => {
      const name = random.pick(names);
      // Twice makes an empty item of it, and once more for every level leads out of the list.
      let state = run(doc, end(name), end(name), enterInList);
      const { path = '' } = before.get(name) ?? {};
      const levels = path ? path.split('/').length + 1 : 1;
      for (let level = 0; level < levels; level++) {
        const { head } = state.selection.main;
        state = run(state.doc.toString(), head, head, enterInList);
      }
      const { head } = state.selection.main;
      const text = `${state.doc.sliceString(0, head)}new0${state.doc.sliceString(head)}`;
      const after = places(text);
      expect(after.get('new0'), text).toMatchObject({ kind: 'text', path: '' });
      for (const other of names) expect(after.get(other)?.kind, `${other}\n${text}`).toBe('item');
    });
  });

  it('keeps code where it is while someone writes there', () => {
    eachCase(({ random, doc, before, end }) => {
      const name = [...before].find(([, { kind }]) => kind === 'code')?.[0];
      if (!name) return;
      // At the end of the first, the second or the third line.
      let at = end(name);
      for (let lines = random.int(0, 2); lines > 0; lines--) at = doc.indexOf('\n', at + 1);
      const state = run(doc, at, at, enterInCode);
      const { head } = state.selection.main;
      const text = `${state.doc.sliceString(0, head)}new0${state.doc.sliceString(head)}`;
      const after = places(text);
      expect(after.get('new0'), text).toEqual(before.get(name));
      after.delete('new0');
      expect(after, text).toEqual(before);
    });
  });

  it('begins and ends with the lines that were chosen', () => {
    eachCase(({ random }) => {
      const names = Array.from({ length: random.int(1, 6) }, (_, index) => `line${index}`);
      const doc = names.join('\n');
      const first = random.int(0, names.length - 1);
      const last = random.int(first, names.length - 1);
      const [from, to] = [doc.indexOf(`line${first}`), doc.indexOf(`line${last}`) + 5];
      const format = random.pick(['bullet', 'ordered', 'task'] as const);
      const state = run(doc, from, to, toggleBlock(format));
      const text = state.doc.toString();
      const kinds = names.map((name) => places(text).get(name)?.kind);
      const expected = names.map((_, index) => (index >= first && index <= last ? 'item' : 'text'));
      expect(kinds, text).toEqual(expected);

      const range = state.selection.main;
      const back = run(text, range.from, range.to, toggleBlock(format)).doc.toString();
      expect(back.replace(/\n+/g, '\n')).toBe(doc);
    });
  });
});
