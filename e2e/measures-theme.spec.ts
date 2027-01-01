// Two things an embedding page gives the viewer: measures over time, drawn as lines on the timeline
// (BundleSource.series), and the light look (`theme`). On the synthetic bundle, so this runs in CI.
import { expect, test, type Page } from '@playwright/test';
import { openSynthetic } from './synthetic';

const SHOTS = process.env.SHOTS;   // a folder to save screenshots in, when looking at the design
// 20 s, a value a second: joy rises 0 to 95; two viewers' heart rates, one with a gap
const SERIES = [
  { id: 'joy', name: 'Joy', unit: '%', range: [0, 100], note: 'mean of the viewers', lines: [{ id: 'mean', name: 'mean', colour: '#ff0000', values: Array.from({ length: 20 }, (_, i) => i * 5) }] },
  { id: 'hr', name: 'Heart rate', lines: [
    { id: 'a', name: 'A', values: Array.from({ length: 20 }, (_, i) => 60 + i) },
    { id: 'b', name: 'B', values: Array.from({ length: 20 }, (_, i) => (i > 7 && i < 12 ? null : 90 - i)) }] },
];
async function open(page: Page, query = '') {
  // by its path: a pattern on the whole address would also match the page's own, which ends with it
  await page.route((url) => url.pathname === '/synthetic/series.json', (route) => route.fulfill({ json: SERIES }));
  await openSynthetic(page, { speech: true, query: `&series=/synthetic/series.json${query}` });
}
const row = (page: Page, id: string) => page.locator(`.lane[data-row="series:${id}"]`);
/** How many pixels of a row's plot are close to a colour. */
const painted = (page: Page, id: string, rgb: [number, number, number]) => row(page, id).locator('canvas').evaluate((c: HTMLCanvasElement, [r, g, b]) => {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && Math.abs(d[i] - r) < 30 && Math.abs(d[i + 1] - g) < 30 && Math.abs(d[i + 2] - b) < 30) n++;
  return n;
}, rgb);
const css = (page: Page, selector: string, prop: string) => page.locator(selector).first().evaluate((el, p) => getComputedStyle(el).getPropertyValue(p).trim(), prop);

test('measures are drawn as lines, a row each, with their values at the playhead', async ({ page }) => {
  await open(page);
  await row(page, 'joy').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-group-header="measures"]')).toContainText('Measures');
  expect(await painted(page, 'joy', [255, 0, 0])).toBeGreaterThan(200);    // the line, in the colour the page named
  expect(await painted(page, 'hr', [255, 0, 0])).toBe(0);                  // and only in its own row

  // the label says each line's value where the playhead is; a click on the row moves the playhead there
  await expect(row(page, 'joy').locator('.values')).toHaveText(/^0%/);
  const body = (await row(page, 'joy').locator('.lane-body').boundingBox())!;
  await page.mouse.click(body.x + body.width / 2, body.y + body.height / 2);   // 10 s
  await expect(row(page, 'joy').locator('.values')).toHaveText(/^(4[89]|5[01])(\.\d+)?%/);   // 5 a second: about 50 at the middle
  await expect(row(page, 'hr').locator('.values')).toHaveText(/A (69|7[01])(\.\d+)?\s*B –/);   // B has a gap there
  expect(await row(page, 'joy').locator('.lane-label').getAttribute('title')).toContain('mean of the viewers');

  // looked at, not edited: nothing to drag or annotate in these rows; the Layers menu can hide them
  await expect(row(page, 'joy').locator('.bar')).toHaveCount(0);
  await page.getByRole('button', { name: 'Layers shown in the timeline' }).click();
  await page.getByRole('dialog', { name: 'Layers shown in the timeline' }).getByLabel('Measures').uncheck();
  await expect(row(page, 'joy')).toHaveCount(0);
});

test('a viewer given no measures has no Measures group, on the timeline or in its Layers menu', async ({ page }) => {
  await openSynthetic(page);
  await expect(page.locator('[data-group-header="measures"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Layers shown in the timeline' }).click();
  await expect(page.getByRole('dialog', { name: 'Layers shown in the timeline' }).getByLabel('Measures')).toHaveCount(0);
});

test('the light look: the viewer, the panels it opens on the page, and what it draws', async ({ page }) => {
  await open(page, '&theme=light');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/light.png` });
  expect(await css(page, '.viewer', 'background-color')).toBe('rgb(255, 255, 255)');
  expect(await css(page, '.viewer', 'color')).toBe('rgb(26, 26, 26)');
  expect(await css(page, '.viewer', 'color-scheme')).toBe('light');
  expect(await css(page, '.timeline', 'background-color')).toBe('rgb(247, 247, 246)');
  // text on the page is dark enough to read on its background everywhere a row names itself
  expect(await css(page, '.lane-label', 'color')).not.toBe('rgb(224, 224, 224)');

  // a panel on the page's body carries the look too
  await page.getByRole('button', { name: 'Layers shown in the timeline' }).click();
  const panel = page.getByRole('dialog', { name: 'Layers shown in the timeline' });
  expect(await panel.evaluate((el) => el.parentElement === document.body && getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
  expect(await panel.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(26, 26, 26)');
  await page.keyboard.press('Escape');

  // what is selected is ringed in dark, not white on white; a plot's faint lines are dark on light
  await page.locator('.bar[data-key="utt:0"]').first().click();
  expect(await css(page, '.bar.selected', 'outline-color')).toBe('rgb(17, 17, 17)');
  await row(page, 'joy').scrollIntoViewIfNeeded();
  expect(await painted(page, 'joy', [255, 0, 0])).toBeGreaterThan(200);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/light-measures.png` });

  // a page's own colours still win over the light look's
  await page.addStyleTag({ content: '.hs-annotator { --color-bg-base: rgb(1, 2, 3); }' });
  expect(await css(page, '.viewer', 'background-color')).toBe('rgb(1, 2, 3)');
});

test('without a theme the viewer is dark, as it was', async ({ page }) => {
  await open(page);
  expect(await css(page, '.viewer', 'background-color')).toBe('rgb(18, 18, 18)');
  expect(await css(page, '.viewer', 'color-scheme')).toBe('dark');
  await page.locator('.bar[data-key="utt:0"]').first().click();
  expect(await css(page, '.bar.selected', 'outline-color')).toBe('rgb(255, 255, 255)');
  await row(page, 'joy').scrollIntoViewIfNeeded();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/dark-measures.png` });
});
