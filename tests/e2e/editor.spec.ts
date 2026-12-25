import type { Locator } from '@playwright/test';
import { type Device, expect, test } from './fixtures.ts';

/** The part of the screen that scrolls. The preview has another one. */
const editorPage = (app: Device) => app.note.locator('.note-page').first();

/** Lines far away from what is visible only exist after scrolling there. */
async function scrollTo(app: Device, top: number): Promise<void> {
  await editorPage(app).evaluate(
    (page, y) =>
      new Promise<void>((resolve) => {
        page.scrollTop = y;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    top,
  );
}

test('shows formatted text while the note stays plain Markdown', async ({ app }) => {
  await app.write('Note');
  await app.page.keyboard.type('# Groceries\n\nSome **bold** words\n\n- milk\neggs\n\nThe end');
  expect(await app.source()).toBe(
    '# Groceries\n\nSome **bold** words\n\n- milk\n- eggs\n\nThe end',
  );

  // The marks are gone, except next to the cursor.
  await expect(app.text).toContainText('Some bold words');
  await app.text.getByText('bold', { exact: true }).click();
  await expect(app.text).toContainText('Some **bold** words');
  await app.text.getByText('The end').click();
  await expect(app.text).toContainText('Some bold words');

  await app.view('Markdown');
  await expect(app.text).toContainText('# Groceries');
  await expect(app.text).toContainText('**bold**');
});

test('formats with the toolbar and the keyboard', async ({ app }) => {
  const button = (name: string) => app.note.getByRole('button', { name, exact: true });
  await app.write('Note', 'one two three');
  await app.text.getByText('one two three').dblclick({ position: { x: 45, y: 10 } });
  await button('Bold').click();
  await expect(button('Bold')).toHaveAttribute('aria-pressed', 'true');
  await app.page.keyboard.press('Control+i');
  expect(await app.source()).toBe('one ***two*** three');
  await app.page.keyboard.press('Control+z');
  await app.page.keyboard.press('Control+z');
  expect(await app.source()).toBe('one two three');

  await button('Heading').click();
  await app.page.getByRole('menuitem', { name: 'Heading 2' }).click();
  await app.page.keyboard.press('End');
  await app.page.keyboard.press('Enter');
  await button('Task list').click();
  await app.page.keyboard.type('call Ada\nwrite');
  expect(await app.source()).toBe('## one two three\n- [ ] call Ada\n- [ ] write');
});

test('nests lists, turns them into others, and ends them', async ({ app }) => {
  const box = async (locator: Locator) => (await locator.boundingBox()) ?? { x: 0, height: 0 };
  const line = (text: string | RegExp) => app.text.locator('.cm-line', { hasText: text });
  await app.write('Note', 'Shopping');
  const { height } = await box(line('Shopping'));
  await app.page.keyboard.type('\n-');
  // Markdown would take the dash for a line that makes the text above it a heading.
  expect(await box(line('Shopping'))).toMatchObject({ height });
  await app.page.keyboard.type(' milk\n');

  // Even an empty item shows how far in it is.
  const bullets = app.text.locator('.cm-bullet');
  const before = await box(bullets.last());
  await app.page.keyboard.press('Tab');
  await expect.poll(async () => (await box(bullets.last())).x).toBeGreaterThan(before.x + 10);
  await app.page.keyboard.type('oat\n\neggs');
  expect(await app.source()).toBe('Shopping\n- milk\n  - oat\n- eggs');

  await app.page.keyboard.press('Shift+ArrowUp');
  await app.page.keyboard.press('Shift+ArrowUp');
  await app.note.getByRole('button', { name: 'Numbered list', exact: true }).click();
  expect(await app.source()).toBe('Shopping\n1. milk\n   1. oat\n2. eggs');

  await app.page.keyboard.press('Control+End');
  await app.page.keyboard.type('\n\nDone');
  await app.view('Split');
  await expect(app.preview.locator('ol > li > ol > li')).toHaveText('oat');
  await expect(app.preview.locator('p').last()).toHaveText('Done');
});

test('keeps code inside of the list item it belongs to', async ({ app }) => {
  const toggleCode = async () => {
    await app.note.getByRole('button', { name: 'Insert', exact: true }).click();
    await app.page.getByRole('menuitem', { name: 'Code block' }).click();
  };
  await app.write('Steps', '1. Install it');
  await toggleCode();
  await app.page.keyboard.type('npm ci\n- no list\n\n');
  await app.paste('if (ok)\n  start();');
  const code = ['npm ci', '- no list', '', 'if (ok)', '  start();'];
  const lines = ['```', ...code, '```'].map((line) => `   ${line}`);
  expect(await app.source()).toBe(['1. Install it', ...lines].join('\n'));

  await app.view('Split');
  const block = app.preview.locator('ol > li pre');
  await expect.poll(() => block.textContent()).toBe(`${code.join('\n')}\n`);
  await toggleCode();
  await expect(block).toHaveCount(0);
});

test('checks off tasks in the editor and in the preview', async ({ app }) => {
  await app.write('Tasks', '- [ ] one\n- [ ] two\n- [x] three');
  await app.text.getByRole('checkbox').nth(0).click();
  await app.view('Preview');
  await expect(app.preview.getByRole('checkbox').nth(0)).toBeChecked();
  await app.preview.getByRole('checkbox', { name: 'two' }).click();
  await app.preview.getByRole('checkbox', { name: 'three' }).click();
  await expect(app.preview.getByRole('checkbox', { name: 'two' })).toBeChecked();
  expect(await app.source()).toBe('- [x] one\n- [x] two\n- [ ] three');
});

test('draws tables, and turns them into text to edit them', async ({ app }) => {
  await app.write('Table', 'above');
  await app.note.getByRole('button', { name: 'Insert', exact: true }).click();
  await app.page.getByRole('menuitem', { name: 'Table' }).click();
  for (const cell of ['Name', 'Age', 'Ada', '36']) {
    await app.page.keyboard.type(cell);
    await app.page.keyboard.press('Tab');
  }
  await app.text.getByText('above').click();
  const table = app.text.getByRole('table');
  await expect(table.getByRole('cell')).toHaveText(['Ada', '36', '', '']);

  await table.getByRole('cell', { name: '36' }).click();
  await expect(table).toHaveCount(0);
  await app.page.keyboard.press('Backspace');
  await app.page.keyboard.type('7');
  expect(await app.source()).toContain('| Ada  | 37  |');

  // Up from the text below goes into the table instead of past it.
  await app.page.keyboard.press('Control+End');
  await app.page.keyboard.type('\nbelow');
  expect(await app.source()).toMatch(/\| 37 {2}\|\n\nbelow$/);
  await expect(table).toBeVisible();
  await app.page.keyboard.press('ArrowUp');
  await app.page.keyboard.press('ArrowUp');
  await expect(table).toHaveCount(0);
});

test('keeps its place in a long note when the view changes', async ({ app }) => {
  const sections = Array.from(
    { length: 40 },
    (_, index) => `## Part ${index + 1}\n\n${'Some words that fill a line. '.repeat(12)}`,
  );
  await app.write('Long', sections.join('\n\n'));

  /** How far the heading of part 17 is below the upper edge, in the editor and in the preview. */
  const offsets = () =>
    app.note.locator('.note-page:visible').evaluateAll((pages) =>
      pages.map((page) => {
        const lines = [...page.querySelectorAll('.cm-line, h2')];
        const heading = lines.find((line) => /^(## )?Part 17$/.test(line.textContent ?? ''));
        const top = heading?.getBoundingClientRect().top ?? Number.POSITIVE_INFINITY;
        return top - page.getBoundingClientRect().top;
      }),
    );
  await scrollTo(app, 0);
  for (let top = 0; !(await offsets()).some(Number.isFinite); top += 400) await scrollTo(app, top);
  await editorPage(app).evaluate((page, by) => page.scrollBy(0, by), (await offsets())[0] ?? 0);
  for (const view of ['Visual', 'Markdown', 'Split', 'Preview', 'Split', 'Visual'] as const) {
    await app.view(view);
    await expect
      .poll(async () => (await offsets()).every((offset) => Math.abs(offset) < 40), {
        message: view,
      })
      .toBe(true);
    expect(await offsets()).toHaveLength(view === 'Split' ? 2 : 1);
  }
});

test('scrolls both halves of the split view together', async ({ app }) => {
  const lines = Array.from({ length: 80 }, (_, index) => `Line ${index + 1}`);
  await app.write('Split', lines.join('\n\n'));
  await app.view('Split');
  const line = (half: Locator, number: number) => half.getByText(`Line ${number}`, { exact: true });
  /** In steps, like a real wheel. */
  const turnWheel = async (distance: number) => {
    for (let left = Math.abs(distance); left > 0; left -= 300) {
      await app.page.mouse.wheel(0, Math.sign(distance) * Math.min(300, left));
      await app.page.waitForTimeout(20);
    }
  };

  await editorPage(app).hover();
  await turnWheel(-4500);
  await expect(line(app.preview, 1)).toBeInViewport();
  await turnWheel(1800);
  await expect(line(app.text, 40)).toBeInViewport();
  await expect(line(app.preview, 40)).toBeInViewport();

  await app.preview.hover();
  await turnWheel(-4500);
  await expect(app.title).toBeInViewport();
  await turnWheel(4500);
  await expect(line(app.text, 80)).toBeInViewport();
});

test('finds and replaces text', async ({ app }) => {
  await app.write('Search', 'cat dog cat');
  await app.page.keyboard.press('Control+f');
  await app.page.keyboard.type('cat');
  await expect(app.text.locator('.cm-searchMatch')).toHaveCount(2);
  await app.note.getByPlaceholder('Replace').fill('cow');
  await app.note.getByRole('button', { name: 'Replace all' }).click();
  expect(await app.source()).toBe('cow dog cow');
});

test('follows links to other notes, and offers to create missing ones', async ({ app }) => {
  await app.write('Target', 'You made it');
  await app.write('Start', 'Go to [the target](Target.md) or [nowhere](Missing.md)');
  await app.text.getByText('the target').click();
  await app.note.getByRole('button', { name: 'Open Target.md' }).click();
  await expect(app.title).toHaveValue('Target');

  await app.openNote('Start');
  await app.view('Preview');
  await app.preview.getByRole('link', { name: 'nowhere' }).click();
  await app.page.getByRole('button', { name: 'Create it' }).click();
  await expect(app.note.getByRole('heading', { name: 'Missing' })).toBeVisible();
});

test('never runs scripts from a note', async ({ app }) => {
  const dialogs: string[] = [];
  app.page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await app.write(
    'Evil',
    [
      '<img src=x onerror="alert(1)">',
      '<script>alert(2)</script>',
      '[click](javascript:alert(3))',
      '<a href="javascript:alert(4)">link</a>',
      '<svg onload="alert(5)"></svg>',
      '<form action="https://example.com"><input name="password"></form>',
    ].join('\n\n'),
  );
  await app.view('Split');
  await expect(app.preview.getByText('link')).toBeVisible();
  await expect(app.preview.locator('script, form, input, [onerror], [onload]')).toHaveCount(0);
  await expect(app.preview.locator('[href^="javascript:"]')).toHaveCount(0);
  await app.page.waitForTimeout(200);
  expect(dialogs).toEqual([]);
});
