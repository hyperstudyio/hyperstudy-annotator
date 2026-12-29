import { expect, test } from 'vitest';
import { loadApiLimit, parseLimit, saveApiLimit } from './apiLimit';

const storage = (): Storage => {
  const kept = new Map<string, string>();
  return { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k),
           clear: () => kept.clear(), key: () => null, get length() { return kept.size; } };
};

test('a limit typed is dollars with cents at most, and nothing typed is none', () => {
  expect(parseLimit('28.99')).toBe(28.99);
  expect(parseLimit(' $5 ')).toBe(5);
  expect(parseLimit('.5')).toBe(0.5);
  expect(parseLimit('0')).toBe(0);
  expect(parseLimit('')).toBeNull();
  expect(parseLimit('5000')).toBe(5000);
  // not an amount, or one a run's cap cannot be (the app sends caps under $10,000); a '$' alone does not clear it
  for (const not of ['five', '-1', '1.234', '1e3', '1,50', '$', '5000.01', '10000', '9'.repeat(310)]) expect(parseLimit(not)).toBeUndefined();
});

test('a limit is kept, read back, and taken away; one that could not be kept is said', () => {
  const s = storage();
  expect(loadApiLimit(s)).toBeNull();
  expect(saveApiLimit(28.99, s)).toEqual({ limit: 28.99, saved: true });
  expect(loadApiLimit(s)).toBe(28.99);
  expect(saveApiLimit(null, s)).toEqual({ limit: null, saved: true });
  expect(loadApiLimit(s)).toBeNull();
  s.setItem('hyperstudy-annotator:api-limit', '"a lot"');   // not a number: none
  expect(loadApiLimit(s)).toBeNull();
  s.setItem('hyperstudy-annotator:api-limit', '-3');
  expect(loadApiLimit(s)).toBeNull();
  expect(saveApiLimit(5, null)).toMatchObject({ limit: null, saved: false });
  // one that could not be changed is still the one kept, and said so
  s.setItem('hyperstudy-annotator:api-limit', '30');
  const full = { ...s, getItem: s.getItem, removeItem: s.removeItem, setItem: () => { throw new Error('full'); } } as Storage;
  expect(saveApiLimit(5, full)).toMatchObject({ limit: 30, saved: false });
});
