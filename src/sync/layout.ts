import { mendAddresses } from './addresses.ts';
import {
  type Block,
  gapBefore,
  hasNewLooks,
  isTakenOut,
  mendBlocks,
  read,
  signature,
  type Text,
  withoutMargin,
  wordsOf,
} from './blocks.ts';
import { differences } from './differences.ts';
import { renameFootnotes } from './footnotes.ts';
import { Lists, recount } from './list-style.ts';
import { restore, restoreTable, tidy } from './spelling.ts';

// Google Docs edits Markdown files, but it does not edit the text. For one changed word it writes
// the whole file anew, its own way: it joins lines, escapes characters, turns short links into long
// ones and puts empty paragraphs around code. This finds out what someone really changed there, and
// leaves the rest of the note as it was written.

const isVisible = ({ kind }: Block): boolean => kind === 'text' || kind === 'whole';

/** Whether a reader sees the same. Code that was in a list gets another margin in Docs. */
function isSame(was: Block, is: Block, isFromList = was.isFragile): boolean {
  if (hasNewLooks(was, is)) return false;
  if (signature(was) === signature(is)) return true;
  if (!isFromList || was.place !== 'code' || is.place !== 'code') return false;
  return withoutMargin(was.meaning) === withoutMargin(is.meaning);
}

/** What a block of `after` was before. Without either of the two, it is new. */
interface Partner {
  /** The same block, as it is now or a little different. */
  old?: number | undefined;
  /** Set if it says something else than the old one, but is at its place. */
  isOther?: boolean;
  /** One with the same words in another place: it was moved, copied or cut in two. */
  model?: number | undefined;
}

function findPartners(before: Text, after: Text): Partner[] {
  const nameOf = (block: Block) =>
    block.place === 'code' ? withoutMargin(block.meaning) : signature(block);
  const changes = differences(
    before.blocks.map((block, i) => (block.kind === 'definition' ? `old ${i}` : nameOf(block))),
    after.blocks.map((block, i) => (block.kind === 'definition' ? `now ${i}` : nameOf(block))),
  );
  const range = (start: number, end: number) =>
    Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
  const removed = changes.flatMap(({ old, removed }) => range(old, old + removed));
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  const elsewhere = removed.length * added < 10_000 ? removed : [];
  const twins = new Map(before.blocks.map((block, i) => [nameOf(block), i]));

  const words = new Map<Block, Set<string>>();
  const wordsIn = (block: Block) => {
    const known = words.get(block) ?? new Set(wordsOf(block.meaning.replace(/<\w+>/g, ' ')));
    words.set(block, known);
    return known;
  };
  const canBeSame = (was: Block, block: Block): boolean => {
    if (isTakenOut(was) || isTakenOut(block)) return was.place === block.place;
    if (was.kind !== 'text' || block.kind !== 'text') return false;
    return was.place === block.place || was.meaning === block.meaning;
  };
  /** The one that has the most words in common with a block, if that is at least half of them. */
  const mostAlike = (block: Block, candidates: number[]): number | undefined => {
    let best: number | undefined;
    let most = 0;
    for (const i of candidates) {
      const was = before.blocks[i];
      if (!was || !canBeSame(was, block)) continue;
      const [now, old] = [wordsIn(block), wordsIn(was)];
      const shared = [...now].filter((word) => old.has(word)).length;
      if (shared <= most || shared * 2 < Math.min(now.size, old.size)) continue;
      best = i;
      most = shared;
    }
    return best;
  };

  const partners: Partner[] = [];
  let same = 0;
  for (const change of [...changes, { old: 0, now: after.blocks.length, removed: 0, added: 0 }]) {
    while (partners.length < change.now) partners.push({ old: same++ });
    const end = change.old + change.removed;
    let next = change.old;
    const blocks = after.blocks.slice(change.now, change.now + change.added);
    const found = blocks.map((block): Partner => {
      if (block.kind === 'definition') return {};
      const twin = twins.get(nameOf(block));
      const old =
        twin === undefined ? mostAlike(block, range(next, Math.min(end, next + 50))) : undefined;
      if (old === undefined) return { model: twin ?? mostAlike(block, [next - 1, ...elsewhere]) };
      next = old + 1;
      return { old };
    });
    // As many blocks as before: those without a partner are at the place of the old ones.
    const olds = range(change.old, end).filter((i) => isVisible(before.blocks[i] as Block));
    let count = 0;
    const places = blocks.map((block) => (isVisible(block) ? olds[count++] : undefined));
    const isSwap =
      count === olds.length && found.every(({ old }, i) => old === undefined || old === places[i]);
    found.forEach((partner, i) => {
      const old = places[i];
      const [was, is] = [before.blocks[old ?? -1], blocks[i]];
      const isFree = isSwap && partner.old === undefined && partner.model === undefined;
      const isAlike = was?.kind === 'text' && is?.kind === 'text' && was.place === is.place;
      partners.push(isFree && isAlike ? { old, isOther: true } : partner);
    });
    same = end;
  }
  return partners;
}

/** One block of the result. At least one of the two is there. */
interface Entry extends Partner {
  now?: number | undefined;
}

function arrange(before: Text, after: Text, partners: readonly Partner[]): Entry[] {
  const order: Entry[] = [];
  const labels = new Set(before.blocks.map(({ label }) => label));
  const definitions = new Map(after.blocks.map(({ label }, now) => [label, now]));
  let next = 0;
  /**
   * Definitions stay where they were, unless someone has deleted the footnote. Docs forgets about
   * those that nothing refers to.
   */
  const keepDefinition = ({ label }: Block, old: number) => {
    const now = definitions.get(label);
    if (label && (now !== undefined || !before.references.includes(label)))
      order.push({ old, now });
  };
  partners.forEach((partner, now) => {
    const { old } = partner;
    const { kind, label } = after.blocks[now] as Block;
    if (old !== undefined) {
      before.blocks.slice(next, old).forEach((block, i) => {
        keepDefinition(block, next + i);
      });
      next = old + 1;
    } else if (kind === 'filler' || (kind === 'definition' && labels.has(label))) {
      // Docs puts the first in, nobody has typed them. The second has a place already.
      return;
    } else if (kind === 'definition') {
      // New ones come after the old ones.
      for (; before.blocks[next]?.kind === 'definition'; next++) {
        keepDefinition(before.blocks[next] as Block, next);
      }
    }
    order.push({ ...partner, now });
  });
  return order;
}

const FENCE = /^([\s>]*)(?:`{3,}|~{3,})/;

/** New code between the old marks, because Docs forgets most languages. */
function rewriteCode(oldLines: string[], was: Block, is: Block): string[] | null {
  let [opening = '', ...rest] = oldLines;
  const closing = rest.pop() ?? '';
  let [fence, margin] = FENCE.exec(opening) ?? [];
  if (fence === undefined || margin === undefined) return null;
  if (hasNewLooks(was, is)) opening = fence + is.looks;
  if (was.isFragile) {
    const margins = rest.flatMap((line) => /^([\s>]*)[^\s>]/.exec(line)?.[1] ?? []);
    margin = margins.reduce((a, b) => (b.length < a.length ? b : a), margins[0] ?? margin);
  }
  const lines = (was.isFragile ? withoutMargin(is.meaning) : is.meaning).split('\n');
  return [opening, ...lines.map((line) => (line ? margin + line : margin.trimEnd())), closing];
}

/** Writes the note again: what is the same as it was, everything else as similar as possible. */
function rebuild(
  before: Text,
  after: Text,
  partners: readonly Partner[],
  leftToDocs: ReadonlySet<number>,
): string {
  const parts: string[][] = [];
  const lists = new Lists(
    before,
    after,
    partners.map(({ old }) => old),
  );
  let last = { old: -1, model: -1, now: -1 };
  for (const entry of arrange(before, after, partners)) {
    const { old, model = old ?? -2, now = -2, isOther } = entry;
    const was = before.blocks[model];
    const is = after.blocks[now];
    const isNext = last.model === model - 1;
    const oldLines = was ? before.lines.slice(was.start, was.end) : [];
    // What is code only because it is indented can turn into something else at another place.
    const canMove = isNext || was?.place !== 'code' || FENCE.test(oldLines[0] ?? '');

    let lines = oldLines;
    if (is && !(was && canMove && isSame(was, is))) {
      lines = after.lines.slice(is.start, is.end);
      if (is.place === 'code' && was) {
        lines = rewriteCode(oldLines, was, is) ?? lines;
      } else if (is.place === 'table' && !leftToDocs.has(is.group)) {
        const isKnown = was?.place === 'table';
        lines = isKnown
          ? restoreTable(oldLines, was, lines, is)
          : lines.map((line) => tidy(line, '', '|'));
      } else if (is.kind !== 'whole' && is.place !== 'address' && !leftToDocs.has(is.group)) {
        const own = oldLines.join('\n');
        const text = tidy(lines.join('\n').trimEnd(), own);
        lines = (was ? restore(own, text, isOther) : text).split('\n');
      }
    }
    const fitted =
      is && is.kind !== 'definition' ? lists.fit(now, lines, model, last.model) : { lines };

    // Also if there is only something new in between that is like the old block in front of it.
    const isBehind =
      old === last.old + 1 && before.blocks[last.old]?.place === after.blocks[last.now]?.place;
    const isEnd = was?.place === 'end' && before.blocks.length > 1;
    if (isNext || isBehind || isEnd) parts.push(gapBefore(before, model));
    else if (fitted.gap) parts.push(fitted.gap);
    else if (is && last.now !== -2 && last.now < now) parts.push(gapInDocs(after, last.now, now));
    else parts.push(['']);
    parts.push(fitted.lines);
    last = { old: old ?? last.old, model, now };
  }
  return parts.flat().join('\n');
}

/** The lines between two blocks, without those that Docs has put there on its own. */
function gapInDocs({ lines, blocks }: Text, from: number, to: number): string[] {
  const first = blocks[from]?.end ?? 0;
  const between = blocks.slice(from + 1, to);
  return lines
    .slice(first, blocks[to]?.start)
    .filter((_, i) => !between.some(({ start, end }) => start <= first + i && first + i < end))
    .map((line) => line.trimEnd())
    .filter((line, i, gap) => line || i === 0 || gap[i - 1]);
}

/**
 * Counts the lists again in which items were added or removed. Those that had other numbers than a
 * reader sees, such as nothing but ones, stay that way.
 */
function countAgain(result: Text, before: Text, after: Text, partners: readonly Partner[]): Text {
  const models = after.blocks.flatMap((block, i) => {
    return isVisible(block) ? [partners[i]?.old ?? partners[i]?.model ?? -1] : [];
  });
  const others = new Set<number>();
  result.blocks.filter(isVisible).forEach(({ item }, i) => {
    const old = before.blocks[models[i] ?? -1]?.item?.number;
    if (item?.number && old && old.shown !== old.written) others.add(item.number.list);
  });
  const wrong = result.numbers.filter(({ shown, written, list }) => {
    return shown !== written && !others.has(list);
  });
  return wrong.length > 0 ? read(recount(result.lines, wrong).join('\n')) : result;
}

/** The first block that a reader would not find in the result as it has to be. */
function findMistake(
  result: Text,
  before: Text,
  after: Text,
  partners: readonly Partner[],
): number | undefined {
  const visible = result.blocks.filter(isVisible);
  let next = 0;
  const mistake = after.blocks.findIndex((block, i) => {
    if (!isVisible(block)) return false;
    const found = visible[next++];
    const isFromList = found?.isFragile || before.blocks[partners[i]?.old ?? -1]?.isFragile;
    return !found || !isSame(found, block, isFromList);
  });
  return mistake < 0 ? undefined : mistake;
}

const footnotesOf = ({ blocks, references }: Text): string =>
  blocks
    .flatMap((block) => (references.includes(block.label ?? '') ? [signature(block)] : []))
    .sort()
    .join('\n');

/** What was one list or quote before, from its first block to its last. */
function rangeAround(now: number, before: Text, partners: readonly Partner[]): [number, number] {
  const ranges = new Map<number, [number, number]>();
  partners.forEach(({ old }, i) => {
    const group = before.blocks[old ?? -1]?.group;
    if (group !== undefined) ranges.set(group, [ranges.get(group)?.[0] ?? i, i]);
  });
  return [...ranges.values()].find(([first, last]) => first <= now && now <= last) ?? [now, now];
}

/**
 * Whether another program has written the text, or whether it is an earlier version that someone has
 * brought back. In both, at least half of what Docs writes in another way is still there.
 */
function isFromElsewhere(now: Text, was: Text): boolean {
  const share = ({ unlikeDocs, blocks }: Text) =>
    unlikeDocs / Math.max(1, blocks.filter(isVisible).length - 1);
  return now.unlikeDocs > 0 && share(now) * 2 >= share(was);
}

/** `before` is the note as it was, `after` the same note after an edit in Google Docs. */
export function keepLayout(before: string, after: string): string {
  const was = read(before);
  const written = read(mendBlocks(mendAddresses(after, before), was));
  return isFromElsewhere(written, was) ? after : rewrite(was, written, after);
}

/** Drops what only Docs does to a text, for a document that was never a note. */
export function tidyDocument(exported: string): string {
  const nothing = read('');
  return rewrite(nothing, read(mendBlocks(exported, nothing)), exported);
}

/** Returns `after` if something would get lost. */
function rewrite(was: Text, written: Text, after: string): string {
  const now = renameFootnotes(written, was);
  const partners = findPartners(was, now);
  const leftToDocs = new Set<number>();
  while (leftToDocs.size < 20) {
    const result = countAgain(read(rebuild(was, now, partners, leftToDocs)), was, now, partners);
    // Whatever happened up there, the note has to say exactly what it says in Docs.
    const mistake = findMistake(result, was, now, partners);
    if (mistake === undefined) {
      return footnotesOf(result) === footnotesOf(now) ? result.lines.join('\n') : after;
    }
    // Otherwise that part is written the way Docs does it.
    const group = now.blocks[mistake]?.group ?? 0;
    if (leftToDocs.has(group)) break;
    leftToDocs.add(group);
    const [first, last] = rangeAround(mistake, was, partners);
    now.blocks.forEach((block, i) => {
      if (block.group === group || (first <= i && i <= last)) partners[i] = {};
    });
  }
  return after;
}
