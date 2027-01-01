import { describe, expect, test } from 'vitest';
import { drawSeries, lineTime, linesRange, sampleAt, seriesY, valueAt } from './plots';
import { buildGroups, seriesDrawn } from '../timeline/rows';
import { MemoryStorage, makeBundle } from '../model/fixture.test-helpers';
import { Session } from '../model/session.svelte';
import { View } from '../model/view.svelte';
import { LocalCorrectionStore } from '../webSource';

const regular = { t0: 10, step: 2, values: [0, 10, null, 40, 20] };              // at 10, 12, (14), 16, 18 s
const irregular = { times: [1, 2, 5, 6], values: [100, 200, 500, 600] };

describe("a measure's value at a time", () => {
  test('is the sample there, and between two samples lies on the straight line the plot draws', () => {
    expect(valueAt(regular, 10)).toBe(0);
    expect(valueAt(regular, 11)).toBe(5);
    expect(valueAt(regular, 17)).toBe(30);
    expect(valueAt(irregular, 3.5)).toBe(350);
    expect(valueAt(irregular, 6)).toBe(600);
  });
  test('is nothing before the first sample, after the last, and in or beside a gap', () => {
    expect(valueAt(regular, 9.9)).toBeNull();
    expect(valueAt(regular, 18.1)).toBeNull();
    expect(valueAt(regular, 13)).toBeNull();   // 12 s has a value, 14 s does not: nothing is drawn between them
    expect(valueAt(regular, 14)).toBeNull();
    expect(valueAt(regular, 12)).toBe(10);     // the sample itself is still read
    expect(valueAt(irregular, 0.5)).toBeNull();
    expect(valueAt(irregular, 6.5)).toBeNull();
  });
  test('a line from 0 every second is read with neither t0 nor step', () => {
    expect(valueAt({ values: [1, 3] }, 0.5)).toBe(2);
    expect(lineTime({ values: [1, 3] }, 1)).toBe(1);
  });
  test('times longer than the values, or shorter, read only where both are', () => {
    expect(valueAt({ times: [0, 1, 2], values: [5, 6] }, 1)).toBe(6);
    expect(valueAt({ times: [0, 1, 2], values: [5, 6] }, 1.5)).toBeNull();
    expect(sampleAt({ times: [0, 1], values: [5, 6, 7] }, 9)).toBe(1);
  });
});

describe("a measure's scale", () => {
  test('is its lines\' smallest and largest value, gaps aside, unless the host names one', () => {
    expect(linesRange([regular, irregular])).toEqual([0, 600]);
    expect(linesRange([{ values: [null, null] }])).toEqual([0, 1]);
    expect(seriesDrawn({ id: 'a', name: 'A', lines: [{ id: 'x', name: 'x', values: [3, 7] }] }).range).toEqual([3, 7]);
    expect(seriesDrawn({ id: 'a', name: 'A', range: [0, 100], lines: [{ id: 'x', name: 'x', values: [3, 7] }] }).range).toEqual([0, 100]);
  });
  test('puts its ends just inside the row and holds a value outside it at the end', () => {
    expect(seriesY(0, [0, 100], 40)).toBe(37);
    expect(seriesY(100, [0, 100], 40)).toBe(3);
    expect(seriesY(250, [0, 100], 40)).toBe(3);
    expect(seriesY(5, [5, 5], 40)).toBe(20);   // a flat measure: the middle
  });
  test('lines without a colour get different ones; a named colour is kept', () => {
    const { lines } = seriesDrawn({ id: 'a', name: 'A', lines: [{ id: 'x', name: 'x', values: [1] }, { id: 'y', name: 'y', values: [1] }, { id: 'z', name: 'z', colour: '#123456', values: [1] }] });
    expect(lines[0].colour).not.toBe(lines[1].colour);
    expect(lines[2].colour).toBe('#123456');
  });
});

/** A canvas context that records the path it is given. */
function recorder() {
  const calls: (string | number)[][] = [];
  const g = new Proxy({} as Record<string, unknown>, {
    get: (t, k: string) => (k in t ? t[k] : (...args: number[]) => { calls.push([k, ...args]); }),
    set: (t, k: string, v) => { t[k] = v; return true; },
  });
  return { g: g as unknown as CanvasRenderingContext2D, calls, of: (name: string) => calls.filter((c) => c[0] === name) };
}

describe('drawing a measure', () => {
  const view = { x0: 0, W: 100, H: 40, pps: 10 };   // 10 s in view
  test('only the samples in view are walked, with one each side so the line enters and leaves at the edges', () => {
    const { g, of } = recorder();
    const values = Array.from({ length: 1000 }, (_, i) => i % 7);
    drawSeries(g, { ...view, x0: 2000 }, [{ values, colour: '#000' }], [0, 6], '#ccc');   // 200 s to 210 s
    const xs = [...of('moveTo'), ...of('lineTo')].filter((c) => c.length === 3 && c[2] !== 3.5 && c[2] !== 37.5).map((c) => c[1] as number);
    expect(xs.length).toBe(12);                       // 200 … 211 s
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(110);
  });
  test('a gap breaks the line, and a value alone between two gaps is a dot', () => {
    const { g, of } = recorder();
    drawSeries(g, view, [{ values: [1, 2, null, 3, null, 4, 5], colour: '#000' }], [0, 5], '#ccc');
    const starts = of('moveTo').filter((c) => c[2] !== 3.5 && c[2] !== 37.5);
    expect(starts.map((c) => c[1])).toEqual([0, 30, 50]);   // three runs: 0–1 s, 3 s alone, 5–6 s
    expect(of('fillRect')).toEqual([['fillRect', 29, seriesY(3, [0, 5], 40) - 1, 2, 2]]);
  });
  test('zoomed far out, a peak within one pixel column is still drawn', () => {
    const { g, of } = recorder();
    const values = Array.from({ length: 1000 }, (_, i) => (i === 503 ? 100 : 0));   // one spike in a flat line
    drawSeries(g, { x0: 0, W: 100, H: 40, pps: 0.1 }, [{ values, colour: '#000' }], [0, 100], '#ccc');   // 10 samples a pixel
    expect(of('lineTo').some((c) => c[2] === seriesY(100, [0, 100], 40))).toBe(true);
    expect(of('lineTo').length).toBeLessThan(400);   // not every sample: a column's extremes
  });
});

describe('the timeline', () => {
  const session = () => { const b = makeBundle(), st = new MemoryStorage(); return new Session(b, new LocalCorrectionStore(b.sha256, st), new View(b.sha256, st)); };
  test('has a Measures group only when the host gives measures, one row each', () => {
    const s = session();
    expect(buildGroups(s).some((g) => g.key === 'measures')).toBe(false);
    s.series = [
      { id: 'joy', name: 'Joy', unit: '%', note: 'mean of 20 viewers', range: [0, 100], lines: [{ id: 'mean', name: 'mean', values: [10, 20] }] },
      { id: 'hr', name: 'Heart rate', lines: [{ id: 'a', name: 'A', values: [60, 70] }, { id: 'b', name: 'B', values: [80, 90] }] },
    ];
    const g = buildGroups(s).find((x) => x.key === 'measures')!;
    expect(g.rows.map((r) => r.id)).toEqual(['series:joy', 'series:hr']);
    expect(g.rows[0].label).toMatchObject({ kind: 'series', text: 'Joy', title: 'Joy\nmean of 20 viewers\nScale 0% to 100%' });
    expect(g.rows[1].plot).toMatchObject({ kind: 'series', range: [60, 90] });
    expect(g.rows.every((r) => !r.create && !r.drop && r.bars.length === 0)).toBe(true);   // looked at, never edited
  });
});
