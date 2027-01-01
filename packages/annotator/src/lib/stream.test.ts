import { describe, expect, test } from 'vitest';
import { isStream, signedRequest } from './stream';

const PAGE = 'https://portal.example/app/';
const MANIFEST = 'https://cdn.example/fnl/episode_01/hls/master.m3u8';
const QUERY = 'Policy=abc&Signature=def&Key-Pair-Id=K1';

describe('a stream is told from a file', () => {
  test('by its path, whatever its query, or because the source says so', () => {
    expect(isStream('/videos/clip.mp4')).toBe(false);
    expect(isStream('https://cdn.example/a/master.m3u8')).toBe(true);
    expect(isStream('https://cdn.example/a/master.M3U8?Policy=x')).toBe(true);
    expect(isStream('https://cdn.example/a/clip.mp4?name=master.m3u8')).toBe(false);   // the query is not the path
    expect(isStream('https://cdn.example/play/123', {})).toBe(true);
  });
});

describe("a stream's signature", () => {
  test('is added to the manifest and to every segment on its origin', () => {
    expect(signedRequest(MANIFEST, MANIFEST, QUERY, PAGE)).toBe(`${MANIFEST}?${QUERY}`);
    expect(signedRequest('https://cdn.example/fnl/episode_01/hls/720p/seg_0001.ts', MANIFEST, QUERY, PAGE))
      .toBe(`https://cdn.example/fnl/episode_01/hls/720p/seg_0001.ts?${QUERY}`);
    expect(signedRequest('https://cdn.example/a.ts?start=3', MANIFEST, `?${QUERY}`, PAGE)).toBe(`https://cdn.example/a.ts?start=3&${QUERY}`);
  });
  test('is not added twice', () => {
    const signed = `${MANIFEST}?${QUERY}`;
    expect(signedRequest(signed, signed, QUERY, PAGE)).toBe(signed);
  });
  test('never goes to another origin: a manifest can name any URL, and the signature is a credential', () => {
    const elsewhere = 'https://other.example/seg_0001.ts';
    expect(signedRequest(elsewhere, MANIFEST, QUERY, PAGE)).toBe(elsewhere);
    expect(signedRequest('http://cdn.example/seg_0001.ts', MANIFEST, QUERY, PAGE)).toBe('http://cdn.example/seg_0001.ts');   // not https
  });
  test('a stream on the page\'s own origin is signed by its relative URL', () => {
    expect(signedRequest('/streams/ep1/seg_1.ts', '/streams/ep1/master.m3u8', 'token=t', PAGE)).toBe('/streams/ep1/seg_1.ts?token=t');
  });
  test('nothing is changed without a query', () => {
    expect(signedRequest(MANIFEST, MANIFEST, undefined, PAGE)).toBe(MANIFEST);
  });
});
