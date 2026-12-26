import { png } from '../support/png.ts';
import { type Device, expect, test } from './fixtures.ts';

const FOLDER = 'application/vnd.google-apps.folder';

/** Goes the whole way: from the settings to Google, and back with the files that were picked. */
async function openFromDrive({ page, sidebar }: Device): Promise<void> {
  await sidebar.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Open files from Drive…' }).click();
}

const menu = async ({ page, note }: Device, entry: string) => {
  await note.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: entry }).click();
};

test('opens a file that is elsewhere in Drive, and leaves it there', async ({
  app,
  newDevice,
  google,
}) => {
  const { drive } = google;
  const project = drive.add({ name: 'Project', mimeType: FOLDER });
  const readme = drive.add({ name: 'README.md', parent: project.id, content: '# Hello\n' });
  drive.hidden.add(readme.id);
  await app.write('Plan', 'a plan');
  await app.connect();
  await expect(app.sidebar.getByRole('link', { name: 'Elsewhere in Drive' })).toHaveCount(0);

  google.picks = [readme.id];
  await openFromDrive(app);
  await expect(app.page.getByText('Opened “README”')).toBeVisible();
  await expect(app.title).toHaveValue('README');
  await expect(app.page.getByText('your changes are saved there')).toBeVisible();
  // Google shows the files of the right account, and does not use up another sign-in.
  expect(google.visited.get('login_hint')).toBe('ada@example.com');
  expect(google.visited.get('access_type')).toBe('online');

  await app.text.press('Control+End');
  await app.page.keyboard.type('From NoteSync');
  await app.synced();
  expect(drive.find('README.md').content).toBe('# Hello\nFrom NoteSync');
  expect(drive.paths()).toEqual([
    'NoteSync/',
    'NoteSync/Plan.md',
    'NoteSync/Welcome to NoteSync.md',
    'Project/',
    'Project/README.md',
  ]);

  const phone = await newDevice();
  await phone.open();
  await phone.connect();
  await phone.openView('Elsewhere in Drive');
  await expect(phone.list).toHaveCount(1);
  await phone.openNote('README');
  const link = phone.note.getByRole('link', { name: 'Elsewhere in Drive' });
  await expect(link).toHaveAttribute('href', `https://drive.google.com/file/d/${readme.id}/view`);
});

test('deleting it here leaves the file in Drive, from where it can be opened again', async ({
  app,
  google,
}) => {
  const { drive } = google;
  const readme = drive.add({ name: 'README.md', content: 'hello' });
  await app.connect();
  google.picks = [readme.id];
  await openFromDrive(app);
  await expect(app.title).toHaveValue('README');

  await menu(app, 'Move to trash');
  await expect(app.page.getByText('The file itself stays in Google Drive.')).toBeVisible();
  await app.openView('Trash');
  await app.openNote('README');
  await app.note.getByRole('button', { name: 'Remove from NoteSync' }).click();
  await app.page.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(app.list).toHaveCount(0);
  await app.syncNow();
  expect(drive.find('README.md').trashed).toBe(false);

  await openFromDrive(app);
  await expect(app.title).toHaveValue('README');
  await expect(app.text).toContainText('hello');
});

test('shows several files in the folder that was open, and tells about the rest', async ({
  app,
  google,
}) => {
  const { drive } = google;
  const first = drive.add({ name: 'One.md', content: 'one' });
  const second = drive.add({ name: 'Two.txt', content: 'two', mimeType: 'text/plain' });
  const content = new Uint8Array(png(8, 8, [200, 80, 40]));
  const picture = drive.add({ name: 'cat.png', content, mimeType: 'image/png' });
  const table = drive.add({ name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet' });
  await app.connect();
  await app.sidebar.getByRole('button', { name: 'New folder' }).click();
  await app.page.keyboard.type('Work');
  await app.page.keyboard.press('Enter');
  await expect(app.page.getByRole('region', { name: 'Work' })).toBeVisible();

  google.picks = [first.id, second.id, picture.id, table.id];
  await openFromDrive(app);
  await expect(app.page.getByText('Opened 2 notes and 1 file')).toBeVisible();
  await expect(app.page.getByText('but not “Budget”')).toBeVisible();
  await expect(app.page.getByRole('region', { name: 'Work' })).toBeVisible();
  await expect(app.list).toHaveCount(3);
  await app.synced();
  expect(drive.paths()).toEqual([
    'Budget',
    'NoteSync/',
    'NoteSync/Welcome to NoteSync.md',
    'NoteSync/Work/',
    'One.md',
    'Two.txt',
    'cat.png',
  ]);
});

test('makes a note of a Google document, with its pictures', async ({ app, google }) => {
  const { drive } = google;
  const picture = png(80, 60, [200, 80, 40]).toString('base64');
  const document = drive.add({
    name: 'Trip',
    mimeType: 'application/vnd.google-apps.document',
    content: `# Day one {#day-one}\n\nBy train \\- then by boat.\n\n![A boat][image1]\n\n[image1]: <data:image/png;base64,${picture}>\n`,
  });
  await app.connect();
  google.picks = [document.id];
  await openFromDrive(app);
  await expect(app.page.getByText('“Trip” is a copy of a Google document')).toBeVisible();
  await expect(app.title).toHaveValue('Trip');
  await expect(app.text).toContainText('By train - then by boat.');
  await expect(app.text.getByRole('img', { name: 'A boat' })).toBeVisible();
  await expect(app.sidebar.getByRole('link', { name: 'Elsewhere in Drive' })).toHaveCount(0);

  await app.synced();
  expect(drive.find('Trip.md').content).toBe(
    '# Day one\n\nBy train - then by boat.\n\n![A boat](Attachments/Trip%201.png)',
  );
  expect(drive.paths()).toEqual([
    'NoteSync/',
    'NoteSync/Attachments/',
    'NoteSync/Attachments/Trip 1.png',
    'NoteSync/Trip.md',
    'NoteSync/Welcome to NoteSync.md',
    'Trip',
  ]);
});

test('comes back to where it was when nothing is picked', async ({ app, google }) => {
  await app.write('Plan', 'a plan');
  await app.connect();
  await expect(app.title).toHaveValue('Plan');
  google.consent = 'deny';
  await openFromDrive(app);
  await expect(app.page.getByText('No files were chosen.')).toBeVisible();
  await expect(app.title).toHaveValue('Plan');
  await app.synced();

  // Whoever runs the server may have to do something about it.
  google.consent = 'allow';
  google.picks = [];
  await openFromDrive(app);
  await expect(app.page.getByText('the Google Picker API has to be enabled')).toBeVisible();
  await expect(app.title).toHaveValue('Plan');
});

test('does not end at an error page without a connection', async ({ app }) => {
  await app.connect();
  await app.setOffline(true);
  await openFromDrive(app);
  await expect(app.page.getByText('The server is out of reach.')).toBeVisible();
  await app.setOffline(false);
});
