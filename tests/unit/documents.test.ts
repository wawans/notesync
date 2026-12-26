import { describe, expect, test } from 'vitest';
import { noteFromDocument, takePictures } from '../../src/sync/documents.ts';
import { png } from '../support/png.ts';

const NBSP = '\u00a0';
const convert = (exported: string) => noteFromDocument(exported, new Map());

// All of this is what Google has really written in December 2026.

describe('the text of a document', () => {
  test('has no backslashes that nobody needs', () => {
    expect(
      convert(
        'Second line \\- with a dash. 1\\. not a list \\* nor this, that\\_one\\_here \\[x\\], C:\\\\temp\\!  \nPrice: 5 \\$, a \\= 1\n',
      ),
    ).toBe(
      'Second line - with a dash. 1. not a list * nor this, that_one_here [x], C:\\temp!  \nPrice: 5 $, a = 1',
    );
    // These would turn into something else.
    const needed = '1\\. typed by hand  \n\\- typed by hand  \n\\# typed by hand  \n\\<b\\>';
    expect(convert(needed)).toBe(needed);
  });

  test('has names for headings that only links are for', () => {
    expect(
      convert(
        [
          '[Goals & dates\t2](#goals-&-dates)  ',
          '[Other (part 2\\)\t14](#other-\\(part-2\\))  ',
          '[**Next: what?\t15**](#next:-what?)',
          '',
          '# Goals & dates {#goals-&-dates}',
          '',
          'See [below](#other-\\(part-2\\)), and [the web](https://example.com/#top-1).',
          '',
          '## Other (part 2\\) {#other-(part-2)}',
          '',
          '## Next: what? {#next:-what?}',
        ].join('\n'),
      ),
    ).toBe(
      [
        '[Goals & dates](#goals--dates)  ',
        '[Other (part 2)](#other-part-2)  ',
        '[**Next: what?**](#next-what)',
        '',
        '# Goals & dates',
        '',
        'See [below](#other-part-2), and [the web](https://example.com/#top-1).',
        '',
        '## Other (part 2)',
        '',
        '## Next: what?',
      ].join('\n'),
    );
  });

  test('has no links to places that it does not name', () => {
    expect(convert('See [above](#bookmark=id.6dlt3w4xu0yq) or [there](#heading=h.abc).')).toBe(
      'See above or there.',
    );
  });

  test('has lines across the page that are not part of a heading', () => {
    expect(convert('One paragraph.  \nAnother one.  \n---\n\nAfter the line.\n')).toBe(
      'One paragraph.  \nAnother one.\n\n---\n\nAfter the line.',
    );
    expect(convert('Text\n\n### ---\n\n**Chapter**\n')).toBe('Text\n\n---\n\n**Chapter**');
  });

  test('has no paragraphs with nothing but a space', () => {
    expect(convert(`One \\- two  \n${NBSP}\n\nThree\n\n${NBSP}   \nFour\n`)).toBe(
      'One - two\n\nThree\n\nFour',
    );
  });

  test('keeps its code, lists, tables and footnotes', () => {
    const text = [
      '# Title',
      '',
      '- [ ] open',
      '- [x] done',
      '',
      'With a footnote.[^1] And `code \\- here [x](#Y)`.',
      '',
      '```',
      'title: x',
      '---',
      '# {#none}',
      `${NBSP}`,
      '[a](#B)',
      '```',
      '',
      '| Name | Price |',
      '| :---- | :---- |',
      '| Tent \\| small | 100 |',
      '',
      '[^1]: What it says.',
    ].join('\n');
    expect(convert(text)).toBe(text);
  });

  test('can be long', () => {
    const paragraph = 'A paragraph \\- with 1\\. some things \\* in it that\\_are escaped\\!';
    const text = Array.from({ length: 3000 }, (_, i) => `${paragraph} ${i}`).join('\n\n');
    const started = performance.now();
    expect(convert(text)).not.toContain('\\');
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('the pictures in a document', () => {
  const data = png(4, 3, [200, 80, 40]);
  const picture = (label: string, type = 'image/png') =>
    `[${label}]: <data:${type};base64,${data.toString('base64')}>`;

  test('are taken out of the text, and shown where they were', () => {
    const { text, pictures } = takePictures(
      [
        'A picture ![A \\[red\\] square][image1] in a line.  ',
        '![][image2]',
        '',
        '[![Again][image1]](https://example.com)',
        '',
        '`![no][image1]`',
        '',
        picture('image1'),
        '',
        picture('image2', 'image/jpeg'),
      ].join('\n'),
    );
    expect(text).not.toContain('base64');
    expect(pictures.map(({ label, type }) => [label, type])).toEqual([
      ['image1', 'image/png'],
      ['image2', 'image/jpeg'],
    ]);
    expect(Buffer.from(pictures[0]?.data ?? new ArrayBuffer(0)).equals(data)).toBe(true);

    const addresses = new Map([
      ['image1', 'Attachments/Trip%201.png'],
      ['image2', 'Attachments/Trip%202.jpg'],
    ]);
    expect(noteFromDocument(text, addresses)).toBe(
      [
        'A picture ![A [red] square](Attachments/Trip%201.png) in a line.  ',
        '![](Attachments/Trip%202.jpg)',
        '',
        '[![Again](Attachments/Trip%201.png)](https://example.com)',
        '',
        '`![no][image1]`',
      ].join('\n'),
    );
  });

  test('can’t be anything else', () => {
    const text = [
      '[page]: <data:text/html;base64,PGI+>',
      '[broken]: <data:image/png;base64,%%%>',
      '[link]: <https://example.com/a,b>',
    ].join('\n');
    expect(takePictures(text)).toEqual({ text, pictures: [] });
  });
});
