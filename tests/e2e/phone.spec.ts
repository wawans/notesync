import { devices } from '@playwright/test';
import { expect, test } from './fixtures.ts';

const { defaultBrowserType: _, ...pixel } = devices['Pixel 7'];
test.use({ contextOptions: pixel });

test('shows one thing at a time', async ({ app }) => {
  await expect(app.sidebar).toHaveCount(0);
  await app.page.getByRole('button', { name: 'New note' }).tap();
  await expect(app.title).toBeFocused();
  await app.page.keyboard.type('On the go');
  await app.page.keyboard.press('Enter');
  await app.page.keyboard.type('- one');
  await expect(app.list).toHaveCount(0);

  // The formatting buttons are in reach of the thumb.
  const toolbar = app.note.getByRole('toolbar', { name: 'Formatting' });
  const { y = 0 } = (await toolbar.boundingBox()) ?? {};
  expect(y).toBeGreaterThan(700);
  await toolbar.getByRole('button', { name: 'Task list' }).tap();
  expect(await app.source()).toBe('- [ ] one');

  await app.page.goBack();
  await expect(app.list.filter({ hasText: 'On the go' })).toBeVisible();
  await app.page.getByRole('button', { name: 'Library' }).tap();
  await app.sidebar.getByRole('link', { name: /^Trash/ }).tap();
  await expect(app.sidebar).toHaveCount(0);
  await expect(app.page.getByText('The trash is empty.')).toBeVisible();
});

test('never scrolls sideways', async ({ app }) => {
  await app.page.getByRole('button', { name: 'New note' }).tap();
  await app.page.keyboard.type(`Long${'word'.repeat(40)}`);
  await app.page.keyboard.press('Enter');
  await app.paste(
    `${'unbroken'.repeat(30)}\n\n| ${'column | '.repeat(12)}\n| ${'--- | '.repeat(12)}\n\n\`\`\`\n${'code '.repeat(60)}\n\`\`\``,
  );
  for (const view of ['Visual', 'Markdown', 'Preview']) {
    await app.note.getByRole('button', { name: /^(Visual|Markdown|Preview)$/ }).tap();
    await app.page.getByRole('menuitem', { name: view }).tap();
    const overflow = await app.page.evaluate(() => {
      const page = [...document.querySelectorAll('.note-page')].find((one) => one.clientWidth > 0);
      const width = document.documentElement.scrollWidth - window.innerWidth;
      return Math.max(width, (page?.scrollWidth ?? 0) - (page?.clientWidth ?? 0));
    });
    expect(overflow, view).toBeLessThanOrEqual(0);
  }
});

test('opens the menu of a note after a long press', async ({ app }) => {
  const link = app.list.filter({ hasText: 'Welcome' }).getByRole('link');
  const { x = 0, y = 0 } = (await link.boundingBox()) ?? {};
  const touches = [{ identifier: 0, clientX: x + 50, clientY: y + 20 }];
  await link.dispatchEvent('touchstart', { touches, targetTouches: touches });
  await app.page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(app.title).toHaveValue('Welcome to NoteSync copy');
});

test('says so when a note could not be saved', async ({ app }) => {
  await app.openNote('Welcome to NoteSync');
  await app.page.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await app.text.press('End');
  await app.page.keyboard.type('x');
  const message = 'Not saved. This device is out of storage space.';
  await expect(app.page.getByRole('alert').filter({ hasText: message })).toBeVisible();
});

test('leads back to the list from a note that no longer exists', async ({ app }) => {
  await app.page.goto(`${app.url}#/note/gone`);
  await app.page.getByRole('button', { name: 'Back to the list' }).tap();
  await expect(app.list).toHaveCount(1);
});
