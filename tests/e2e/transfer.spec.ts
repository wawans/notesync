import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { png } from '../support/png.ts';
import { type Device, expect, test } from './fixtures.ts';

/** What an app like Obsidian leaves on a disk. */
const VAULT: Record<string, string | Uint8Array> = {
  'Home.md': '---\ntags: [start]\n---\n# Home\n\n![[cat.png|40]]\n\nSee [[Plan]].  \n',
  'Projects/Plan.md': 'Back to [[Home]]\n\n![](../Attachments/cat.png)',
  'Projects/Board.canvas': '{"nodes": []}',
  'Attachments/cat.png': png(80, 60, [200, 120, 40]),
  'Attachments/words.txt': 'some\r\nwords',
};

async function writeVault(folder: string): Promise<void> {
  for (const [name, content] of Object.entries({ ...VAULT, '.obsidian/app.json': '{}' })) {
    await mkdir(path.join(folder, path.dirname(name)), { recursive: true });
    await writeFile(path.join(folder, name), content);
  }
}

const asBytes = (content: string | Uint8Array) =>
  Buffer.from(typeof content === 'string' ? strToU8(content) : content);

async function openSettings(app: Device): Promise<void> {
  await app.sidebar.getByRole('button', { name: 'Settings' }).click();
}

async function exportAll(app: Device): Promise<Record<string, Buffer>> {
  await openSettings(app);
  const download = app.page.waitForEvent('download');
  await app.page.getByRole('button', { name: 'Export everything' }).click();
  await app.page.keyboard.press('Escape');
  const files = unzipSync(await readFile(await (await download).path()));
  return Object.fromEntries(Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]));
}

test('brings in a folder from Obsidian and takes it out again unharmed', async ({
  app,
}, testInfo) => {
  const folder = testInfo.outputPath('My vault');
  await writeVault(folder);
  await openSettings(app);
  const chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('button', { name: 'Import a folder…' }).click();
  await (await chooser).setFiles(folder);
  await expect(app.page.getByText('Imported 2 notes and 3 files')).toBeVisible();

  // It shows what came in, with pictures, and links work.
  await expect(app.sidebar.getByRole('link', { name: /^My vault/ })).toBeVisible();
  await app.openNote('Home');
  await app.page.keyboard.press('Control+e');
  const picture = app.preview.getByRole('img');
  await expect(picture).toHaveJSProperty('naturalWidth', 80);
  await expect(picture).toHaveAttribute('width', '40');
  await app.preview.getByRole('link', { name: 'Plan' }).click();
  await expect(app.note.getByRole('heading', { name: 'Plan' })).toBeVisible();
  await expect(app.preview.getByRole('img')).toHaveJSProperty('naturalWidth', 80);

  const files = await exportAll(app);
  const { 'Welcome to NoteSync.md': welcome, ...rest } = files;
  expect(welcome).toBeDefined();
  expect(rest).toEqual(
    Object.fromEntries(
      Object.entries(VAULT).map(([name, content]) => [`My vault/${name}`, asBytes(content)]),
    ),
  );
});

test('brings in an archive, and takes that back', async ({ app }) => {
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(VAULT).map(([name, content]) => [name, new Uint8Array(asBytes(content))]),
    ),
  );
  const add = async () => {
    await openSettings(app);
    const chooser = app.page.waitForEvent('filechooser');
    await app.page.getByRole('button', { name: 'Import files…' }).click();
    const file = { name: 'Backup.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) };
    await (await chooser).setFiles([file]);
  };
  const toast = app.page.getByRole('listitem').filter({ hasText: 'Imported 2 notes and 3 files' });
  const projects = app.sidebar.getByRole('link', { name: /^Projects/ });
  await add();
  await expect(projects).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(projects).toHaveCount(0);
  await expect(app.list).toHaveCount(1);
  await app.openView('Trash');
  await expect(app.list).toHaveCount(5);

  await app.openView('All notes');
  await add();
  await expect(projects).toBeVisible();
  await add();
  await expect(app.page.getByText('Everything is here already')).toBeVisible();
  await expect(app.list).toHaveCount(3);
});

test('can stop a long import', async ({ app }) => {
  await app.page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function () {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      return read.call(this);
    };
  });
  await openSettings(app);
  const chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('button', { name: 'Import files…' }).click();
  await (await chooser).setFiles([
    { name: 'a.md', mimeType: 'text/markdown', buffer: Buffer.from('a') },
    { name: 'b.png', mimeType: 'image/png', buffer: png(10, 10, [0, 0, 200]) },
  ]);
  const toast = app.page.getByRole('listitem').filter({ hasText: 'Importing… 0 %' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Cancel' }).click();
  await expect(app.page.getByText('The import was cancelled. Nothing has changed.')).toBeVisible();
  await expect(app.list).toHaveCount(1);
  await expect(app.page.getByText('Importing…')).toHaveCount(0);
});

test('takes in a folder that is dropped anywhere', async ({ app, browserName }, testInfo) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can drop real files in a test');
  const folder = testInfo.outputPath('Dropped vault');
  await writeVault(folder);
  await app.write('Mine', 'text');
  const drop = async (x: number, y: number) => {
    const session = await app.context.newCDPSession(app.page);
    const data = { items: [], files: [folder], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
      await session.send('Input.dispatchDragEvent', { type, x, y, data });
    }
  };
  // On a note, it would be too much for the note.
  const box = await app.text.boundingBox();
  if (!box) throw new Error('The text can’t be seen');
  await drop(box.x + 20, box.y + 10);
  await expect(app.page.getByText('Imported 2 notes and 3 files')).toBeVisible();
  await expect(app.sidebar.getByRole('link', { name: /^Dropped vault/ })).toBeVisible();
  await app.openNote('Home');
  await app.sidebar.getByRole('link', { name: /^All notes/ }).click();
  await app.openNote('Mine');
  expect(await app.source()).toBe('text');

  await drop(60, 400);
  await expect(app.page.getByText('Everything is here already')).toBeVisible();
});

test('brings in single files, and says what is wrong with others', async ({ app }) => {
  await openSettings(app);
  let chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('button', { name: 'Import files…' }).click();
  await (await chooser).setFiles([
    { name: 'One.md', mimeType: 'text/markdown', buffer: Buffer.from('# One\n\r\ntext') },
  ]);
  await expect(app.page.getByText('Imported 1 note')).toBeVisible();
  await expect(app.title).toHaveValue('One');

  await openSettings(app);
  chooser = app.page.waitForEvent('filechooser');
  await app.page.getByRole('button', { name: 'Import files…' }).click();
  await (await chooser).setFiles([
    { name: 'broken.zip', mimeType: 'application/zip', buffer: Buffer.from('x') },
  ]);
  const toast = app.page.getByRole('listitem').filter({ hasText: 'There is nothing to import' });
  await expect(toast).toContainText('“broken.zip” could not be read.');

  await openSettings(app);
  const download = app.page.waitForEvent('download');
  await app.page.getByRole('button', { name: 'Export everything' }).click();
  expect((await download).suggestedFilename()).toMatch(/^NoteSync[ _]\d{4}-\d{2}-\d{2}\.zip$/);
  const files = unzipSync(await readFile(await (await download).path()));
  expect(Object.keys(files).sort()).toEqual(['One.md', 'Welcome to NoteSync.md']);
  expect(Buffer.from(files['One.md'] ?? []).toString()).toBe('# One\n\ntext');
});
