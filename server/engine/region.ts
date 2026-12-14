// A region is a box around one floor plan on a sheet that holds several. Only what lies inside it is measured.
import type { Pt, SheetData } from './types.ts';

export type Region = { min: Pt; max: Pt };

/** Normalise two opposite corners into a box; null when it is too small to hold a floor plan. */
export function toRegion(a: Pt, b: Pt): Region | null {
  const r = { min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) } };
  if (![r.min.x, r.min.y, r.max.x, r.max.y].every(Number.isFinite)) return null;
  if (r.max.x - r.min.x < 1000 || r.max.y - r.min.y < 1000) return null;
  return r;
}

const inside = (r: Region, p: Pt) => p.x >= r.min.x && p.x <= r.max.x && p.y >= r.min.y && p.y <= r.max.y;
const mid = (pts: Pt[]): Pt => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of pts) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
};

/** Keep the entities whose centre lies inside the region: lines by midpoint, polylines by box centre, arcs, inserts and text by position. */
export function cropSheet(data: SheetData, r: Region): SheetData {
  const lines = data.lines.filter((l) => inside(r, mid([l.a, l.b])));
  const polylines = data.polylines.filter((p) => inside(r, mid(p.pts)));
  const arcs = data.arcs.filter((a) => inside(r, a.c));
  const inserts = data.inserts.filter((i) => inside(r, i.pos));
  const texts = data.texts.filter((t) => inside(r, t.pos));
  const counts = new Map<string, number>();
  for (const e of [...lines, ...polylines, ...arcs, ...inserts, ...texts]) counts.set(e.layer, (counts.get(e.layer) ?? 0) + 1);
  const used = new Set(inserts.map((i) => i.block));
  return {
    ...data,
    extents: { min: { ...r.min }, max: { ...r.max } },
    layers: data.layers.filter((l) => counts.has(l.name)).map((l) => ({ name: l.name, count: counts.get(l.name)! })),
    lines, polylines, arcs, inserts, texts,
    blocks: Object.fromEntries(Object.entries(data.blocks).filter(([n]) => used.has(n))),
  };
}
