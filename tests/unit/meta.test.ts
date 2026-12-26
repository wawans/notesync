import { describe, expect, it } from 'vitest';
import { noteMeta, plainText, textStats, toggleTask } from '@/markdown/meta.ts';
import { splitFrontMatter } from '@/markdown/source.ts';

let count = 0;
const meta = (content: string, title = 'Title') => noteMeta({ id: `n${count++}`, title, content });

describe('front matter', () => {
  it('is only recognized at the very top and when it is closed', () => {
    expect(splitFrontMatter('---\na: b\n---\ntext')).toEqual({
      data: 'a: b\n',
      body: 'text',
      lines: 3,
    });
    expect(splitFrontMatter('---\n---\ntext').lines).toBe(2);
    expect(splitFrontMatter('---\na: b\n---').body).toBe('');
    expect(splitFrontMatter('\n---\na: b\n---\n').lines).toBe(0);
    expect(splitFrontMatter('---\nnever closed\n\ntext').lines).toBe(0);
    expect(splitFrontMatter('---\n\ntext below a rule').lines).toBe(0);
  });
});

describe('tags', () => {
  it('come from the text and from front matter, without duplicates', () => {
    expect(meta('---\ntags: [work, "Two words"]\n---\n#Work #idea/new').tags).toEqual([
      'work',
      'Two-words',
      'idea/new',
    ]);
    expect(meta('---\ntags:\n  - one\n  - two\nother: x\n---\n').tags).toEqual(['one', 'two']);
    expect(meta('---\ntags: solo\n---\n').tags).toEqual(['solo']);
  });

  it('work in every script', () => {
    expect(meta('#größe, #日本語 #हिन्दी #น้ำ!').tags).toEqual(['größe', '日本語', 'हिन्दी', 'น้ำ']);
  });

  it('ignore code, headings, addresses, colors in code and numbers', () => {
    const content = [
      '# Heading',
      '#1 and C# and a#b',
      'https://example.com/#anchor',
      '`#code` ``#more ` code``',
      '```css',
      '#fff { color: #red }',
      '```',
      '#yes, #end.',
    ].join('\n');
    expect(meta(content).tags).toEqual(['yes', 'end']);
  });

  it('ignore code inside of lists and quotes', () => {
    const include = (before: string, further: string) =>
      [`${before}\`\`\`c`, `${further}#include`, `${further}\`\`\``].join('\n');
    expect(meta(`${include('1. a\n   - b\n     ', '     ')}\n#yes`).tags).toEqual(['yes']);
    expect(meta(`${include('10. ', '    ')}\n#yes`).tags).toEqual(['yes']);
    expect(meta(`${include('> ', '> ')}\n#yes`).tags).toEqual(['yes']);
    // A shorter line of backticks is code, and so is one with something behind it.
    expect(meta('````\n```\n#a\n````js\n#b\n````\n#yes').tags).toEqual(['yes']);
    expect(meta('``` is `` in code``` #yes').tags).toEqual(['yes']);
  });
});

describe('snippets', () => {
  it('read like plain text', () => {
    expect(
      plainText('## Plan\n- [ ] **Buy** [milk](https://example.com)\n> and *bread* `x`\n\n1. one'),
    ).toBe('Plan Buy milk and bread x one');
    expect(plainText('| a | b |\n|---|:-:|\n| 1 | 2 |')).toBe('a b 1 2');
    expect(plainText('1. a\n   ```js\n   x\n   ```\n2. ~~~\n   y\n   ~~~\n3. b')).toBe('a x y b');
    expect(plainText('![alt](x.png) <b>bold</b> <!-- hidden --> 2 * 3 * 4')).toBe(
      'alt bold 2 * 3 * 4',
    );
  });

  it('show only the text of links, whatever their address is', () => {
    expect(plainText('[a](https://example.com/b_(c) "d") [e][f] [g] (h)')).toBe('a e [g] (h)');
    expect(plainText('[![a](b.png)](https://example.com) c')).toBe('a c');
  });

  it('leave out a first heading that repeats the title', () => {
    expect(meta('# Trip\n\nPack bags', 'Trip').snippet).toBe('Pack bags');
    expect(meta('\n#  Trip ##\nPack bags', 'Trip').snippet).toBe('Pack bags');
    expect(meta('# C#\nPack bags', 'C#').snippet).toBe('Pack bags');
    expect(meta('Pack bags', '').snippet).toBe('Pack bags');
    expect(meta('# Other\n\nPack bags', 'Trip').snippet).toBe('Other Pack bags');
  });

  it('follow changes to the note', () => {
    expect(noteMeta({ id: 'same', title: 'a', content: 'one' }).snippet).toBe('one');
    expect(noteMeta({ id: 'same', title: 'a', content: 'two' }).snippet).toBe('two');
  });
});

describe('statistics', () => {
  it('count words the way people do', () => {
    expect(textStats("It's a **well-known** fact: 3.14").words).toBe(5);
    expect(textStats('日本語').words).toBe(3);
    expect(textStats('नमस्ते दुनिया').words).toBe(2);
    expect(textStats('').words).toBe(0);
  });
});

describe('unusual text', () => {
  it('takes no longer than other text', () => {
    const pieces = [
      ' ',
      '\n',
      '-',
      '- ',
      '> ',
      '1. ',
      '|',
      '[',
      '![',
      '[a](',
      '<a',
      '<!--',
      '`',
      '*',
      '*a ',
      '#',
      '\\',
    ];
    const start = performance.now();
    for (const piece of pieces) {
      const text = piece.repeat(50_000 / piece.length);
      for (const content of [`${text}x`, `# a${text}b`, `x${text}`]) {
        textStats(content);
        meta(content);
      }
    }
    // Patterns that go back and forth took more than a minute for this.
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe('tasks', () => {
  it('toggle on their own line only', () => {
    const content = '- [ ] a\n  * [x] b\n> 1. [X] c\ntext [ ] d';
    expect(toggleTask(content, 0)).toBe('- [x] a\n  * [x] b\n> 1. [X] c\ntext [ ] d');
    expect(toggleTask(content, 1)).toBe('- [ ] a\n  * [ ] b\n> 1. [X] c\ntext [ ] d');
    expect(toggleTask(content, 2)).toBe('- [ ] a\n  * [x] b\n> 1. [ ] c\ntext [ ] d');
    expect(toggleTask(content, 3)).toBeNull();
    expect(toggleTask(content, 9)).toBeNull();
  });
});
