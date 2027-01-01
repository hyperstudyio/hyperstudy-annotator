// A video that is an HLS stream (BundleSource.videoStream): played with hls.js, every request carrying the stream's
// query, as a CDN's signed URL for a whole folder needs. The stream is six seconds of a test pattern
// (e2e/fixtures/stream, made with ffmpeg's testsrc: nothing from a study), served to the page from another origin
// by the test itself, which refuses any request without the signature as the CDN would.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openSynthetic } from './synthetic';

const ORIGIN = 'http://stream.test', SIGNATURE = 'Policy=p&Signature=s&Key-Pair-Id=k';
const TYPES: Record<string, string> = { m3u8: 'application/vnd.apple.mpegurl', ts: 'video/mp2t' };

/** The stream at ORIGIN, for requests that carry SIGNATURE (`accept`: whether it is still good); what was asked for. */
async function serve(page: Page, accept: () => boolean = () => true) {
  const asked: { file: string; signed: boolean }[] = [];
  await page.route(`${ORIGIN}/**`, (route) => {
    const url = new URL(route.request().url()), file = url.pathname.split('/').pop()!;
    const signed = url.search === `?${SIGNATURE}`;
    asked.push({ file, signed });
    const headers = { 'access-control-allow-origin': '*' };
    if (!signed || !accept()) return route.fulfill({ status: 403, headers });
    return route.fulfill({ body: readFileSync(new URL(`./fixtures/stream/${file}`, import.meta.url)), contentType: TYPES[file.split('.').pop()!], headers });
  });
  return asked;
}
const open = (page: Page) => openSynthetic(page, { query: `&video=${encodeURIComponent(`${ORIGIN}/ep/master.m3u8`)}&stream-query=${encodeURIComponent(SIGNATURE)}` });

test('a stream plays, and its manifest and every segment are asked for with the signature', async ({ page }) => {
  const asked = await serve(page);
  await open(page);
  const video = page.locator('.hs-annotator video');
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(await video.evaluate((v: HTMLVideoElement) => Math.round(v.duration))).toBe(6);
  expect(await video.getAttribute('src')).toMatch(/^blob:/);   // played into it, not the element's own file

  // the timeline seeks it, into a later segment
  await video.evaluate((v: HTMLVideoElement) => { v.currentTime = 4.5; });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking && v.currentTime)).toBeCloseTo(4.5, 1);

  expect(asked.map((a) => a.file)).toEqual(expect.arrayContaining(['master.m3u8', 'seg_000.ts', 'seg_002.ts']));
  expect(asked.filter((a) => !a.signed)).toEqual([]);
  await expect(page.locator('.video-wrap [role=alert]')).toHaveCount(0);
});

test('a stream whose signature is refused says so, in place of a video that never starts', async ({ page }) => {
  await serve(page, () => false);
  await open(page);
  await expect(page.locator('.video-wrap [role=alert]')).toContainText('The link to the video has run out');
});
