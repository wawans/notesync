import { describe, expect, it } from 'vitest';
import type { Attachment, Item, Note } from '@/library/types.ts';
import { loadAll, readSize, type Surroundings, surroundingsAt } from '@/markdown/embeds.ts';
import { slugify } from '@/markdown/links.ts';
import { PreviewDom, renderNodes } from '@/markdown/preview-dom.ts';
import { findSection, renderBlocks } from '@/markdown/render.ts';

function show(markdown: string): HTMLElement {
  const root = document.createElement('div');
  root.append(...renderNodes(markdown));
  return root;
}

const html = (markdown: string) => show(markdown).innerHTML;

describe('Markdown', () => {
  it('covers the usual formatting', () => {
    expect(html('**bold** *italic* ~~gone~~ `code`')).toBe(
      '<p data-line="0"><strong>bold</strong> <em>italic</em> <s>gone</s> <code>code</code></p>',
    );
  });

  it('keeps single line breaks, like the editor shows them', () => {
    expect(show('one\ntwo').querySelectorAll('br')).toHaveLength(1);
  });

  it('links complete addresses, but not file names that look like one', () => {
    const root = show('See https://example.com/a and README.md or notes.py');
    const links = [...root.querySelectorAll('a')].map((link) => link.getAttribute('href'));
    expect(links).toEqual(['https://example.com/a']);
    expect(root.querySelector('a')?.target).toBe('_blank');
    expect(root.querySelector('a')?.rel).toBe('noopener noreferrer');
  });

  it('aligns table columns with classes instead of inline styles', () => {
    const root = show('| a | b |\n|:-:|--:|\n| 1 | 2 |');
    expect(root.querySelector('.table-wrap > table')).not.toBeNull();
    expect([...root.querySelectorAll('th, td')].map((cell) => cell.className)).toEqual([
      'align-center',
      'align-right',
      'align-center',
      'align-right',
    ]);
    expect(root.querySelector('[style]')).toBeNull();
  });

  it('numbers footnotes and links them both ways', () => {
    const root = show('Claim[^a].\n\n[^a]: Proof.');
    expect(root.querySelector('.footnote-ref a')?.getAttribute('href')).toBe('#fn1');
    expect(root.querySelector('.footnotes .footnote-item')?.textContent).toContain('Proof.');
    expect(root.querySelector('.footnote-backref')?.getAttribute('href')).toBe('#fnref1');
  });

  it('gives headings the ids GitHub would give them', () => {
    const root = show('# Hello, World!\n\n## Hello, world\n\n## Über `code` & more\n\n## 日本語');
    const ids = [...root.querySelectorAll('h1, h2')].map((heading) => heading.id);
    expect(ids).toEqual([
      'user-content-hello-world',
      'user-content-hello-world-1',
      'user-content-über-code--more',
      'user-content-日本語',
    ]);
    expect(slugify('snake_case and kebab-case')).toBe('snake_case-and-kebab-case');
  });

  it('does not take the start of a list for the line below a heading', () => {
    expect(html('Things to pack:\n- ')).toBe('<p data-line="0">Things to pack:</p>');
    expect(html('Title\n---')).toMatch(/^<h2 /);
  });

  it('shows front matter as a closed box instead of a broken heading', () => {
    const root = show('---\ntitle: Plan\ntags: [a, b]\n---\n# Plan');
    expect(root.querySelector('details.front-matter pre')?.textContent).toBe(
      'title: Plan\ntags: [a, b]',
    );
    expect(root.querySelectorAll('h1, h2, hr')).toHaveLength(1);
  });

  it('colors code in a language that is loaded', async () => {
    const root = show('```ts\nconst a = 1;\n```');
    await expect.poll(() => root.querySelector('.tok-keyword')?.textContent).toBe('const');
    expect(root.querySelector('code')?.textContent).toBe('const a = 1;\n');
    // The second time there is nothing to wait for.
    expect(show('```ts\nlet b;\n```').querySelector('.tok-keyword')?.textContent).toBe('let');
  });

  it('leaves code in an unknown language alone', () => {
    expect(show('```nonsense\n<b>\n```').querySelector('code')?.textContent).toBe('<b>\n');
  });
});

describe('tags', () => {
  const tags = (markdown: string) =>
    [...show(markdown).querySelectorAll('a.tag')].map((link) => link.textContent);

  it('links hashtags at the start of a word', () => {
    expect(tags('#idea and #work/clients, (#no) C#sharp #1 #2024-plan')).toEqual([
      '#idea',
      '#work/clients',
      '#2024-plan',
    ]);
    expect(show('#idea').querySelector('a')?.getAttribute('href')).toBe('#/tag/idea');
    expect(show('#a/b').querySelector('a')?.getAttribute('href')).toBe('#/tag/a%2Fb');
  });

  it('ignores headings, code, links and escaped signs', () => {
    expect(tags('# Heading\n\n`#code` [#text](https://example.com) \\#escaped')).toEqual([]);
    expect(tags('```\n#code\n```')).toEqual([]);
  });
});

describe('links to other notes', () => {
  const links = (markdown: string) =>
    [...show(markdown).querySelectorAll('a')].map((link) => [
      link.textContent,
      link.getAttribute('href'),
    ]);

  it('can be written in double brackets', () => {
    expect(links('[[Plan]], [[Work/Next year|soon]] and [[Plan#Part one]]')).toEqual([
      ['Plan', 'Plan'],
      ['soon', 'Work/Next%20year'],
      ['Plan > Part one', 'Plan#Part%20one'],
    ]);
    expect(links('[[#Part one]] [[#^abc]] [[A#B#C|]]')).toEqual([
      ['Part one', '#Part%20one'],
      ['abc', '#%5Eabc'],
      ['A > B > C', 'A#B%23C'],
    ]);
    expect(links('| a |\n|---|\n| [[Plan\\|the plan]] |')).toEqual([['the plan', 'Plan']]);
    expect(links('[[100% sure (really)]]')).toEqual([
      ['100% sure (really)', '100%25%20sure%20%28really%29'],
    ]);
  });

  it('leaves everything else in brackets alone', () => {
    expect(links('[[1]](https://example.com) is a source')).toEqual([
      ['[1]', 'https://example.com'],
    ]);
    for (const text of [
      '[[ -f file ]]',
      '[[]]',
      '[[|x]]',
      '\\[[Plan]]',
      '`[[Plan]]`',
      '[[a\nb]]',
    ]) {
      expect(links(text), text).toEqual([]);
    }
    // One link can't be inside of another, and as always in Markdown the inner one wins.
    expect(links('[a [[b]] c](https://example.com/)')[0]).toEqual(['b', 'b']);
  });

  it('never ask the server for what is in the library', () => {
    const root = document.createElement('div');
    root.innerHTML = '<p></p>';
    const source = `![](a.png) ![[b.png]] <img src="c.png" srcset="d.png 2x"> <video src="e.mp4"
      poster="f.png"></video> <audio><source src="g.mp3"></audio> <img src="/h.png">`;
    root.append(...renderNodes(source));
    expect(root.querySelector('[src], [srcset], [poster]')).toBeNull();
    const names = [...root.querySelectorAll('.embed .embed-name')].map((name) => name.textContent);
    expect(names).toEqual(['a.png', 'b.png', 'c.png', 'e.mp4', 'g.mp3', '/h.png']);
    // Pictures from the web are none of our business.
    expect(show('![x](https://example.com/x.png)').querySelector('img')?.src).toBe(
      'https://example.com/x.png',
    );
  });

  it('know the part of a note that they lead to', () => {
    const note = [
      '---', // 0
      'a: b',
      '---',
      '# One', // 3
      'text ^block-name',
      '## Details',
      'more', // 6
      '# Two',
      '## Details', // 8
      '- item ^4f6a2c',
      '- other',
      '', // 11
      '| a |',
      '|---|',
      '| b |',
      '', // 15
      '^table',
    ].join('\n');
    const find = (anchor: string) => {
      const section = findSection(note, anchor);
      return section && [section.line, section.end];
    };
    expect(find('One')).toEqual([3, 7]);
    expect(find('details')).toEqual([5, 7]);
    expect(find('Two#Details')).toEqual([8, 17]);
    expect(find('details-1')).toEqual([8, 17]);
    expect(find('^block-name')).toEqual([4, 5]);
    expect(find('^4f6a2c')).toEqual([9, 10]);
    expect(find('^table')).toEqual([12, 15]);
    expect(find('Three')).toBeNull();
    expect(find('^nothing')).toBeNull();
    expect(find('')).toBeNull();
    expect(show('text ^block-name').textContent).toBe('text');
    expect(show('x ^2 and y ^n').textContent).toBe('x ^2 and y ^n');
  });
});

describe('pictures, files and notes in a note', () => {
  const picture = (title: string, md5 = title): Attachment =>
    ({ id: title, title, type: '', size: 1200, md5 }) as Attachment;
  const note = (title: string, content: string): Note =>
    ({ id: title, title, content, rev: content }) as Note;

  /** A library with these items at its top level. */
  function library(...items: Item[]) {
    const known = new Map(items.map((item) => [item.title, item]));
    const loaded: string[] = [];
    const source: Surroundings = {
      noteId: 'open',
      find: (address) => known.get(decodeURIComponent(address.replace(/#.*/, ''))) ?? null,
      load: async ({ title }) => {
        loaded.push(title);
        return `blob:${title}`;
      },
      ready: () => null,
      isHere: ({ size }) => size < 1e6,
      of: (other) => ({ ...source, noteId: other.id }),
    };
    const root = document.createElement('div');
    const preview = new PreviewDom(root, source);
    return { known, loaded, source, root, preview };
  }

  it('show pictures from the library in the size someone wants', async () => {
    const { root, preview } = library(picture('cat.png'), picture('my dog.jpg'));
    preview.update(
      '![A cat|300](cat.png) and ![[my dog.jpg|200x100]] <img src="cat.png" width="50">',
    );
    await expect.poll(() => root.querySelectorAll('img').length).toBe(3);
    const [cat, dog, small] = root.querySelectorAll('img');
    expect(cat).toMatchObject({ alt: 'A cat', width: 300 });
    expect(cat?.getAttribute('src')).toBe('blob:cat.png');
    expect(dog).toMatchObject({ alt: 'my dog.jpg', width: 200 });
    expect(dog?.style.height).toBe('100px');
    expect(small?.width).toBe(50);
    expect(readSize('Route 66')).toEqual({ alt: 'Route 66' });
    expect(show('![x|40](https://example.com/x.png)').querySelector('img')).toMatchObject({
      alt: 'x',
      width: 40,
    });
  });

  it('have players for sound and video, and cards for the rest', async () => {
    const { root, preview } = library(picture('a.mp3'), picture('b.mp4'), picture('c.pdf'));
    preview.update('![[a.mp3]] ![](b.mp4) ![[c.pdf#page=2]] ![[d.png]]');
    await expect
      .poll(() => root.querySelectorAll('audio[controls], video[controls]').length)
      .toBe(2);
    const cards = [...root.querySelectorAll<HTMLElement>('.embed-card')];
    expect(cards.map((card) => [card.textContent, card.dataset.open])).toEqual([
      ['c.pdfPDF, 1 kB', 'c.pdf#page%3D2'],
      ['d.pngNot found', 'd.png'],
    ]);
  });

  it('look again when something has changed', async () => {
    const { known, loaded, root, preview } = library();
    preview.update('![[cat.png]] and [[Plan]]');
    expect(root.querySelector('.embed-card.missing')).not.toBeNull();
    expect(root.querySelector('a')?.className).toBe('missing');

    known.set('cat.png', picture('cat.png', 'first'));
    known.set('Plan', note('Plan', ''));
    preview.refresh();
    preview.refresh();
    await expect.poll(() => root.querySelector('img')?.getAttribute('src')).toBe('blob:cat.png');
    expect(root.querySelector('a')?.className).toBe('');
    expect(loaded).toEqual(['cat.png']);

    const shown = root.querySelector('img');
    known.set('cat.png', picture('cat.png', 'second'));
    preview.refresh();
    await expect.poll(() => root.querySelector('img') !== shown).toBe(true);
    known.delete('cat.png');
    preview.refresh();
    expect(root.querySelector('img')).toBeNull();
  });

  it('say so if a file can not be loaded, and try again later', async () => {
    const { root, source, preview } = library(picture('cat.png'));
    const load = source.load;
    source.load = () => Promise.reject(new Error('No connection'));
    preview.update('![[cat.png]]');
    await expect.poll(() => root.textContent).toContain('Can’t be loaded right now');
    source.load = load;
    preview.refresh();
    await expect.poll(() => root.querySelector('img')).not.toBeNull();
  });

  it('wait for a click before something large is downloaded', async () => {
    const { loaded, root, preview } = library({ ...picture('film.mp4'), size: 50_000_000 });
    preview.update('![[film.mp4]]');
    expect(root.querySelector('[data-load]')?.textContent).toContain('50 MB');
    await loadAll(root);
    expect(loaded).toEqual([]);
  });

  it('show another note, or a part of it, but only one inside of the other', async () => {
    const { root, source, preview } = library(
      note(
        'Plan',
        '---\na: b\n---\n# Goals\n\n- [ ] swim\n\n![[cat.png]] ![[Loop]]\n\n# Rest\n\nno',
      ),
      note('Loop', '![[Loop]]'),
      picture('cat.png'),
    );
    preview.update('- [ ] mine\n\n![[Plan#Goals]]');
    const inner = root.querySelector('.embed-note') as HTMLElement;
    expect(inner.querySelector('.embed-title')?.textContent).toBe('Plan');
    expect(inner.querySelector('h1')?.textContent).toBe('Goals');
    expect(inner.textContent).not.toContain('Rest');
    await expect.poll(() => inner.querySelector('img')).not.toBeNull();
    expect(inner.querySelector('.embed-note')).toBeNull();
    expect(inner.querySelector('.embed-card')?.textContent).toBe('LoopNote');
    // Its checkboxes belong to the other note, and so do its links.
    const [mine, theirs] = root.querySelectorAll('input');
    expect(preview.lineOf(mine as Element)).toBe(0);
    expect(theirs?.disabled).toBe(true);
    expect(surroundingsAt(theirs as Element, source).noteId).toBe('Plan');
    expect(surroundingsAt(mine as Element, source).noteId).toBe('open');

    preview.update('![[Plan]]');
    expect(root.textContent).toContain('Rest');
    expect(root.textContent).not.toContain('a: b');
  });
});

describe('checkboxes', () => {
  it('knows the line of every task, also in nested lists and quotes', () => {
    const root = show('- [ ] one\n- [x] two\n  1. [X] three\n\n> - [ ] four');
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input.task-box')];
    expect(boxes.map((box) => box.checked)).toEqual([false, true, true, false]);
    expect(boxes.map((box) => box.getAttribute('aria-label'))).toEqual([
      'one',
      'two',
      'three',
      'four',
    ]);
    expect(root.querySelectorAll('li.task-item.task-done')).toHaveLength(2);
  });

  it('needs a list and a space', () => {
    expect(show('[ ] no list\n\n- [ ]tight\n- [y] other').querySelector('input')).toBeNull();
  });

  it('can also be empty', () => {
    expect(show('- [ ] \n- [x]').querySelectorAll('input')).toHaveLength(2);
  });
});

describe('safety', () => {
  it.each([
    ['script', '<script>alert(1)</script>'],
    ['event handler', '<img src=x onerror=alert(1)>'],
    ['javascript link', '<a href="javascript:alert(1)">x</a>'],
    ['Markdown javascript link', '[x](javascript:alert(1))'],
    ['svg', '<svg><script>alert(1)</script><a xlink:href="javascript:alert(1)">x</a></svg>'],
    ['iframe', '<iframe src="https://example.com"></iframe>'],
    ['object', '<object data="x"></object><embed src="x">'],
    [
      'form',
      '<form action="https://example.com"><input name="password"><button>Go</button></form>',
    ],
    ['style', '<style>body{display:none}</style><p style="position:fixed;inset:0">x</p>'],
    ['base', '<base href="https://example.com">'],
    ['meta', '<meta http-equiv="refresh" content="0;url=https://example.com">'],
  ])('removes a dangerous %s', (_name, source) => {
    const root = show(`${source}\n\nafter`);
    const dangerous =
      'script, style, svg, iframe, object, embed, form, input, button:not(.embed-card), base, meta, [style]';
    expect(root.querySelector(dangerous)).toBeNull();
    for (const element of root.querySelectorAll('*')) {
      for (const { name, value } of element.attributes) {
        expect(name.startsWith('on')).toBe(false);
        expect(value).not.toMatch(/^\s*javascript:/i);
      }
    }
    expect(root.textContent).toContain('after');
  });

  it('does not lend app classes or ids to notes', () => {
    const root = show('<p class="fixed inset-0 tag" id="root">x</p>');
    expect(root.querySelector('p')?.className).toBe('tag');
    expect(root.querySelector('p')?.id).toBe('user-content-root');
  });

  it('escapes the language of a code block', () => {
    const root = show('```"><img src=x onerror=alert(1)>\ncode\n```');
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('code')?.textContent).toBe('code\n');
  });

  it('keeps harmless HTML', () => {
    const root = show('Press <kbd>Ctrl</kbd><br>H<sub>2</sub>O <mark>now</mark>');
    expect(root.querySelectorAll('kbd, br, sub, mark')).toHaveLength(4);
  });
});

describe('blocks', () => {
  it('count lines from the top of the note, front matter included', () => {
    const blocks = renderBlocks('---\na: b\n---\n\nfirst\n\n- one\n- two');
    expect(blocks.map((block) => block.line)).toEqual([0, 4, 6]);
    expect(blocks[2]?.html).toContain('<li data-line="1">two</li>');
  });

  it('stay together when HTML spans them', () => {
    const blocks = renderBlocks(
      '<details>\n<summary>More</summary>\n\n*inside*\n\n</details>\n\nout',
    );
    expect(blocks).toHaveLength(2);
    const root = show('<details>\n<summary>More</summary>\n\n*inside*\n\n</details>\n\nout');
    expect(root.querySelector('details em')?.textContent).toBe('inside');
    expect(root.querySelector('details')?.textContent).not.toContain('out');
  });

  it('are not swallowed by a stray closing tag or a void element', () => {
    expect(renderBlocks('</div>\n\na\n\n<hr>\n\nb\n\n<img src="x">\n\nc')).toHaveLength(6);
  });
});

describe('PreviewDom', () => {
  const setup = (content: string) => {
    const root = document.createElement('div');
    const preview = new PreviewDom(root);
    preview.update(content);
    return { root, preview };
  };

  it('always ends up with what a fresh render would show', () => {
    const versions = [
      '# A\n\none\n\ntwo\n\nthree',
      '# A\n\none\n\ntwo changed\n\nthree',
      'new top\n\n# A\n\none\n\ntwo changed\n\nthree',
      '# A\n\nthree',
      '',
      '<!-- only a comment -->\n\nx',
      'x\n\nx\n\nx',
      'x\n\nx',
      '- [ ] task[^1]\n\n[^1]: note',
      '- [x] task[^1]\n\n[^1]: note',
    ];
    const { root, preview } = setup('');
    for (const from of versions) {
      for (const to of versions) {
        preview.update(from);
        preview.update(to);
        expect(root.innerHTML, `${from} → ${to}`).toBe(setup(to).root.innerHTML);
      }
    }
  });

  it('keeps the elements that did not change', () => {
    const { root, preview } = setup('one\n\ntwo\n\nthree');
    const [one, two, three] = root.children;
    preview.update('zero\n\none\n\n2\n\nthree');
    expect(root.children[1]).toBe(one);
    expect(root.children[2]).not.toBe(two);
    expect(root.children[3]).toBe(three);
  });

  it('maps elements back to lines, also after they moved', () => {
    const { root, preview } = setup('intro\n\n- [ ] a\n- [ ] b');
    const box = () => root.querySelectorAll('input')[1] as Element;
    expect(preview.lineOf(box())).toBe(3);
    preview.update('more\n\nintro\n\n- [ ] a\n- [ ] b');
    expect(preview.lineOf(box())).toBe(5);
    expect(preview.lineOf(root)).toBeNull();
  });

  it('finds headings and footnotes by name', () => {
    const { preview } = setup('# My plan\n\nText[^1]\n\n[^1]: Note');
    expect(preview.findAnchor('my-plan')?.tagName).toBe('H1');
    expect(preview.findAnchor('fn1')?.tagName).toBe('LI');
    expect(preview.findAnchor('nothing')).toBeNull();
  });
});
