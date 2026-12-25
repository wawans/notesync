import { type Block, read, type Text } from './blocks.ts';

const isFootnote = ({ label }: Block): boolean => label?.startsWith('^') ?? false;

/** Code, which can look like one, or the name of a footnote. */
const NAME = /(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|\[(\^[^\]\s]+)\]/g;

/**
 * Docs calls the footnotes 1, 2, 3 and so on, no matter what they were called before, and writes one
 * twice if the text refers to it twice. This gives them their old names back.
 */
export function renameFootnotes(now: Text, before: Text): Text {
  const footnotes = now.blocks.filter(isFootnote);
  const meanings = new Map(before.blocks.filter(isFootnote).map((it) => [it.label, it.meaning]));
  /** The old names in the order of the text, without those that are found again. */
  const open = [...before.references];
  const names = footnotes.map(({ meaning }) => {
    const i = open.findIndex((name) => meanings.get(name) === meaning);
    return i < 0 ? undefined : open.splice(i, 1)[0];
  });
  // If as many are left on both sides, their text was changed. Otherwise they are new.
  const hasNew = names.filter((name) => !name).length !== open.length;
  let number = 0;
  footnotes.forEach((_, i) => {
    if (names[i]) return;
    const old = hasNew ? undefined : open.shift();
    let name = old && !names.includes(old) ? old : undefined;
    while (!name || (name !== old && (meanings.has(name) || names.includes(name)))) {
      name = `^${++number}`;
    }
    names[i] = name;
  });
  if (footnotes.every(({ label }, i) => label === names[i])) return now;

  const newNames = new Map(footnotes.map(({ label }, i) => [label, names[i]]));
  const lines = [...now.lines];
  for (const block of now.blocks) {
    if (block.place === 'code') continue;
    const { start, end } = block;
    const text = lines.slice(start, end).join('\n');
    const renamed = text.replace(NAME, (all, _code, name?: string) => {
      return name && newNames.has(name) ? `[${newNames.get(name)}]` : all;
    });
    const at = footnotes.indexOf(block);
    const isTwin = at >= 0 && names.indexOf(names[at]) < at;
    lines.splice(start, end - start, ...renamed.split('\n').map((line) => (isTwin ? '' : line)));
  }
  return read(lines.join('\n'));
}
