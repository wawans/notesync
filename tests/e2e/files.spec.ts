import type { Locator } from '@playwright/test';
import { png } from '../support/png.ts';
import { type Device, expect, test } from './fixtures.ts';

const cat = { name: 'cat.png', type: 'image/png', data: png(900, 420, [90, 150, 200]) };
const dog = { name: 'dog.png', type: 'image/png', data: png(64, 48, [200, 120, 60]) };
const report = { name: 'Report 2026.pdf', type: 'application/pdf', data: Buffer.from('%PDF-1.4') };

/** Resolves when a picture is not only on the page, but was really loaded. */
async function expectPicture(picture: Locator, width: number): Promise<void> {
  await expect(picture).toBeVisible();
  await expect
    .poll(() => picture.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(width);
}

const inText = (app: Device) => app.text.locator('.embed img');
const inPreview = (app: Device) => app.preview.locator('.embed img');

test('shows pictures that are pasted, in every view', async ({ app }) => {
  await app.write('Pets', 'My cat:');
  await app.addFiles('paste', [cat]);
  await expectPicture(inText(app), 900);
  await app.page.keyboard.type('Cute!');
  expect(await app.source()).toBe('My cat:\n\n![](Attachments/cat.png)\n\nCute!');

  // It takes the width of the text, but no more.
  const { width = 0 } = (await inText(app).boundingBox()) ?? {};
  const { width: room = 0 } = (await app.text.boundingBox()) ?? {};
  expect(width).toBeGreaterThan(400);
  expect(width).toBeLessThanOrEqual(room);

  await app.view('Split');
  await expect(app.text).toContainText('![](Attachments/cat.png)');
  await expectPicture(inPreview(app), 900);
  await app.view('Preview');
  await inPreview(app).click();
  const large = app.page.getByRole('dialog', { name: 'cat.png' });
  await expect(large).toContainText('PNG picture');
  await expectPicture(large.locator('img'), 900);
  await app.page.keyboard.press('Escape');
  await expect(large).toHaveCount(0);

  await app.page.reload();
  await expectPicture(inPreview(app), 900);
});

test('names screenshots, and leaves copied text alone', async ({ app }) => {
  await app.write('Note');
  await app.addFiles('paste', [{ ...cat, name: 'image.png' }]);
  await expectPicture(inText(app), 900);
  expect(await app.source()).toMatch(/^!\[\]\(Attachments\/image-[\d-]+\.png\)\n\n$/);

  // Office apps add a picture of what was copied.
  await app.write('Table');
  await app.addFiles('paste', [cat], { text: 'one\ttwo' });
  await expect(app.text).toContainText('one');
  expect(await app.source()).toBe('one\ttwo');
  // File managers add nothing but the name.
  await app.addFiles('paste', [dog], { text: '/home/me/dog.png' });
  await expectPicture(inText(app), 64);
});

test('takes in what is dropped, on the text or beside it', async ({ app }) => {
  await app.write('Note', 'First line\n\nLast line');
  await app.addFiles('drop', [report, dog]);
  await expectPicture(inText(app), 64);
  const link = '[Report 2026.pdf](./Attachments/Report%202026.pdf)';
  const picture = '![](Attachments/dog.png)';
  const source = await app.source();
  expect(source).toContain(link);
  expect(source).toContain(picture);
  expect(source.indexOf(picture)).toBeLessThan(source.indexOf('Last line'));

  await app.addFiles('drop', [cat], { target: app.note.getByRole('toolbar') });
  await expect(inText(app)).toHaveCount(2);
  expect(await app.source()).toMatch(/Last line\n\n!\[\]\(Attachments\/cat\.png\)\n*$/);

  // A note is not swallowed by another one, but linked.
  const note = { name: 'Plan.md', type: 'text/markdown', data: Buffer.from('# Dropped') };
  await app.addFiles('drop', [note], { target: app.note.getByRole('toolbar') });
  await expect(app.list.filter({ hasText: 'Dropped' })).toBeVisible();
  expect(await app.source()).toMatch(/\[\[Plan\]\]\n*$/);
});

test('says what happens with files before they are dropped', async ({ app }) => {
  await app.write('Note');
  const over = (target: Locator) =>
    target.evaluate((element) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['x'], 'x.png', { type: 'image/png' }));
      element.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true }));
    });
  await over(app.text);
  await expect(app.page.getByText('Drop to add to this note')).toBeVisible();
  await over(app.sidebar);
  await expect(app.page.getByText('Drop to import')).toBeVisible();
  await expect(app.page.getByText('Drop to add to this note')).toHaveCount(0);
  // Whoever changes their mind may take the pointer anywhere, without a word from the browser.
  await expect(app.page.getByText('Drop to import')).toHaveCount(0);
});

test('adds files with the menu, and from the lists', async ({ app }) => {
  await app.write('Pets', 'Look: ');
  await app.page.keyboard.press('Control+End');
  await app.note.getByRole('button', { name: 'Insert' }).click();
  const chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('menuitem', { name: 'Picture or file…' }).click();
  await (await chooser).setFiles([{ name: 'cat.png', mimeType: 'image/png', buffer: cat.data }]);
  await expectPicture(inText(app), 900);
  await expect(app.text).toBeFocused();

  // A search among all notes finds files by their names.
  await app.openView('All notes');
  await app.openNote('Pets');
  await app.page.getByRole('searchbox').fill('cat');
  await app.list.filter({ hasText: 'PNG picture' }).dragTo(app.text);
  await expect(inText(app)).toHaveCount(2);
  expect((await app.source()).match(/!\[\]\(Attachments\/cat\.png\)/g)).toHaveLength(2);
});

test('lists files, and lets notes follow new names and places', async ({ app }) => {
  await app.write('Pets', 'My cat ![](Attachments/cat.png) and ![[cat.png]]');
  await expect(app.text.locator('.missing')).toHaveCount(2);
  await app.addFiles('paste', [cat]);
  await expect(app.text.locator('.missing')).toHaveCount(0);
  await expect(inText(app)).toHaveCount(3);

  await app.openView('Files');
  await expect(app.list).toHaveCount(1);
  await expect(app.list).toContainText('PNG picture');
  await expect(app.list).not.toContainText('Not used');
  await app.list.getByRole('link').click();
  const file = app.page.getByRole('region', { name: 'File', exact: true });
  await expectPicture(file.locator('img'), 900);

  await file.getByRole('textbox', { name: 'Name' }).fill('Tom (asleep)');
  await app.page.keyboard.press('Enter');
  await expect(app.page.getByText('Renamed to “Tom (asleep).png”')).toBeVisible();
  await expect(app.page.getByText('Links to it were updated in 1 note.')).toBeVisible();
  await file.getByRole('button', { name: 'Attachments' }).click();
  await app.page.getByRole('dialog').getByRole('button', { name: 'No folder' }).click();

  await file.getByRole('region', { name: 'Used in' }).getByRole('link', { name: 'Pets' }).click();
  await expect(app.title).toHaveValue('Pets');
  await expect(inText(app)).toHaveCount(3);
  expect(await app.source()).toBe(
    'My cat ![](Tom%20%28asleep%29.png) and ![[Tom (asleep).png]]\n\n![](Tom%20%28asleep%29.png)\n\n',
  );
});

test('keeps files as long as someone may need them', async ({ app }) => {
  await app.write('Pets');
  await app.addFiles('paste', [cat]);
  await expectPicture(inText(app), 900);
  await app.openView('Files');
  await app.list.click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await expect(app.page.getByText('1 note uses it.')).toBeVisible();
  await app.page.getByRole('button', { name: 'Undo' }).click();
  await expect(app.list).toHaveCount(1);

  // The note goes, and its picture with it, but not before the trash is emptied.
  await app.openView('All notes');
  await app.list.filter({ hasText: 'Pets' }).click({ button: 'right' });
  await app.page.getByRole('menuitem', { name: 'Move to trash' }).click();
  await app.openView('Files');
  await expect(app.list).toHaveCount(1);
  await app.openView('Trash');
  await app.page.getByRole('button', { name: 'Empty trash' }).click();
  const question = app.page.getByRole('alertdialog');
  await expect(question).toContainText('together with 1 file that only these notes use');
  await question.getByRole('button', { name: 'Empty trash' }).click();
  await expect(app.sidebar.getByRole('link', { name: /^Files/ })).toHaveCount(0);
});

test('brings pictures to a second device', async ({ app, google, newDevice }) => {
  await app.connect();
  await app.write('Pets');
  await app.addFiles('paste', [cat, report]);
  await expectPicture(inText(app), 900);
  await app.syncNow();
  const stored = [...google.drive.files.values()].find(({ name }) => name === 'cat.png');
  expect(stored?.mimeType).toBe('image/png');
  expect(Buffer.from(stored?.content ?? '').equals(cat.data)).toBe(true);

  const phone = await newDevice();
  await phone.open();
  await phone.connect();
  await phone.openNote('Pets');
  await expectPicture(inText(phone), 900);

  // From now on it is on this device as well.
  const downloads: string[] = [];
  phone.page.on('request', (request) => {
    if (request.url().includes(`/${stored?.id}?alt=media`)) downloads.push(request.url());
  });
  await phone.page.reload();
  await expectPicture(inText(phone), 900);
  await phone.synced();
  expect(downloads).toEqual([]);
});

test('waits for pictures before it prints', async ({ app }) => {
  await app.write('Pets', `${'text\n\n'.repeat(200)}`);
  await app.page.keyboard.press('Control+End');
  await app.addFiles('paste', [cat]);
  await expectPicture(inText(app), 900);
  await app.page.reload();
  await expect(app.title).toHaveValue('Pets');
  await app.page.evaluate(() => {
    window.print = () => {
      const images = [...document.querySelectorAll<HTMLImageElement>('.embed img')];
      const shown = images.filter((image) => image.checkVisibility());
      document.title = `Printed ${shown.map((image) => image.naturalWidth).join()}`;
    };
  });
  await app.page.keyboard.press('Control+p');
  await expect(app.page).toHaveTitle('Printed 900');
  await expect(app.text).toBeVisible();
});
