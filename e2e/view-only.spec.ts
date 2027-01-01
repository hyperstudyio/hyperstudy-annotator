// A view-only bundle (BundleSource.readOnly): a page that shows finished annotations, or a viewer who may not change
// them. Everything can be looked at and played; nothing offers an edit, and nothing is written. On the synthetic
// bundle, so this runs in CI. The log is put in the browser's storage before the page opens, as a host's store would
// hold it.
import { expect, test, type Page } from '@playwright/test';
import { openSynthetic } from './synthetic';

const KEY = `hyperstudy-annotator:corrections:${'e'.repeat(64)}`;
const LOG = [
  { op: 'person.rename', person: 'person:Person A', name: 'Coach Taylor' },
  { op: 'annotation.type', type: { id: 'type:scenes', name: 'Scenes', kind: 'text', target: 'scene', options: [] } },
  { op: 'annotation.add', note: { id: 'note:1', type: 'type:scenes', start: 2, end: 8, value: 'the team arrives', person: null } },
];
async function open(page: Page, { viewOnly = true } = {}) {
  await page.addInitScript(([key, log]) => { if (!localStorage.getItem(key)) localStorage.setItem(key, log); }, [KEY, JSON.stringify(LOG)] as const);
  await openSynthetic(page, { speech: true, query: viewOnly ? '&view-only' : '' });
}
const stored = (page: Page) => page.evaluate((key) => localStorage.getItem(key), KEY);
const note = (page: Page) => page.locator('.bar[data-key="note:1"]');

test('a view-only bundle shows its annotations and offers no way to change them', async ({ page }) => {
  await open(page);
  const before = await stored(page);

  // the panel: no Review tab (where the machine's calls are settled), and an annotation is read, not edited
  await expect(page.getByRole('button', { name: 'Inspect', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toHaveCount(0);
  await note(page).scrollIntoViewIfNeeded();
  await note(page).click();
  const panel = page.locator('.drawer-panel');
  await expect(panel.getByRole('heading', { name: /Scenes/ })).toBeVisible();
  await expect(panel).toContainText('the team arrives');
  await expect(panel.getByRole('button', { name: 'Delete' })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /playhead/ })).toHaveCount(0);
  await expect(panel.locator('input, textarea:not([readonly]), select')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'play' })).toBeVisible();   // looking is still offered

  // the timeline: no new type, no menu on a double-click, and a type's name is not a button
  await expect(page.getByRole('button', { name: 'New annotation type', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Annotation type/ })).toHaveCount(0);
  await note(page).dblclick();
  await expect(page.locator('.note-menu')).toHaveCount(0);
  expect(await note(page).getAttribute('title')).not.toMatch(/drag|double-click/);

  // the keys that edit do nothing: delete, annotate, mark a span, undo
  await note(page).click();
  for (const key of ['Backspace', 'a', '[', ']', 'ControlOrMeta+z', 'j']) await page.keyboard.press(key);
  await expect(note(page)).toBeVisible();
  await expect(page.locator('.bar[data-key^="note:"]')).toHaveCount(1);

  // a drag across the annotation row adds nothing; a drag on the annotation does not move it
  const box = (await note(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  expect(await note(page).getAttribute('data-start')).toBe('2');

  // names are not renamed: on the timeline, and in the People tab
  await page.getByRole('button', { name: 'People', exact: true }).click();
  const name = panel.locator('.name', { hasText: 'Coach Taylor' });
  await expect(name).toBeVisible();
  await name.dblclick();
  await expect(page.getByLabel('New name')).toHaveCount(0);
  await expect(panel).not.toContainText('rename');

  // an utterance: its words are read, and who speaks is not a choice
  await page.locator('.bar[data-key="utt:0"]').first().click();
  await page.getByRole('button', { name: 'Inspect', exact: true }).click();
  await expect(panel.getByLabel('Transcript')).toHaveJSProperty('readOnly', true);
  await expect(panel.getByLabel('Someone else is speaking')).toHaveCount(0);
  await expect(panel.locator('.chip').first()).toBeDisabled();

  expect(await stored(page)).toBe(before);   // after all of it, the log is as it was
});

test('the same bundle, not view-only, still offers its edits', async ({ page }) => {
  await open(page, { viewOnly: false });
  await expect(page.getByRole('button', { name: 'Review', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New annotation type', exact: true })).toBeVisible();
  await note(page).scrollIntoViewIfNeeded();
  await note(page).click();
  await expect(page.locator('.drawer-panel').getByRole('button', { name: 'Delete' })).toBeVisible();
});
