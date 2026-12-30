// The most a run's API steps (the captions and what else calls a provider) may cost, when the user set it in
// Settings > Models: kept per user, and applied by Extract to every run in place of the graph's own (its
// max_cost_usd). None kept: the graph's. Extract can still raise it for one run.
const KEY = 'hyperstudy-annotator:api-limit';

/** The most a limit may be: a run's cap, with what its cloud machines add, stays one the app sends (under $10,000). */
export const MOST = 5000;
// where it is kept: `storage` when given (the tests'), else the browser's, which a webview can refuse to hand over
const store = (storage?: Storage | null): Storage | null => storage !== undefined ? storage : globalThis.localStorage ?? null;

export function loadApiLimit(storage?: Storage | null): number | null {
  try {
    const v: unknown = JSON.parse(store(storage)?.getItem(KEY) ?? 'null');
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MOST ? v : null;   // anything else kept there: none
  } catch { return null; }
}

/** Keep a limit, or none (null); `saved` false (and why) when it could not be kept, so it is said, not shown as kept. */
export function saveApiLimit(usd: number | null, storage?: Storage | null): { limit: number | null; saved: boolean; problem?: string } {
  try {
    const s = store(storage);
    if (!s) throw new Error('no storage here');
    if (usd == null) s.removeItem(KEY); else s.setItem(KEY, JSON.stringify(usd));
    return { limit: usd, saved: true };
  } catch (e) { return { limit: loadApiLimit(storage), saved: false, problem: String(e) }; }   // the one still kept
}

/** A limit as typed: dollars, with cents at most, up to MOST ("5", "$28.99", "0.5"); nothing typed is none (null).
 *  Undefined: not such an amount (a "$" alone too: it is not a way to take the limit away). */
export function parseLimit(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const t = text.trim().replace(/^\$\s*/, '');
  if (!/^(\d{1,4}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return undefined;
  return Number(t) <= MOST ? Number(t) : undefined;
}
