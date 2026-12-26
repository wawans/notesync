import { describe, expect, test } from 'vitest';
import { keepLayout } from '../../src/sync/layout.ts';
import { googleDocsFile } from '../support/google-docs.ts';

test('takes over the one word that was typed, and nothing else', () => {
  const before = googleDocsFile('typed-word.md');
  expect(keepLayout(before, googleDocsFile('typed-word.docs.md'))).toBe(
    before.replace('after this colon:', 'after this colon: NoteSync'),
  );
});

test.each(['notation', 'languages', 'blocks', 'code-in-lists', 'spelling', 'links', 'pictures'])(
  'gets all %s back',
  (name) => {
    const before = googleDocsFile(`${name}.md`);
    expect(keepLayout(before, googleDocsFile(`${name}.docs.md`))).toBe(before);
  },
);

test.each(['notation', 'blocks', 'code-in-lists', 'spelling', 'links', 'pictures'])(
  'changes nothing but the paragraph with a new word in %s',
  (name) => {
    const [before, after] = [googleDocsFile(`${name}.md`), googleDocsFile(`${name}.docs.md`)];
    let count = 0;
    // Without the addresses of links, which nobody sees in Docs.
    const text = before.replace(/^\[.+?\]:.*$/gm, '');
    for (const word of new Set(text.match(/\p{L}{3,}/gu))) {
      const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'gu');
      if ([before, after].some((text) => text.match(pattern)?.length !== 1)) continue;
      const kept = keepLayout(before, after.replace(pattern, `${word} new`));
      expect(kept).toContain(`${word} new`);
      const others = before.split('\n\n').filter((part) => !part.match(pattern));
      expect(others.filter((part) => !kept.includes(part)).join('\n\n'), word).toBe('');
      count++;
    }
    expect(count).toBeGreaterThan(15);
  },
);

describe('an edit in Google Docs', () => {
  test.each([
    ['a changed word', 'Milk\nBread\nButter', 'Milk Bread Honey', 'Milk\nBread\nHoney'],
    ['two words for one', 'Milk\nBread\nTea', 'Milk Dark rye Tea', 'Milk\nDark rye\nTea'],
    ['words at the end of a line', 'Milk\nBread', 'Milk and cream Bread', 'Milk and cream\nBread'],
    ['a deleted line', 'Milk\nBread\nButter', 'Milk Butter', 'Milk\nButter'],
    ['a deleted last word', 'Milk\nBread rolls\nTea', 'Milk Bread Tea', 'Milk\nBread\nTea'],
    ['a new paragraph', 'Milk\nBread', 'Milk Bread\n\nNew one', 'Milk\nBread\n\nNew one'],
    ['a deleted paragraph', 'a\nb\n\nc\n\nd\ne', 'a b\n\nd e', 'a\nb\n\nd\ne'],
    [
      'a divided paragraph',
      'Milk\nBread\nTea\nRice',
      'Milk Bread\n\nTea Rice',
      'Milk\nBread\n\nTea\nRice',
    ],
    ['a moved paragraph', 'a\nb\n\nc\nd\n\ne', 'c d\n\na b\n\ne', 'c\nd\n\na\nb\n\ne'],
    ['joined paragraphs', 'Milk\n\nBread', 'Milk Bread', 'Milk Bread'],
    ['a paragraph at the end', 'a\nb\n', 'a b\n\nc', 'a\nb\n\nc\n'],
    ['a new line break', 'Milk, bread', 'Milk,  \nbread', 'Milk,  \nbread'],
    ['new formatting', 'a\nplain word', 'a **plain** word', 'a\n**plain** word'],
    ['a new item', '- a\n- b\n', '- a  \n- new  \n- b\n', '- a\n- new\n- b\n'],
    [
      'a new item in a numbered list',
      '1. a\n2. b\n   c\n3. d',
      '1. a  \n2. new  \n3. b c  \n4. d',
      '1. a\n2. new\n3. b\n   c\n4. d',
    ],
    ['a deleted item', '1. a\n2. b\n3. c', '1. a  \n2. c', '1. a\n2. c'],
    ['numbers that never counted', '1. a\n1. b\n1. c', '1. a  \n2. c', '1. a\n1. c'],
    [
      'a new item among others with tabs',
      'x\ny\n\n- a\n\t- b\n\t- c',
      'x y\n\n- a  \n  - b  \n  - new  \n  - c',
      'x\ny\n\n- a\n\t- b\n\t- new\n\t- c',
    ],
    [
      'a new item in front of others',
      '*   a\n*   b',
      '* new  \n* a  \n* b',
      '*   new\n*   a\n*   b',
    ],
    [
      'a new item among others with empty lines',
      '- a\n\n- b\n\nx',
      '- a  \n    \n- new  \n    \n- b\n\nx',
      '- a\n\n- new\n\n- b\n\nx',
    ],
    ['a new item near an empty one', '- a\n- \n- b', '- a  \n- b  \n- new', '- a\n- \n- b\n- new'],
    [
      'a new item that makes the numbers longer',
      '8. a\n9. b\n   - c',
      '8. a  \n9. new  \n10. b  \n    - c',
      '8. a\n9. new\n10. b\n    - c',
    ],
    [
      'numbers that count next to some that do not',
      '1. a\n1. b\n\nx\n\n1. c\n2. d',
      '1. a  \n2. b\n\nx\n\n1. c  \n2. new  \n3. d',
      '1. a\n1. b\n\nx\n\n1. c\n2. new\n3. d',
    ],
    [
      'a moved list',
      'x\ny\n\n+ a\n    - b\n    - c',
      '+ a  \n  - b  \n  - c\n\nx y',
      '+ a\n    - b\n    - c\n\nx\ny',
    ],
    ['a ticked task', '- [ ] a\n- [ ] b', '- [x] a  \n- [ ] b', '- [x] a\n- [ ] b'],
    ['a deeper item', '- a\n- b\n- c', '- a  \n  - b  \n- c', '- a\n  - b\n- c'],
    [
      'another item at the place of the first one',
      '4) a\n5) b\n6) c\n\nx\ny',
      '4) new  \n5) b  \n6) c\n\nx y',
      '4) new\n5) b\n6) c\n\nx\ny',
    ],
    [
      'two items at the place of the first one',
      '4) a\n5) b\n\nx\ny',
      '4) new  \n5) other  \n6) b\n\nx y',
      '4) new\n5) other\n6) b\n\nx\ny',
    ],
    [
      'another heading behind the address of a link',
      '[a][x]\nb\n\n[x]: https://c.de\n\n\n## d\n\ne\nf',
      '[a](https://c.de) b\n\n## New\n\ne f',
      '[a][x]\nb\n\n[x]: https://c.de\n\n\n## New\n\ne\nf',
    ],
    ['a quote', '> one\n> two\n\nx', '> one 2 two\n\nx', '> one 2\n> two\n\nx'],
    ['a new heading', 'a\nb', '## New\n\na b', '## New\n\na\nb'],
    ['a heading with a line below', 'A _b_\n=====\n\nc', '# A *b* d\n\nc', 'A _b_ d\n=====\n\nc'],
    ['a heading with marks at both ends', '## A ##\n\nb\nc', '## A d\n\nb c', '## A d ##\n\nb\nc'],
    ['a heading on another level', 'A _b_\n=====\n\nc', '## A *b*\n\nc', '## A _b_\n\nc'],
    [
      'the tags of a note',
      '---\ntitle: "A: b"\ntags: [c, d]\n---\n\ne\nf',
      '---\n\n## title: "A: b" tags: \\[c, d, g\\]\n\ne f',
      '---\ntitle: "A: b"\ntags: [c, d, g]\n---\n\ne\nf',
    ],
    [
      'the tags of a note in a list',
      '---\ntags:\n  - a\n  - b\n---\n\nc\nd',
      '---\n\ntags:\n\n- a  \n- b  \n- e\n\n---\n\nc d',
      '---\ntags:\n  - a\n  - b\n  - e\n---\n\nc\nd',
    ],
    ['text below a heading', 'A\n==\n\nb', '# A\n\nNew\n\nb', 'A\n==\n\nNew\n\nb'],
    [
      'a cell in a table',
      '|a|b|\n|-|-|\n|1|x_y|\n|_2_|3|',
      '| a | b |\n| :---- | :---- |\n| 1 | x\\_y |\n| *2* | 4 |',
      '|a|b|\n|-|-|\n|1|x_y|\n|_2_|4|',
    ],
    [
      'a new row and a new column',
      '|a|\n|-|\n|1|\n\nx\n\n|b|\n|-|\n|2|',
      '| a |\n| :---- |\n| 0 |\n| 1 |\n\nx\n\n| b | c |\n| :---- | :---- |\n| 2 | 3 |',
      '|a|\n|-|\n| 0 |\n|1|\n\nx\n\n| b | c |\n| :---- | :---- |\n| 2 | 3 |',
    ],
    [
      'another alignment',
      'a\nb\n\n|a|b|\n|-|-|\n|1|2|',
      'a b\n\n| a | b |\n| :---- | ----: |\n| 1 | 2 |',
      'a\nb\n\n|a|b|\n| :---- | ----: |\n|1|2|',
    ],
    [
      'an alignment that Docs has forgotten',
      '|a|b|\n|-|-:|\n|1|\n\na\nb',
      '| a | b |\n| :---- | ----- |\n| 1 |  |\n\na b',
      '|a|b|\n|-|-:|\n|1|\n\na\nb',
    ],
    [
      'a table in a list',
      '- a\n\t|b|\n\t|-|\n\t|1|\n- c',
      '- a\n\n| b |\n| :---- |\n| 2 |\n\n- c',
      '- a\n\t|b|\n\t|-|\n\t|2|\n- c',
    ],
    [
      'a table in a quote',
      '> a\n>\n> |b|\n> |-|\n> |1|',
      '>   \n> a\n\n| b |\n| :---- |\n| 2 |',
      '> a\n>\n> |b|\n> |-|\n> |2|',
    ],
    [
      'text next to code',
      '```\nx\n```\n\na\nb',
      '```\nx\n```\n\n&nbsp;\n\na b c',
      '```\nx\n```\n\na\nb c',
    ],
    ['new indentation in code', '```\n  x\n```', '```\n    x\n```', '```\n    x\n```'],
    [
      'code in a language that Docs does not know',
      '~~~yaml\na: 1\n~~~',
      '```\na: 2\n```',
      '~~~yaml\na: 2\n~~~',
    ],
    ['code that gets a language', '~~~\na\n~~~', '```py\na\n```', '~~~py\na\n~~~'],
    [
      'code in another language',
      '```python {1}\na\n```\n\n```js {1}\nb\n```',
      '```py\na\n```\n\n```ts\nb\n```',
      '```python {1}\na\n```\n\n```ts\nb\n```',
    ],
    [
      'code in a list',
      '- a\n  ```yaml\n  x: 1\n  ```\n- b',
      '- a\n\n```\n x: 2\n```\n\n- b',
      '- a\n  ```yaml\n  x: 2\n  ```\n- b',
    ],
    [
      'new code in a list',
      '1. a\n2. b',
      '1. a\n\n```\nx\n```\n\n2. b',
      '1. a\n\n   ```\n   x\n   ```\n2. b',
    ],
    [
      'a new item below code',
      '- a\n\t- b\n\n\t  ```\n\t  x\n\t  ```\n\t- c',
      '- a  \n  - b\n\n```\nx\n```\n\n  - new  \n  - c',
      '- a\n\t- b\n\n\t  ```\n\t  x\n\t  ```\n\t- new\n\t- c',
    ],
    [
      'a deeper item below code',
      '- a\n  ```\n  x\n  ```\n- b\n- c',
      '- a\n\n```\nx\n```\n\n- b  \n  - c',
      '- a\n  ```\n  x\n  ```\n- b\n  - c',
    ],
    [
      'a new picture',
      'a\n[b][x]\n\n[x]: https://example.com',
      'a [b](https://example.com)\n\n![][image1]\n\n[image1]: <data:image/png;base64,AA==>',
      'a\n[b][x]\n\n![][image1]\n\n[x]: https://example.com\n\n[image1]: <data:image/png;base64,AA==>',
    ],
    [
      'a picture that takes over the name of another one',
      'a\nb\n\n![][image1]\n\n[image1]: <data:,A>',
      'a b\n\n![][image1]\n\n![][image2]\n\n[image1]: <data:,B>\n\n[image2]: <data:,A>',
      'a\nb\n\n![][image1]\n\n![][image2]\n\n[image1]: <data:,B>\n\n[image2]: <data:,A>',
    ],
    [
      'a picture in HTML',
      'a\nb\n\n<img src="x">\n\nc',
      'a b\n<img src="x">\n\nc and d',
      'a\nb\n\n<img src="x">\n\nc and d',
    ],
    [
      'a word next to links that show their address',
      'a\nhttps://b.de/c_d, e@f.de, README.md',
      'a new [https\\://b.de/c\\_d](https://b.de/c_d), [e@f.de](mailto:e@f.de), [README.md](http://README.md)',
      'a new\nhttps://b.de/c_d, e@f.de, README.md',
    ],
    [
      'a new link',
      'a',
      'a [https\\://b.de/c\\_d](https://b.de/c_d). [d.de](http://d.de)',
      'a https://b.de/c_d. [d.de](http://d.de)',
    ],
    [
      'a link that gets a text',
      'a https://b.de c',
      'a [b](https://b.de) c',
      'a [b](https://b.de) c',
    ],
    [
      'words next to slanted, bold and crossed out ones',
      '_a_ and __b__\nor ~c~ d',
      '*a* new and **b** new or new ~~c~~ d',
      '_a_ new and __b__ new\nor new ~c~ d',
    ],
    ['a longer slanted part', '_a_ b\nc', '*a b* c', '*a b*\nc'],
    [
      'characters that mean nothing',
      'a',
      'a 5 \\< 7, b\\_c, \\[d\\], \\[\\[e\\|f\\]\\], \\==g\\==, C:\\\\h',
      'a 5 < 7, b_c, [d], [[e|f]], ==g==, C:\\h',
    ],
    [
      'characters that would mean something',
      'a',
      'a \\<b\\> \\*c\\* d\\_e\n\n1\\. f\\_g\n\n\\- h',
      'a \\<b\\> \\*c\\* d_e\n\n1\\. f_g\n\n\\- h',
    ],
    ['a tag in a changed line', '#home is\nnice', '\\#home is very nice', '#home is very\nnice'],
    ['a new tag', 'a', 'a \\#idea', 'a #idea'],
    ['a word next to what is no tag', '\\#no\ntag', '\\#no real tag', '\\#no real\ntag'],
    [
      'a changed footnote',
      'a[^1]\n\n[^1]: old\n\nb',
      'a[^1]\n\nb\n\n[^1]: new',
      'a[^1]\n\n[^1]: new\n\nb',
    ],
    ['a deleted footnote', 'a[^1]\n\n[^1]: old\n\nb', 'a\n\nb', 'a\n\nb'],
    [
      'a word next to a footnote with a name',
      'a[^x] b[^y]\n\n[^y]: Two\n[^x]: One\n[^z]: Nobody refers to this',
      'a[^1] b c[^2]\n\n[^1]: One\n\n[^2]: Two',
      'a[^x] b c[^y]\n\n[^y]: Two\n[^x]: One\n[^z]: Nobody refers to this',
    ],
    [
      'a new footnote in front of another one',
      'a\nb\n\nc[^1]\n\n[^1]: old',
      'a[^1] b\n\nc[^2]\n\n[^1]: new\n\n[^2]: old',
      'a[^2]\nb\n\nc[^1]\n\n[^1]: old\n\n[^2]: new',
    ],
    [
      'a footnote that is used twice',
      'a[^x] b[^x] c\n\n[^x]: `[^x]` and more',
      'a[^1] b[^2] c d\n\n[^1]: `[^x]` and more\n\n[^2]: `[^x]` and more',
      'a[^x] b[^x] c d\n\n[^x]: `[^x]` and more',
    ],
    [
      'the text of a footnote with a name',
      'a[^x] b[^y]\n\n[^x]: One\n[^y]: Two',
      'a[^1] b[^2]\n\n[^1]: One more\n\n[^2]: Two',
      'a[^x] b[^y]\n\n[^x]: One more\n[^y]: Two',
    ],
    [
      'a line with a link from elsewhere',
      '[here][x] and\nthere\n\n[x]: https://example.com\n\nEnd',
      '[here](https://example.com) and there\n\nThe End',
      '[here][x] and\nthere\n\n[x]: https://example.com\n\nThe End',
    ],
  ])('%s', (_what, before, after, expected) => {
    expect(keepLayout(before, after)).toBe(expected);
  });

  test('cleans up on a device that does not know the note yet', () => {
    const after = '- a  \n- b\n\n&nbsp;\n\n```\nx\n```\n\n&nbsp;\n\n\\#tag and `\\#code`';
    expect(keepLayout('', after)).toBe('- a\n- b\n\n```\nx\n```\n\n#tag and `\\#code`');
  });
});

test('puts up with a line break or two that Docs has kept', () => {
  const before = 'a\nb\n\nc\nd\n\ne\nf';
  expect(keepLayout(before, 'a b\n\nc\nd\n\ne f new')).toBe(`${before} new`);
});

test.each([
  ['line breaks', 'one two\n\nthree\nfour\n\n_five_', 'one\ntwo\n\nthree four\n\n*five*'],
  ['other bullets', '* a\n* b\n* c', '- a\n- b\n- c'],
  ['little that is left', '* a\n* b\n* c\n* d\n* e\n* f\n* g', '- a\n- c'],
  ['other headings', '# a\n\nb', 'a\n=\n\nb'],
  ['no space below a heading', '# a\n\nb', '# a\nb'],
  ['a table with wide columns', '|a|b|\n|-|-|\n|1|', '| a   | b   |\n| --- | --- |\n| 1   |     |'],
  ['another code fence', '```\na\n```', '~~~\na\n~~~'],
  ['other stars', '*a* and **b**', '_a_ and __b__'],
  ['another dividing line', 'a\n\n---', 'a\n\n***'],
])('keeps the layout of another program: %s', (_what, before, after) => {
  expect(keepLayout(before, after)).toBe(after);
});

describe('links to other notes', () => {
  // Docs takes every address without a scheme for one on the web.
  const before = 'See [one](Plan.md) and [two](<Next year.md>).\n\nEnd';

  test('stay links to other notes when the text around them changes', () => {
    const after = 'See [one](http://Plan.md) and also [two](http://Next%20year.md).\n\nEnd';
    expect(keepLayout(before, after)).toBe(before.replace('and', 'and also'));
  });

  test('are recognized where someone has moved or copied them', () => {
    const after =
      'See [one](http://Plan.md) and [two](http://Next%20year.md).\n\nEnd\n\nNew: [one](http://Plan.md)';
    expect(keepLayout(before, after)).toBe(`${before}\n\nNew: [one](Plan.md)`);
  });

  test('are not made of what is really on the web', () => {
    const added = '\n\nNew: [site](http://example.com) [other](http://Other.md)';
    const after = `See [one](http://Plan.md) and [two](http://Next%20year.md).\n\nEnd${added}`;
    expect(keepLayout(before, after)).toBe(before + added);
    const both = '[web](http://plan.md) and [note](plan.md)';
    expect(keepLayout(both, `${both.replace('(plan', '(http://plan')} new`)).toContain(
      '[web](http://plan.md)',
    );
  });

  test('in double brackets need no backslashes', () => {
    const note = 'See [[Plan.md]] and [[Work/Plan#A part|this]]';
    const after = 'See \\[\\[Plan.md\\]\\] and also \\[\\[Work/Plan\\#A part\\|this\\]\\]';
    expect(keepLayout(note, after)).toBe(note.replace('and', 'and also'));
  });
});
