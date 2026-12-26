import { type Device, expect, test } from './fixtures.ts';

test('uploads notes as Markdown files and brings them to a second device', async ({
  app,
  newDevice,
  google,
}) => {
  await app.write('Shopping', '- milk\n- eggs');
  await app.connect();
  expect(google.drive.paths()).toEqual([
    'NoteSync/',
    'NoteSync/Shopping.md',
    'NoteSync/Welcome to NoteSync.md',
  ]);
  expect(google.drive.find('Shopping.md').content).toBe('- milk\n- eggs');

  const phone = await newDevice();
  await phone.open();
  await phone.connect();
  await expect(phone.list).toHaveCount(2);
  await phone.openNote('Shopping');
  await phone.text.press('Control+End');
  await phone.page.keyboard.type('\nbread');
  await phone.synced();
  expect(google.drive.find('Shopping.md').content).toBe('- milk\n- eggs\n- bread');

  await app.syncNow();
  await app.openNote('Shopping');
  await expect(app.text).toContainText('bread');
});

test('takes over what was changed in Google Docs, but not the layout', async ({
  app,
  newDevice,
  google,
}) => {
  await app.write('Shopping', 'Milk\nBread\n\n```\n1  2\n```');
  await app.connect();
  google.drive.write('Shopping.md', 'Milk Rye bread\n\n&nbsp;\n\n```\n1  2\n```');

  // This one has never seen the note as it was before.
  const phone = await newDevice();
  await phone.open();
  await phone.connect();
  await phone.openNote('Shopping');
  expect(await phone.source()).toBe('Milk\nRye bread\n\n```\n1  2\n```');
  await app.syncNow();
  await app.openNote('Shopping');
  expect(await app.source()).toBe(await phone.source());
});

test.describe('two people typing in the same note at the same time', () => {
  let phone: Device;

  test.beforeEach(async ({ app, newDevice }) => {
    await app.write('Plan', 'first\n\nsecond\n\nthird');
    await app.connect();
    // The way to Google and back ends where it began.
    await expect(app.title).toHaveValue('Plan');
    phone = await newDevice();
    await phone.open();
    await phone.connect();
    await phone.openNote('Plan');
    // Neither of them sees the other's change while typing.
    await phone.setOffline(true);
  });

  test('is merged when they are in different places', async ({ app }) => {
    await phone.text.press('Control+End');
    await phone.page.keyboard.type(' from the phone');
    await app.text.press('Control+Home');
    await app.page.keyboard.type('Laptop: ');
    await app.syncNow();
    await phone.setOffline(false);
    await phone.syncNow();
    await app.syncNow();
    expect(await app.source()).toBe('Laptop: first\n\nsecond\n\nthird from the phone');
    expect(await phone.source()).toBe(await app.source());
  });

  test('keeps both versions when it is the same line', async ({ app, google }) => {
    await phone.text.press('Control+Home');
    await phone.page.keyboard.type('Phone ');
    await app.text.press('Control+Home');
    await app.page.keyboard.type('Desk ');
    await app.syncNow();
    await phone.setOffline(false);
    await phone.syncNow();
    await expect(phone.page.getByText('“Plan” was changed in two places at once')).toBeVisible();
    await app.syncNow();
    await expect(app.list.filter({ hasText: /Plan \(conflict/ })).toHaveCount(1);
    const texts = google.drive
      .paths()
      .filter((path) => path.includes('Plan'))
      .map((path) => google.drive.find(path.split('/')[1] ?? ''))
      .map(({ id }) => google.drive.read(id).split('\n')[0]);
    expect(texts.sort()).toEqual(['Desk first', 'Phone first']);
  });
});

test('keeps working offline and catches up later', async ({ app, google }) => {
  await app.connect();
  await app.setOffline(true);
  await app.write('On the train', 'No signal here');
  await app.page.keyboard.press('Control+s');
  await expect(app.status).toHaveText('Offline, changes are kept');
  await expect(app.page.getByLabel('Not in Google Drive yet')).toHaveCount(1);
  await expect(app.note.getByText('Saved on this device')).toBeVisible();

  await app.setOffline(false);
  await app.synced();
  expect(google.drive.find('On the train.md').content).toBe('No signal here');
});

test('asks to sign in again when Google ends the session, without losing changes', async ({
  app,
  google,
}) => {
  await app.connect();
  google.drive.validTokens.clear();
  google.isGrantValid = false;
  await app.write('Later', 'still here');
  await expect(app.status).toHaveText('Sign in to Google again', { timeout: 10_000 });

  google.drive.validTokens.add('token');
  await app.page.keyboard.press('Control+s');
  await expect(app.page.getByText('Saved on this device, but not in Google Drive.')).toBeVisible();
  await app.page.getByRole('button', { name: 'Why?' }).click();
  const dialog = app.page.getByRole('dialog');
  await expect(dialog.getByText('ada@example.com')).toBeVisible();
  await dialog.getByRole('button', { name: 'Sign in again' }).click();
  await app.synced();
  expect(google.drive.find('Later.md').content).toBe('still here');
});

test('explains what happened when the sign-in is not completed', async ({ app, google }) => {
  google.consent = 'deny';
  await app.sidebar.getByRole('button', { name: 'Connect Google Drive' }).click();
  await app.page.getByRole('dialog').getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(app.page.getByText('Google Drive was not connected')).toBeVisible();
  await expect(app.status).toHaveText('Connect Google Drive');
  expect(new URL(app.page.url()).search).toBe('');
});

test('leads to the page that solves the problem when Google names one', async ({ app, google }) => {
  google.drive.fault = () => 403;
  await app.sidebar.getByRole('button', { name: 'Connect Google Drive' }).click();
  await app.page.getByRole('dialog').getByRole('button', { name: 'Connect Google Drive' }).click();
  await expect(app.status).toHaveText('Sync failed, will try again');
  await app.status.click();
  const dialog = app.page.getByRole('dialog');
  await expect(dialog.getByText('Google Drive API has not been used')).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'https://console' })).toHaveAttribute(
    'href',
    'https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123',
  );
  google.drive.fault = () => null;
  await dialog.getByRole('button', { name: 'Sync now' }).click();
  await expect(dialog.getByText('Last synced: just now')).toBeVisible();
});

test('disconnects, with or without the notes on this device', async ({ app, google }) => {
  await app.write('Private', 'text');
  await app.connect();
  const disconnect = async (removeNotes: boolean) => {
    await app.sidebar.getByRole('button', { name: 'Settings' }).click();
    await app.page.getByRole('button', { name: 'Disconnect…' }).click();
    const question = app.page.getByRole('alertdialog');
    if (removeNotes) await question.getByLabel('Also remove all notes from this device').click();
    await question.getByRole('button', { name: 'Disconnect' }).click();
    await expect(app.status).toHaveText('Connect Google Drive');
  };

  await disconnect(false);
  await expect(app.list).toHaveCount(2);
  // The same account again: nothing is duplicated.
  await app.connect();
  await expect(app.list).toHaveCount(2);
  expect(google.drive.paths()).toHaveLength(3);

  await disconnect(true);
  await expect(app.list).toHaveCount(0);
  expect(google.drive.paths()).toHaveLength(3);
  await app.connect();
  await expect(app.list).toHaveCount(2);
});

test('asks before mixing the notes of two Google accounts', async ({ app, google }) => {
  await app.write('From Ada', 'text');
  await app.connect();
  google.drive.account = { permissionId: 'account-2', emailAddress: 'grace@example.com' };
  google.drive.remove('NoteSync');
  await app.open();

  const question = app.page.getByRole('alertdialog', { name: 'Different Google account' });
  await expect(question).toContainText('belong to ada@example.com');
  await expect(question).toContainText('signed in as grace@example.com');
  expect(google.drive.paths()).toEqual([]);

  await question.getByRole('button', { name: 'Take these notes along' }).click();
  await app.synced();
  expect(google.drive.paths()).toContain('NoteSync/From Ada.md');
});

test('never deletes notes because the folder in Drive is gone', async ({ app, google }) => {
  await app.write('Precious', 'text');
  await app.connect();
  google.drive.trash(google.drive.find('NoteSync').id);
  await app.page.keyboard.press('Control+s');

  const question = app.page.getByRole('alertdialog', {
    name: 'The folder in Google Drive is gone',
  });
  await expect(question).toBeVisible();
  await expect(app.list).toHaveCount(2);
  await question.getByRole('button', { name: 'Create the folder again' }).click();
  await app.synced();
  expect(google.drive.paths()).toContain('NoteSync/Precious.md');
});
