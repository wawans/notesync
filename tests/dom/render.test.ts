import { describe, expect, it } from 'vitest';
import { PreviewDom, renderNodes } from '@/markdown/preview-dom.ts';
import { renderBlocks, slugify } from '@/markdown/render.ts';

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
      'script, style, svg, iframe, object, embed, form, input, button, base, meta, [style]';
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
