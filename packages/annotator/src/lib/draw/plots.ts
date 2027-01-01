// The timeline's plot rows: the waveform, the pitch contour and the affect lines. Each draws the visible stretch of
// the timeline into a canvas the width of the viewport (a canvas of the whole zoomed timeline would pass the
// browser's size limit), so `x0` is the content x (px) at the canvas's left edge.
import type { Span } from '../types';

export interface PlotView { x0: number; W: number; H: number; pps: number }

/** The loudest peak in the bins that fall under one pixel column (peaks are 0-100 at `hz` bins per second). */
export function columnPeak(peaks: number[], hz: number, pps: number, x: number): number {
  const i0 = Math.floor((x / pps) * hz), i1 = Math.max(i0 + 1, Math.floor(((x + 1) / pps) * hz));
  let m = 0;
  for (let i = Math.max(0, i0); i < i1 && i < peaks.length; i++) m = Math.max(m, peaks[i]);
  return m;
}

export function drawWaveform(g: CanvasRenderingContext2D, v: PlotView, peaks: number[], hz: number, colour: string) {
  g.fillStyle = colour;
  for (let x = 0; x < v.W; x++) {
    const h = (columnPeak(peaks, hz, v.pps, v.x0 + x) / 100) * (v.H - 4);
    g.fillRect(x, (v.H - h) / 2, 1, Math.max(1, h));
  }
}

export const PITCH_ST = 12;   // the pitch row spans ±12 semitones around each speaker's median
/** y of a pitch in semitones from the speaker's median, clamped to the row. */
export const pitchY = (st: number, H: number) => H / 2 - (Math.max(-PITCH_ST, Math.min(PITCH_ST, st)) / PITCH_ST) * (H / 2 - 2);

export interface Contour { t0: number; step: number; f0: (number | null)[]; speaker: (number | null)[] }

export function drawPitch(g: CanvasRenderingContext2D, v: PlotView, rule: string, c: Contour, colourOf: (speaker: number) => string) {
  g.strokeStyle = rule; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, v.H / 2); g.lineTo(v.W, v.H / 2); g.stroke();   // the speaker's median
  g.lineWidth = 1.5;
  const first = Math.max(0, Math.floor((v.x0 / v.pps - c.t0) / c.step) - 1);
  const last = Math.min(c.f0.length - 1, Math.ceil(((v.x0 + v.W) / v.pps - c.t0) / c.step) + 1);
  let prev: { x: number; y: number; spk: number } | null = null;
  for (let i = first; i <= last; i++) {
    const st = c.f0[i], spk = c.speaker[i];
    if (st === null || spk === null) { prev = null; continue; }
    const x = (c.t0 + i * c.step) * v.pps - v.x0, y = pitchY(st, v.H), col = colourOf(spk);
    if (prev && prev.spk === spk) { g.strokeStyle = col; g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x, y); g.stroke(); }
    else { g.fillStyle = col; g.fillRect(x - 0.75, y - 0.75, 1.5, 1.5); }
    prev = { x, y, spk };
  }
}

/** The smallest and largest value; [0, 0] for none. */
export function rangeOf(values: number[]): [number, number] {
  return values.length ? [Math.min(...values), Math.max(...values)] : [0, 0];
}
/** y of an affect value in a line that spans its own clip range (models differ in scale and spread). */
export const affectY = (v: number, [lo, hi]: [number, number], H: number) => H - 3 - (hi > lo ? (v - lo) / (hi - lo) : 0.5) * (H - 6);

export const AFFECT_COLOURS = { arousal: '#ff8a3d', valence: '#6fa8ff' } as const;
export type AffectDim = keyof typeof AFFECT_COLOURS;
export interface AffectPoint extends Span { id: string; arousal: number; valence: number }

// Arousal and valence as lines: each utterance is a flat segment at its value, joined to the next by a thin line, so
// changes between sentences read as rises and falls.
export function drawAffect(g: CanvasRenderingContext2D, v: PlotView, rule: string, points: AffectPoint[], ranges: Record<AffectDim, [number, number]>, selected: string | null) {
  g.strokeStyle = rule; g.lineWidth = 1;
  g.beginPath(); g.moveTo(0, v.H / 2); g.lineTo(v.W, v.H / 2); g.stroke();
  for (const dim of ['valence', 'arousal'] as const) {
    g.strokeStyle = AFFECT_COLOURS[dim];
    let prev: { x: number; y: number } | null = null;
    for (const p of points) {
      const y = affectY(p[dim], ranges[dim], v.H), x0 = p.start * v.pps - v.x0, x1 = Math.max(x0 + 2, p.end * v.pps - v.x0);
      if (prev) { g.globalAlpha = 0.35; g.lineWidth = 1; g.beginPath(); g.moveTo(prev.x, prev.y); g.lineTo(x0, y); g.stroke(); }
      const sel = p.id === selected;
      g.globalAlpha = sel ? 1 : 0.9; g.lineWidth = sel ? 4 : 2.5;
      g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke();
      prev = { x: x1, y };
    }
  }
  g.globalAlpha = 1;
}

// --- a host's measures (BundleSource.series): lines over time ------------------------------------------------------

/** One line of a measure, as drawn: a value every `step` seconds from `t0`, or at each of `times`. */
export interface Line { step?: number; t0?: number; times?: number[]; values: (number | null)[] }
/** Colours for lines that name none: told apart on a dark and on a light timeline. */
export const SERIES_COLOURS = ['#3b82f6', '#f97316', '#14a37f', '#d946ef', '#e0a800', '#ef4444', '#06b6d4', '#8b5cf6'];

export const lineTime = (l: Line, i: number) => (l.times ? l.times[i] : (l.t0 ?? 0) + i * (l.step ?? 1));
/** The index of the last sample at or before `t`: -1 before the first. */
export function sampleAt(l: Line, t: number): number {
  const n = l.times ? Math.min(l.times.length, l.values.length) : l.values.length;
  if (!l.times) return Math.min(n - 1, Math.floor((t - (l.t0 ?? 0)) / (l.step ?? 1) + 1e-9));
  let lo = 0, hi = n;   // the first time after t
  while (lo < hi) { const mid = (lo + hi) >> 1; if (l.times[mid] <= t) lo = mid + 1; else hi = mid; }
  return lo - 1;
}
/** A line's value at `t`: between two samples, on the straight line the plot draws between them; null in a gap,
 *  before the first sample and after the last. */
export function valueAt(l: Line, t: number): number | null {
  const i = sampleAt(l, t), a = i >= 0 ? l.values[i] ?? null : null;
  if (a === null) return null;
  const ta = lineTime(l, i);
  if (t === ta) return a;
  const b = l.values[i + 1] ?? null, tb = lineTime(l, i + 1);
  if (b === null || i + 1 >= (l.times ? Math.min(l.times.length, l.values.length) : l.values.length) || !(tb > ta)) return null;
  return a + ((b - a) * (t - ta)) / (tb - ta);
}
/** The smallest and largest value of some lines (a measure's own scale when the host names none); [0, 1] for none. */
export function linesRange(lines: Line[]): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (const l of lines) for (const v of l.values) { if (v === null || !Number.isFinite(v)) continue; if (v < lo) lo = v; if (v > hi) hi = v; }
  return lo <= hi ? [lo, hi] : [0, 1];
}
/** y of a value on a row's scale: the ends 3 px inside the row, a value outside the scale held at its end. */
export const seriesY = (v: number, [lo, hi]: [number, number], H: number) => H - 3 - (hi > lo ? Math.max(0, Math.min(1, (v - lo) / (hi - lo))) : 0.5) * (H - 6);

/** Lines on one scale. Only the samples in view are walked (one before and one after, so a line enters and leaves at
 *  the edges); where several samples fall on one pixel column, the column's lowest and highest are joined, so a peak
 *  is never skipped however far the timeline is zoomed out. `rule`: the colour of the scale's end lines. */
export function drawSeries(g: CanvasRenderingContext2D, v: PlotView, lines: (Line & { colour: string })[], range: [number, number], rule: string) {
  g.strokeStyle = rule; g.lineWidth = 1;
  for (const y of [seriesY(range[0], range, v.H), seriesY(range[1], range, v.H)]) { g.beginPath(); g.moveTo(0, Math.round(y) + 0.5); g.lineTo(v.W, Math.round(y) + 0.5); g.stroke(); }
  g.lineWidth = 1.5; g.lineJoin = 'round';
  for (const l of lines) {
    const n = l.times ? Math.min(l.times.length, l.values.length) : l.values.length;
    const first = Math.max(0, sampleAt(l, v.x0 / v.pps)), last = Math.min(n - 1, sampleAt(l, (v.x0 + v.W) / v.pps) + 1);
    g.strokeStyle = g.fillStyle = l.colour;
    g.beginPath();
    let open = false, col = NaN, lo = 0, hi = 0, alone = false, ax = 0, ay = 0;
    const flush = () => { if (open && alone) g.fillRect(ax - 1, ay - 1, 2, 2); };   // a value with a gap on both sides: a dot
    for (let i = first; i <= last; i++) {
      const value = l.values[i];
      if (value === null || value === undefined || !Number.isFinite(value)) { flush(); open = false; col = NaN; continue; }
      const x = lineTime(l, i) * v.pps - v.x0, y = seriesY(value, range, v.H), c = Math.floor(x);
      if (!open) { g.moveTo(x, y); open = true; alone = true; ax = x; ay = y; col = c; lo = hi = y; continue; }
      alone = false;
      if (c === col) {   // the same pixel column: only its extremes are drawn
        if (y < lo) { lo = y; g.lineTo(x, y); } else if (y > hi) { hi = y; g.lineTo(x, y); }
        continue;
      }
      g.lineTo(x, y); col = c; lo = hi = y;
    }
    flush();
    g.stroke();
  }
}

/** Linear blend of two #rrggbb colours. */
export const lerpHex = (a: string, b: string, f: number) => '#' + [0, 2, 4].map((i) =>
  Math.round(parseInt(a.slice(1 + i, 3 + i), 16) * (1 - f) + parseInt(b.slice(1 + i, 3 + i), 16) * f).toString(16).padStart(2, '0')).join('');
