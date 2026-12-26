import { describe, expect, it } from 'vitest';
import {
  encodePath,
  findLinks,
  isLocal,
  splitAddress,
  wikiAddress,
  wikiLinkAt,
  withoutWikiLinks,
} from '@/markdown/links.ts';
import { noteMeta, plainText, textStats } from '@/markdown/meta.ts';
import { withoutCode } from '@/markdown/source.ts';

/** What each link leads to and how it is written, after checking its position. */
function found(text: string): string[] {
  return findLinks(text).map(({ from, to, path, style }) => {
    const written = text.slice(from, to);
    expect(written.length).toBeGreaterThan(0);
    return `${style} ${path}${written === path ? '' : ` as ${written}`}`;
  });
}

describe('links in a text', () => {
  it('are found in every form', () => {
    expect(found('[[Plan]] ![[cat.png|300]] [[Work/Plan#Part|x]] [[ no ]] [[#here]]')).toEqual([
      'wiki Plan',
      'wiki cat.png',
      'wiki Work/Plan',
    ]);
    expect(found('[a](Plan.md) ![b](Next%20year.md#x "Title") [c](<My plan.md#x>)')).toEqual([
      'bare Plan.md',
      'bare Next year.md as Next%20year.md',
      'angle My plan.md',
    ]);
    expect(found('[a](b_(c).md) [a](b\\(c.md) [a](  x.md  ) [a](\nx.md)')).toEqual([
      'bare b_(c).md',
      'bare b(c.md as b\\(c.md',
      'bare x.md',
      'bare x.md',
    ]);
    expect(found('[a][b]\n\n[b]: Plan.md "Title"\n> [c]: <x y.md>\n[^1]: Text')).toEqual([
      'bare Plan.md',
      'angle x y.md',
    ]);
    expect(
      found(`<img src="a.png"> <a class="x" href='b.md'> <video controls src="c&amp;d.mp4">`),
    ).toEqual(['html a.png', 'html b.md', 'html c&d.mp4 as c&amp;d.mp4']);
    expect(found('| [[Plan\\|x]] | ![](a.png) |')).toEqual(['wiki Plan', 'bare a.png']);
    expect(found('---\nup: "[[Plan]]"\nurl: [a](b.md)\n---\n[[Idea]]')).toEqual([
      'wiki Plan',
      'wiki Idea',
    ]);
  });

  it('are only those to notes and files', () => {
    const elsewhere = [
      '[a](https://example.com/x.md) <https://example.com> [a](mailto:me@example.com)',
      '![](data:image/png;base64,xyz) [a](//example.com/x) [a](#part) [a](?x) [a]() [a](<>)',
      '`[[Plan]]` ``a ` [[Plan]]`` \\[[Plan]] <!-- [[Plan]] --> [[Plan]](https://example.com)',
      '```\n[[Plan]]\n```\n~~~js\n[a](x.md)\n~~~\n- ```\n  [[Plan]]\n  ```',
      '<pre>\n[[Plan]]\n```\n</pre>',
    ];
    for (const text of elsewhere) expect(found(text), text).toEqual([]);
    expect(found('<pre>```</pre>\n[[Plan]]')).toEqual(['wiki Plan']);
    expect(found('a ` b\n\n[[Plan]] ` c')).toEqual(['wiki Plan']);
    expect(found('```\nx\n```\n[[Plan]]')).toEqual(['wiki Plan']);
    expect(isLocal('C/x')).toBe(true);
  });

  it('are found quickly, whatever the text looks like', () => {
    const nasty = [
      '['.repeat(100_000),
      '[['.repeat(50_000),
      '[[a|'.repeat(50_000),
      '](('.repeat(50_000),
      '](a('.repeat(50_000),
      '`'.repeat(100_000),
      '` `` '.repeat(30_000),
      Array.from({ length: 400 }, (_, i) => '`'.repeat(i)).join(' '),
      '<!-- '.repeat(50_000),
      '<img '.repeat(50_000),
      '<img src="'.repeat(30_000),
      '\\'.repeat(100_000),
      '[a]: '.repeat(50_000),
      '> '.repeat(50_000),
      '```\n'.repeat(50_001),
    ];
    for (const text of nasty) {
      const start = performance.now();
      findLinks(`[[x]] ](x) ${text}`);
      plainText(text);
      expect(performance.now() - start, text.slice(0, 20)).toBeLessThan(400);
    }
  });
});

describe('[[links]]', () => {
  it('consist of a path, a place in the note, and a text', () => {
    expect(wikiLinkAt('x [[Work/Plan #Part|the plan]]', 2)).toEqual({
      to: 30,
      isEmbed: false,
      pathFrom: 4,
      path: 'Work/Plan',
      anchor: 'Part',
      label: 'the plan',
    });
    expect(wikiLinkAt('![[a.png\\|300]]', 0)).toMatchObject({
      isEmbed: true,
      path: 'a.png',
      label: '300',
    });
    expect(wikiLinkAt('[[Plan]]', 1)).toBeNull();
    expect(wikiAddress({ path: 'Köln (1)/a b', anchor: 'c d' })).toBe('Köln%20%281%29/a%20b#c%20d');
  });

  it('read like their text in lists, titles and when words are counted', () => {
    expect(withoutWikiLinks('See [[Plan]], [[a/b|here]], [[Plan#One]], [[#Two]] ![[x.png]].')).toBe(
      'See Plan, here, Plan > One, Two .',
    );
    expect(plainText('# See [[Work/Plan|the *plan*]]\n![[cat.png]]')).toBe('See the plan');
    expect(textStats('[[Some long path|two words]]').words).toBe(2);
    const { tags } = noteMeta({ id: 'x', title: '', content: '[[C #sharp]] #yes `#no` \\#no' });
    expect(tags).toEqual(['yes']);
  });
});

describe('addresses', () => {
  it('survive being written and read', () => {
    for (const path of ['a b/c (1).md', '100%.md', 'C#/what?.md', 'Ä [x]|^.png', 'a%20b.png']) {
      const [link] = findLinks(`![](${encodePath(path)})`);
      expect(link?.path).toBe(path);
    }
    expect(encodePath('Köln/日本.md')).toBe('Köln/日本.md');
    expect(splitAddress('a.md?x=1#b%20c')).toEqual({ path: 'a.md', anchor: 'b c' });
    expect(splitAddress('a.md')).toEqual({ path: 'a.md', anchor: '' });
  });

  it('can be told apart from code', () => {
    const text = 'a `b` \\* <!-- c --> \\| ``` d ```';
    expect(withoutCode(text)).toHaveLength(text.length);
    expect(withoutCode(text).replaceAll('\0', '·')).toBe('a ··· ·· ·········· \\| ·········');
  });
});
