import { SHOP_ENV } from '../support/shop.ts';
import { type Device, expect, test } from './fixtures.ts';

const openSettings = async ({ sidebar, page }: Device) => {
  await sidebar.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
};

test.describe('with 3 free notes', () => {
  test.use({
    env: SHOP_ENV,
    offers: { currency: 'usd', freeNotes: 3, yearly: 19, once: 39 },
  });

  test('stops new notes at the limit, and lets people buy more room', async ({ app }) => {
    const { page } = app;
    // With the note that says welcome, there are three.
    await app.write('First');
    await app.write('Second');
    await page.keyboard.press('Alt+n');
    const dialog = page.getByRole('dialog', { name: 'Your free notes are used up' });
    await expect(dialog).toContainText('You have 3 notes, and the free plan holds 3.');
    await expect(dialog).toContainText('A plan costs $19 a year or $39 once.');
    await expect(app.list).toHaveCount(3);

    // Plans belong to an account, so there has to be one.
    await dialog.getByRole('button', { name: 'Connect Google Drive' }).click();
    await app.synced();
    await page.keyboard.press('Alt+n');
    await dialog.getByRole('button', { name: '$39 once' }).click();
    await expect(page.getByRole('heading', { name: 'Checkout, light' })).toBeVisible();
    await page.getByRole('link', { name: 'Pay' }).click();
    await expect(page.getByText('Thank you! There is room for as many notes')).toBeVisible();
    // Back at the note that was open before.
    await expect(app.title).toHaveValue('Second');

    await app.write('Third');
    await expect(app.list).toHaveCount(4);
    await openSettings(app);
    await expect(page.getByText('You have bought it for good.')).toBeVisible();
  });

  test('never stands in the way of what is there already', async ({ app }) => {
    const { page } = app;
    await app.write('First');
    await app.write('Second', 'A link to [[Something new]]');
    await app.view('Preview');
    await app.preview.getByText('Something new').click();
    await page.getByRole('button', { name: 'Create it' }).click();
    const dialog = page.getByRole('dialog', { name: 'Your free notes are used up' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    await app.view('Visual');
    await app.text.press('Control+End');
    await page.keyboard.type(', and more');
    expect(await app.source()).toBe('A link to [[Something new]], and more');

    // Whole folders can come in at any time.
    await openSettings(app);
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Import files…' }).click();
    await (await chooser).setFiles(
      ['One.md', 'Two.md'].map((name) => ({
        name,
        mimeType: 'text/markdown',
        buffer: Buffer.from(name),
      })),
    );
    await expect(app.list).toHaveCount(5);
  });

  test('makes room when a note goes to the trash', async ({ app }) => {
    await app.write('First');
    await app.write('Second');
    await app.note.getByRole('button', { name: 'More' }).click();
    await app.page.getByRole('menuitem', { name: 'Move to trash' }).click();
    await expect(app.list).toHaveCount(2);
    await app.write('Third');
    await expect(app.list).toHaveCount(3);
  });

  test('lets nobody wait who has no connection', async ({ app }) => {
    await app.write('First');
    await app.write('Second');
    await app.setOffline(true);
    await app.write('An idea on the train');
    await expect(app.list).toHaveCount(4);
  });

  test('shows a yearly plan, and the way to its invoices', async ({ app, polar }) => {
    const { page } = app;
    await app.connect();
    await openSettings(app);
    await expect(page.getByText('The free plan. You have 1 of 3 notes.')).toBeVisible();
    await page.getByRole('button', { name: 'Get more room…' }).click();
    await page.getByRole('button', { name: '$19 a year' }).click();
    await page.getByRole('link', { name: 'Back' }).click();
    await expect(app.sidebar).toBeVisible();
    await openSettings(app);
    await page.getByRole('button', { name: 'Get more room…' }).click();
    await page.getByRole('button', { name: '$19 a year' }).click();
    await page.getByRole('link', { name: 'Pay' }).click();
    await expect(page.getByText('Thank you!')).toBeVisible();

    await openSettings(app);
    await expect(page.getByText('Your plan renews on')).toBeVisible();
    await page.getByRole('button', { name: 'Invoices, card, or cancel' }).click();
    // They cancel it there.
    const [subscription] = polar.subscriptions;
    if (subscription) subscription.cancel_at_period_end = true;
    await page.getByRole('link', { name: 'Back' }).click();
    await expect(app.sidebar).toBeVisible();
    await openSettings(app);
    await expect(page.getByText('Your plan ends on')).toBeVisible();
  });

  test('knows a plan that was bought on another device', async ({ app, newDevice }) => {
    await app.connect();
    await openSettings(app);
    await app.page.getByRole('button', { name: 'Get more room…' }).click();
    await app.page.getByRole('button', { name: '$39 once' }).click();
    await app.page.getByRole('link', { name: 'Pay' }).click();
    await expect(app.page.getByText('Thank you!')).toBeVisible();

    const phone = await newDevice();
    await phone.open();
    await phone.write('First');
    await phone.write('Second');
    await phone.connect();
    await phone.write('Third');
    await phone.write('Fourth');
    await expect(phone.list).toHaveCount(5);
  });
});

test.describe('for the one who runs it', () => {
  test.use({ env: SHOP_ENV });

  test('has a place to set the prices', async ({ app, google, newDevice, server }) => {
    const { page } = app;
    google.drive.account = { permissionId: 'boss', emailAddress: SHOP_ENV.ADMIN_EMAIL };
    await app.connect();
    await openSettings(app);
    await expect(page.getByText('Nothing is for sale yet, and nobody has a limit.')).toBeVisible();
    await page.getByRole('button', { name: 'Set the prices…' }).click();

    const dialog = page.getByRole('dialog', { name: 'Prices' });
    await expect(dialog).toContainText('no money changes hands');
    const yearly = dialog.getByLabel('Price for one year');
    const once = dialog.getByLabel('Price for paying once');
    await expect(yearly).toHaveValue('19');
    await expect(once).toHaveValue('39');
    await expect(dialog.getByLabel('Free notes')).toHaveValue('50');

    await yearly.fill('0');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByRole('alert')).toHaveText('A price has to be more than zero.');
    // Many people write decimals with a comma.
    await yearly.fill('24,50');
    await once.fill('');
    await dialog.getByLabel('Currency').selectOption('eur');
    await dialog.getByLabel('Free notes').fill('2');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('The prices are saved.')).toBeVisible();

    const home = await app.context.newPage();
    await home.goto(server.url);
    await expect(home.getByRole('table')).toContainText('€24.50 a year');
    await expect(home.getByText('Free for up to 2 notes.')).toBeVisible();
    await home.close();

    // They find the same again next time.
    await openSettings(app);
    await page.getByRole('button', { name: 'Set the prices…' }).click();
    await expect(yearly).toHaveValue('24.5');
    await expect(once).toHaveValue('');
    await expect(dialog.getByLabel('Currency')).toHaveValue('eur');

    // And everyone else gets to know the limit, but not the prices behind the scenes.
    google.drive.account = { permissionId: 'ada', emailAddress: 'ada@example.com' };
    const other = await newDevice();
    await other.open();
    await other.connect();
    await openSettings(other);
    await expect(other.page.getByText('of 2 notes')).toBeVisible();
    await expect(other.page.getByRole('button', { name: 'Set the prices…' })).toHaveCount(0);
  });
});

test('is not a topic in a copy of one’s own', async ({ app }) => {
  await app.connect();
  await openSettings(app);
  const headings = await app.page.getByRole('dialog').getByRole('heading').allTextContents();
  expect(headings).not.toContain('Plan');
  expect(headings).not.toContain('Prices');
  await expect(app.page.getByRole('link', { name: 'source code' })).toBeVisible();
  await expect(app.page.getByRole('link', { name: 'terms' })).toHaveCount(0);
});
