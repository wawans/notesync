import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { expect, test } from './fixtures.ts';

test('saves while typing, also for other tabs', async ({ app }) => {
  const other = await app.context.newPage();
  await other.goto(app.url);
  await app.write('Draft', 'First words');
  await expect(other.locator('[data-note]').filter({ hasText: 'First words' })).toBeVisible();
  await other.close();
  await app.page.reload();
  await expect(app.title).toHaveValue('Draft');
  await expect(app.text).toHaveText('First words');
});

test('keeps the last words of someone who leaves right after typing', async ({ app }) => {
  await app.write('Draft', 'First words');
  await app.page.reload();
  await expect(app.text).toHaveText('First words');
  await app.text.press('Control+End');
  await app.page.keyboard.type(' and last words');
  await app.page.goto('about:blank');
  await app.page.goBack();
  await expect(app.text).toHaveText('First words and last words');
});

test('puts everything typed after the shortcut into the new note', async ({ app }) => {
  await app.write('First', 'text');
  await app.page.keyboard.press('Alt+n');
  await app.page.keyboard.type('Second');
  await app.page.keyboard.press('Enter');
  await app.page.keyboard.type('more');
  await expect(app.title).toHaveValue('Second');
  expect(await app.source()).toBe('more');
  await app.page.goBack();
  await expect(app.title).toHaveValue('First');
  expect(await app.source()).toBe('text');
});

test('gives a note without a title the one it needs, and drops empty ones', async ({ app }) => {
  await app.page.keyboard.press('Alt+n');
  await app.page.keyboard.press('Enter');
  await app.page.keyboard.type('Buy a new **lamp**\n\nThe old one is broken');
  await app.page.keyboard.press('Alt+n');
  await expect(app.title).toHaveValue('');
  await expect(app.list.filter({ hasText: 'Buy a new lamp' })).toBeVisible();
  await app.openNote('Welcome to NoteSync');
  await expect(app.list).toHaveCount(2);
});

test('organizes notes in folders', async ({ app }) => {
  const folder = (name: string) => app.sidebar.getByRole('link', { name: new RegExp(`^${name}`) });
  await app.write('Tent', 'bring it');
  await app.sidebar.getByRole('button', { name: 'New folder' }).click();
  await app.page.keyboard.type('Trips');
  await app.page.keyboard.press('Enter');
  await expect(app.page.getByText('This folder is empty.')).toBeVisible();

  await app.sidebar.getByRole('link', { name: /^All notes/ }).click();
  await app.list.filter({ hasText: 'Tent' }).dragTo(folder('Trips'));
  await expect(app.page.getByText('Moved to “Trips”')).toBeVisible();
  await folder('Trips').click();
  await expect(app.list).toHaveCount(1);

  // A folder inside of a folder, through the menu.
  await folder('Trips').click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'New folder inside' }).click();
  await app.page.keyboard.type('Alps');
  await app.page.keyboard.press('Enter');
  await folder('Trips').click();
  await app.list.filter({ hasText: 'Tent' }).click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'Move to…' }).click();
  await app.page.getByRole('dialog').getByPlaceholder('Find or create a folder').fill('alps');
  await app.page.keyboard.press('Enter');
  await folder('Alps').click();
  await expect(app.list).toHaveCount(1);

  // Deleting it brings the note to the trash, and restoring the note works without the folder.
  await folder('Trips').click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(app.page.getByRole('alertdialog')).toContainText('1 note and 1 folder');
  await app.page.getByRole('button', { name: 'Delete folder' }).click();
  await expect(folder('Trips')).toHaveCount(0);
  await app.sidebar.getByRole('link', { name: /^Trash/ }).click();
  await app.list.filter({ hasText: 'Tent' }).getByRole('link').click();
  await app.note.getByRole('button', { name: 'Restore' }).click();
  await expect(app.title).toHaveValue('Tent');
});

test('finds notes by text, tag and pin', async ({ app }) => {
  await app.write('Bread', '500 g flour #recipes/baking');
  await app.write('Soup', 'Lentils and a bit of flour #recipes');
  await app.write('Lamp', 'broken');
  await app.note.getByRole('button', { name: 'Pin to the top' }).click();

  await app.page.keyboard.press('Control+Shift+F');
  await app.page.keyboard.type('flour');
  await expect(app.list).toHaveCount(2);
  await expect(app.list.locator('mark')).toHaveText(['flour', 'flour']);
  await app.page.keyboard.type(' lentils');
  await expect(app.list).toHaveCount(1);
  await app.page.keyboard.press('Escape');

  // Also from another place, with the lists hidden, and without waiting for them.
  await app.sidebar.getByRole('link', { name: /recipes \d/ }).click();
  await expect(app.list).toHaveCount(2);
  await app.openNote('Soup');
  await app.page.keyboard.press('Control+\\');
  await expect(app.list).toHaveCount(0);
  await app.text.press('Control+End');
  await app.page.keyboard.press('Control+Shift+F');
  await app.page.keyboard.type('broken');
  await expect(app.list).toHaveCount(1);
  await expect(app.title).toHaveValue('Soup');
  expect(await app.source()).toBe('Lentils and a bit of flour #recipes');
  await app.page.keyboard.press('Escape');

  await app.sidebar.getByRole('link', { name: /recipes \d/ }).click();
  await expect(app.list).toHaveCount(2);
  await app.sidebar.getByRole('link', { name: /recipes\/baking/ }).click();
  await expect(app.list).toHaveCount(1);
  await app.sidebar.getByRole('link', { name: /^Pinned/ }).click();
  await expect(app.list).toHaveCount(1);
  await expect(app.list).toContainText('Lamp');
});

test('has a trash with a way back', async ({ app }) => {
  await app.write('Mistake', 'text');
  await app.note.getByRole('button', { name: 'More' }).click();
  await app.page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await expect(app.list.filter({ hasText: 'Mistake' })).toHaveCount(0);
  await app.page.getByRole('button', { name: 'Undo' }).click();
  await expect(app.list.filter({ hasText: 'Mistake' })).toHaveCount(1);

  await app.list.filter({ hasText: 'Mistake' }).click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await app.sidebar.getByRole('link', { name: /^Trash/ }).click();

  // Another way back is to drag it out.
  await app.list.dragTo(app.sidebar.getByRole('link', { name: /^All notes/ }));
  await expect(app.page.getByText('The trash is empty.')).toBeVisible();
  const toast = app.page.getByRole('listitem').filter({ hasText: 'Moved to the top level' });
  await toast.getByRole('button', { name: 'Undo' }).click();

  await app.page.getByRole('button', { name: 'Empty trash' }).click();
  await app.page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(app.page.getByRole('alertdialog')).toHaveCount(0);
  await expect(app.list).toHaveCount(1);
  await app.page.getByRole('button', { name: 'Empty trash' }).click();
  await app.page.getByRole('alertdialog').getByRole('button', { name: 'Empty trash' }).click();
  await expect(app.page.getByText('The trash is empty.')).toBeVisible();
});

test('imports files and exports everything', async ({ app }) => {
  await app.sidebar.getByRole('button', { name: 'Settings' }).click();
  const chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('button', { name: 'Import files…' }).click();
  await (await chooser).setFiles([
    { name: 'One.md', mimeType: 'text/markdown', buffer: Buffer.from('# One\n\r\ntext') },
    { name: 'photo.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('x') },
  ]);
  await expect(app.page.getByText('Imported 1 note, skipped 1 other file')).toBeVisible();
  await expect(app.title).toHaveValue('One');

  await app.sidebar.getByRole('button', { name: 'Settings' }).click();
  const download = app.page.waitForEvent('download');
  await app.page.getByRole('button', { name: 'Export all notes' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^NoteSync[ _]\d{4}-\d{2}-\d{2}\.zip$/);
  const archive = unzipSync(await readFile(await file.path()));
  expect(Object.keys(archive).sort()).toEqual(['One.md', 'Welcome to NoteSync.md']);
  expect(strFromU8(archive['One.md'] ?? new Uint8Array())).toBe('# One\n\ntext');
});

test('takes in files that are dropped on the window', async ({ app }) => {
  const files = await app.page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['# Dropped'], 'Dropped.md', { type: 'text/markdown' }));
    data.items.add(new File(['plain'], 'Plain.txt', { type: 'text/plain' }));
    return data;
  });
  await app.note.dispatchEvent('dragenter', { dataTransfer: files });
  const target = app.page.getByText('Drop to import as notes');
  await expect(target).toBeVisible();
  await target.dispatchEvent('drop', { dataTransfer: files });
  await expect(target).toHaveCount(0);
  await expect(app.page.getByText('Imported 2 notes')).toBeVisible();
  await expect(app.list.filter({ hasText: 'Plain' })).toBeVisible();
  await app.openNote('Dropped');
  expect(await app.source()).toBe('# Dropped');
});

test('is quick to use with the keyboard', async ({ app }) => {
  await app.write('Keys', 'some **text**');
  await app.page.keyboard.press('Control+e');
  await expect(app.preview.getByText('text', { exact: true })).toBeVisible();
  await expect(app.text).toBeHidden();
  await app.page.keyboard.press('Control+e');
  await expect(app.text).toBeVisible();

  await app.page.keyboard.press('Control+/');
  const dialog = app.page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(dialog).toContainText('Search all notes');
  await app.page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // Without an account there is nothing to sync, which should not leave anyone wondering.
  await app.page.keyboard.press('Control+s');
  await expect(app.page.getByText('Everything is saved on this device already.')).toBeVisible();
});

test('never leaves someone with an empty page, even when it breaks', async ({ app }) => {
  await app.write('Safe', 'text');
  // No note is known to break the app, so this takes a fault in the browser. It starts with the
  // next letter, because the list may still be busy with the text from before.
  await app.page.evaluate(() => {
    const breakDates = () =>
      Object.defineProperty(Intl.DateTimeFormat.prototype, 'format', {
        get: () => {
          throw new Error('No dates today');
        },
      });
    window.addEventListener('beforeinput', breakDates, { capture: true, once: true });
  });
  await app.page.keyboard.type('!');
  await expect(app.page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
  await expect(app.page.getByText('No dates today')).toBeVisible();
  const download = app.page.waitForEvent('download');
  await app.page.getByRole('button', { name: 'Export all notes' }).click();
  const archive = unzipSync(await readFile(await (await download).path()));
  expect(strFromU8(archive['Safe.md'] ?? new Uint8Array())).toBe('text!');

  await app.page.getByRole('button', { name: 'Start again' }).click();
  await app.openNote('Safe');
  await expect(app.text).toHaveText('text!');
});

test('remembers the theme before anything is drawn', async ({ app }) => {
  await app.sidebar.getByRole('button', { name: 'Settings' }).click();
  await app.page.getByLabel('Dark').click();
  await expect(app.page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Without the app itself, only the small script in the page has run.
  await app.page.route('**/assets/*.js', (route) => route.abort());
  await app.page.reload({ waitUntil: 'commit' });
  await expect(app.page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('shows only the note, and always a way back to the lists', async ({ app }) => {
  await app.write('Focus', 'text');
  await app.page.keyboard.press('Control+\\');
  await expect(app.sidebar).toHaveCount(0);
  await expect(app.list).toHaveCount(0);
  await app.note.getByRole('button', { name: 'Show the lists' }).click();
  await expect(app.sidebar).toBeVisible();
});
