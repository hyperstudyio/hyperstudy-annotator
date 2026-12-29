// The most a run's API steps (the captions and what else calls a provider) may cost, when the user set it in
// Settings > Models: kept per user, and applied by Extract to every run in place of the graph's own (its
// max_cost_usd). None kept: the graph's. Extract can still raise it for one run.
const KEY = 'hyperstudy-annotator:api-limit';

export function loadApiLimit(storage: Storage | null = globalThis.localStorage ?? null): number | null {
  try {
    const v: unknown = JSON.parse(storage?.getItem(KEY) ?? 'null');
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;   // anything else kept there: none
  } catch { return null; }
}

/** Keep a limit, or none (null); `saved` false (and why) when it could not be kept, so it is said, not shown as kept. */
export function saveApiLimit(usd: number | null, storage: Storage | null = globalThis.localStorage ?? null):
    { limit: number | null; saved: boolean; problem?: string } {
  try {
    if (!storage) throw new Error('no storage here');
    if (usd == null) storage.removeItem(KEY); else storage.setItem(KEY, JSON.stringify(usd));
    return { limit: usd, saved: true };
  } catch (e) { return { limit: loadApiLimit(storage), saved: false, problem: String(e) }; }
}

/** A limit as typed: dollars, with cents at most ("5", "$28.99", "0.5"); nothing typed is none (null). Undefined:
 *  not an amount. */
export function parseLimit(text: string): number | null | undefined {
  const t = text.trim().replace(/^\$\s*/, '');
  if (!t) return null;
  return /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(t) ? Number(t) : undefined;
}
