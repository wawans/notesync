import { type Device, expect, test } from './fixtures.ts';

const LONG = 'text\n\n'.repeat(60);

const suggestions = (app: Device) => app.page.getByRole('listbox').getByRole('option');

/** How far below the upper edge of the page something is. */
async function distanceFromTop(app: Device, text: string): Promise<number> {
  const heading = app.note.getByText(text, { exact: true }).locator('visible=true').last();
  const page = app.note.locator('.note-page:visible').last();
  const [a, b] = await Promise.all([heading.boundingBox(), page.boundingBox()]);
  return (a?.y ?? Number.NaN) - (b?.y ?? 0);
}

test('suggests notes and headings after two brackets', async ({ app }) => {
  await app.write('Shopping list', '## Fruit\n\n## Fish & more\n');
  await app.write('Travel plan');
  await app.write('Today', '');
  await app.page.keyboard.type('Go [[');
  // What was used last comes first.
  await expect(suggestions(app)).toHaveText([
    'Travel plan',
    'Shopping list',
    'Welcome to NoteSync',
  ]);
  await app.page.keyboard.type('shop');
  await expect(suggestions(app)).toHaveCount(1);
  await app.page.keyboard.press('Enter');
  await app.page.keyboard.type(', then [[shopping list#fi');
  await expect(suggestions(app)).toHaveText(['Fish & more']);
  await app.page.keyboard.press('Tab');
  await app.page.keyboard.type(' and rest.\nDone');
  expect(await app.source()).toBe(
    'Go [[Shopping list]], then [[Shopping list#Fish & more]] and rest.\nDone',
  );

  // The menu does the same for those who don't know the brackets.
  await app.page.keyboard.type(' ');
  await app.note.getByRole('button', { name: 'Insert' }).click();
  await app.page.getByRole('menuitem', { name: 'Link to a note' }).click();
  await expect(suggestions(app).first()).toHaveText('Travel plan');
  await app.page.keyboard.press('Enter');
  expect(await app.source()).toMatch(/Done \[\[Travel plan\]\]$/);

  // Elsewhere, Enter still ends the line.
  await app.page.keyboard.type('\nx [[nothing like this\ny');
  expect(await app.source()).toMatch(/\nx \[\[nothing like this\ny$/);
});

test('keeps links right when a note gets another title or folder', async ({ app }) => {
  await app.write('Plan', 'My plan');
  await app.write('Today', 'See [[Plan]] and [this](Plan.md).');
  await app.write('Tomorrow', 'See [[Plan|the plan]].');
  await app.openNote('Plan');
  await app.title.fill('Better plan');
  // Not after every letter, but once it is done.
  await app.page.keyboard.press('Enter');
  await expect(app.page.getByText('Links to this note were updated in 2 notes.')).toBeVisible();

  await app.note.getByRole('button', { name: 'No folder' }).click();
  const dialog = app.page.getByRole('dialog', { name: 'Move the note to' });
  await dialog.getByRole('textbox').fill('Archive');
  await app.page.keyboard.press('Enter');
  await expect(app.page.getByText('Moved to “Archive”')).toBeVisible();

  const links = app.note.getByRole('region', { name: 'Linked from' }).getByRole('link');
  await expect(links).toHaveText(['Tomorrow', 'Today']);
  await links.filter({ hasText: 'Today' }).click();
  await expect(app.title).toHaveValue('Today');
  expect(await app.source()).toBe('See [[Better plan]] and [this](Archive/Better%20plan.md).');
  await app.view('Preview');
  await app.preview.getByRole('link', { name: 'this' }).click();
  await expect(app.note.getByRole('heading', { name: 'Better plan' })).toBeVisible();
});

test('goes to the heading that a link names', async ({ app }) => {
  await app.write('Long', `${LONG}## Far below\n\n${LONG}`);
  await app.write('Start', '[[Long#Far below|there]] and [again](Long.md#far-below)');
  await app.view('Preview');
  await app.preview.getByRole('link', { name: 'there' }).click();
  await expect.poll(() => distanceFromTop(app, 'Far below')).toBeLessThan(80);
  expect(await distanceFromTop(app, 'Far below')).toBeGreaterThanOrEqual(-5);

  await app.view('Visual');
  await app.openNote('Start');
  await app.text.getByText('again').click();
  await app.note.getByRole('button', { name: /^Open/ }).click();
  await expect(app.title).toHaveValue('Long');
  await expect.poll(() => distanceFromTop(app, 'Far below')).toBeLessThan(80);
  expect(await distanceFromTop(app, 'Far below')).toBeGreaterThanOrEqual(-5);
});

test('shows a note inside of another one, and keeps it up to date', async ({ app }) => {
  await app.write('Steps', 'Intro\n\n## First\n\n- [ ] boil water\n\n## Second\n\nenjoy');
  await app.write('Tea', 'How to:\n\n![[Steps#First]]\n\nSee ![[Tea]] too.');
  await expect(app.text.locator('.embed-text').first()).toContainText('boil water');
  await expect(app.text.locator('.embed-text').first()).not.toContainText(/Intro|enjoy/);
  // Not even a note that contains itself goes on forever.
  await expect(app.text.locator('.embed-text')).toHaveCount(2);

  await app.view('Preview');
  const inner = app.page.locator('.prose .embed-text');
  await expect(inner.first()).toContainText('boil water');
  await app.preview.getByRole('button', { name: 'Steps' }).first().click();
  await expect(app.note.getByRole('heading', { name: 'Steps' })).toBeVisible();
  await app.preview.getByRole('checkbox').click();
  await app.openNote('Tea');
  await expect(inner.first().getByRole('checkbox')).toBeChecked();
});

test('comes back to where someone was, even after looking at a file', async ({ app }) => {
  await app.write('Long', `${LONG}here\n\n${LONG}`);
  const page = app.note.locator('.note-page').first();
  await app.text.getByText('text').first().click();
  await app.page.keyboard.type('changed ');
  await page.evaluate((element) => {
    element.scrollTop = 1500;
  });
  await app.page.waitForTimeout(200);
  const top = await page.evaluate((element) => element.scrollTop);

  await app.addFiles(
    'paste',
    [{ name: 'a.txt', type: 'text/plain', data: Buffer.from('What is in it') }],
    { target: app.text },
  );
  await expect(app.text).toContainText('a.txt');
  await app.openView('Files');
  await app.list.getByRole('link').click();
  await expect(app.page.getByText('What is in it')).toBeVisible();
  await app.page.goBack();
  await app.page.goBack();
  await expect(app.title).toHaveValue('Long');
  expect(top).toBeGreaterThan(1000);

  // The editor is another one now, but nothing is lost, not even the way back.
  await app.text.focus();
  await app.page.keyboard.press('Control+z');
  await app.page.keyboard.press('Control+z');
  expect(await app.source()).not.toMatch(/a\.txt|changed/);
});
