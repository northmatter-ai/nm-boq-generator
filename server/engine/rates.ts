// Rate mapping. Each quantity item's description is matched against the rate library; the engineer
// confirms, and confirmations are remembered so the same item is suggested first next time.
// Phase 1 ranks by TF-IDF similarity with a unit check. The spec's embedding search + LLM ranking can
// replace `rank` later without changing callers.
import type { QuantityItem } from './types.ts';

export type RateItem = { id: number; code: string; description: string; unit: string; rate: number };
export type Candidate = RateItem & { score: number; learned?: boolean };

const STOP = new Set(['in', 'of', 'the', 'and', 'for', 'with', 'to', 'a', 'on', 'or', 'all', 'at', 'as', 'by', 'up', 'including', 'incl', 'complete', 'etc', 'mm', 'thick', 'over', 'into', 'from', 'excluding', 'level']);

export function normUnit(u: string): string {
  const s = u.toLowerCase().replace(/[.\s]/g, '');
  if (['cum', 'm3', 'cubm', 'cumtr', 'cubicmetre', 'cubicmeter', 'm³'].includes(s)) return 'cum';
  if (['sqm', 'm2', 'sqmtr', 'squaremetre', 'squaremeter', 'm²'].includes(s)) return 'sqm';
  if (['rm', 'm', 'rmt', 'metre', 'meter', 'runningmetre', 'rmtr'].includes(s)) return 'rm';
  if (['kg', 'kgs', 'kilogram'].includes(s)) return 'kg';
  if (['each', 'no', 'nos', 'number', 'numbers', 'set'].includes(s)) return 'each';
  return s;
}

export function tokens(s: string): string[] {
  return s.toLowerCase()
    .replace(/(\d)\s*:\s*(\d)/g, '$1:$2')
    .split(/[^a-z0-9:]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => t.replace(/(ing|es|s)$/, (x) => (t.length > 5 ? '' : x)));
}

/** Words that name a structural member. A rate for footings is never right for columns, even if it mentions them. */
const MEMBER_WORDS: Record<NonNullable<QuantityItem['element']>, string[]> = {
  footing: ['foundation', 'footing', 'bases', 'base', 'raft'],
  column: ['column', 'pillar', 'piers', 'pier', 'post'],
  beam: ['beam', 'girder', 'lintel', 'bressumer', 'cantilever'],
  slab: ['slab', 'suspended', 'roofs', 'roof', 'landing'],
};

export function rank(item: QuantityItem, library: RateItem[], learnedId?: number, top = 5): Candidate[] {
  const docs = library.map((r) => tokens(r.description));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const N = library.length || 1;
  const idf = (t: string) => Math.log(1 + N / (1 + (df.get(t) ?? 0)));
  const vec = (ts: string[]) => {
    const m = new Map<string, number>();
    for (const t of ts) m.set(t, (m.get(t) ?? 0) + idf(t));
    return m;
  };
  const q = vec(tokens(item.description));
  const qn = Math.sqrt([...q.values()].reduce((s, x) => s + x * x, 0)) || 1;
  const scored = library.map((r, i) => {
    const d = vec(docs[i]);
    let dotp = 0;
    for (const [t, w] of q) dotp += w * (d.get(t) ?? 0);
    const dn = Math.sqrt([...d.values()].reduce((s, x) => s + x * x, 0)) || 1;
    let score = dotp / (qn * dn);
    if (item.element) {
      const has = (k: keyof typeof MEMBER_WORDS) => MEMBER_WORDS[k].some((w) => d.has(w));
      if (has(item.element)) score += 0.15;
      for (const k of Object.keys(MEMBER_WORDS) as (keyof typeof MEMBER_WORDS)[]) if (k !== item.element && has(k)) score -= 0.15;
    }
    // Superstructure work is never priced from a foundation item, and the other way round.
    if (q.has('superstructure') && d.has('foundation') && !d.has('superstructure')) score -= 0.2;
    if (normUnit(r.unit) !== item.unit) score *= 0.35; // a rate in the wrong unit is almost never right
    if (r.id === learnedId) score = Math.max(score, 0.99);
    return { ...r, score: Math.round(score * 100) / 100, learned: r.id === learnedId || undefined };
  });
  return scored.filter((c) => c.score > 0.05).sort((a, b) => b.score - a.score).slice(0, top);
}

/** Rate × cost index × location factor. */
export const applyIndex = (base: number, costIndex: number, locationFactor: number) =>
  Math.round(base * (costIndex / 100) * locationFactor * 100) / 100;
