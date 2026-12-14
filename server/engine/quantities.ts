// Quantity engine (IS 1200). Ordinary deterministic code: each rule is a small function that writes
// measurement rows linked to the element they came from. No model output ever lands here as a number.
import type { Element, MeasurementRow, Pt, QuantityItem } from './types.ts';
import { ITEMS, PARAMS, RULES, DEFAULT_FLOOR_HEIGHT, DEFAULT_OPENING_HEIGHT, openingItem } from './rules.ts';
import {
  add, area, convexHull, mid, mul, normal, overlapArea, perimeter, pointInPolygon, round, segmentRect, sub, unit, centroid,
} from './geometry.ts';

export type SheetInput = {
  id: number;
  name: string;           // floor name, used in drawing references
  repeat: number;         // typical floors: superstructure rows are multiplied, foundations never
  unitsAssumed?: boolean;
  elements: Element[];
};

export type NeededAssumption = { key: string; label: string; value: number; unit: string; reason: string; sheetId: number | null };

/** Every value the engine will rely on that the drawings did not state. */
export function neededAssumptions(sheets: SheetInput[]): NeededAssumption[] {
  const all = sheets.flatMap((s) => s.elements);
  const has = (t: Element['type']) => all.some((e) => e.type === t);
  const relevant: Record<string, boolean> = {
    'slab.thickness': has('slab') || has('column') || has('room') || has('beam'),
    'beam.depth': has('beam'),
    'footing.depth': has('footing'), 'excavation.depth': has('footing'), 'plinth.height': has('footing'),
    'pcc.thickness': has('footing'), 'pcc.offset': has('footing'), 'excavation.workingSpace': has('footing'),
    'steel.footing': has('footing'), 'steel.column': has('column'), 'steel.beam': has('beam'), 'steel.slab': has('slab'),
  };
  const out: NeededAssumption[] = PARAMS.filter((p) => relevant[p.key]).map((p) => ({ ...p, sheetId: null }));
  for (const s of sheets) {
    if (s.elements.some((e) => ['wall', 'column', 'room', 'beam'].includes(e.type))) {
      out.push({ key: `sheet:${s.id}:floorHeight`, label: `${s.name}: floor-to-floor height`, value: DEFAULT_FLOOR_HEIGHT, unit: 'mm', reason: 'No section read for this floor', sheetId: s.id });
    }
    if (s.unitsAssumed) {
      out.push({ key: `sheet:${s.id}:units`, label: `${s.name}: millimetres per drawing unit`, value: 1, unit: 'mm', reason: 'The DXF does not state its units', sheetId: s.id });
    }
  }
  const marks = new Map<string, Element['type']>();
  for (const e of all) if ((e.type === 'door' || e.type === 'window') && !e.props.height && e.props.mark) marks.set(e.props.mark, e.type);
  for (const [mark, type] of marks) {
    out.push({ key: `opening:${mark}:height`, label: `${mark} height`, value: DEFAULT_OPENING_HEIGHT[type as 'door' | 'window'], unit: 'mm', reason: 'No door/window schedule read', sheetId: null });
  }
  return out;
}

type Side = { room: Element } | 'ext' | 'int' | null;

export function measure(sheets: SheetInput[], values: Record<string, number>): { items: QuantityItem[]; rows: MeasurementRow[] } {
  const v = (k: string, fallback?: number) => {
    const x = values[k] ?? fallback ?? PARAMS.find((p) => p.key === k)?.value;
    if (x === undefined) throw new Error(`Missing value for ${k}`);
    return x;
  };
  const m = (mm: number) => round(mm / 1000, 3);
  const m2 = (mm2: number) => round(mm2 / 1e6, 3);
  const rows: MeasurementRow[] = [];
  const extraItems = new Map<string, QuantityItem>();
  const steel: Record<string, Record<number, number>> = { footing: {}, column: {}, beam: {}, slab: {} };

  const row = (r: Omit<MeasurementRow, 'qty' | 'deduction'> & { deduction?: boolean }) => {
    const deduction = !!r.deduction;
    const q = [r.l, r.b, r.d].reduce<number>((acc, f) => (f === null ? acc : acc * f), r.n);
    rows.push({ ...r, deduction, qty: (deduction ? -1 : 1) * q });
    return q;
  };

  for (const s of sheets) {
    const els = s.elements;
    const of = (t: Element['type']) => els.filter((e) => e.type === t);
    const walls = of('wall'), columns = of('column'), beams = of('beam'), slabs = of('slab'), footings = of('footing'), rooms = of('room');
    const openings = els.filter((e) => e.type === 'door' || e.type === 'window');
    const r = Math.max(1, s.repeat);
    const H = v(`sheet:${s.id}:floorHeight`, DEFAULT_FLOOR_HEIGHT);
    const slabT = v('slab.thickness');
    const ref = (e: Element) => `${s.name} · ${e.id.split(':')[1]}`;
    const sid = s.id;

    // ---------------- Foundations (never repeated)
    if (footings.length) {
      const fD = v('footing.depth'), exD = v('excavation.depth'), pccT = v('pcc.thickness'), off = v('pcc.offset'), ws = v('excavation.workingSpace'), plinth = v('plinth.height');
      const stubBelowGL = exD - pccT - fD;
      for (const f of footings) {
        const poly = f.geom.poly!;
        const rect = !!f.props.w;
        const W = f.props.w!, D = f.props.d!;
        const base = { elementId: f.id, sheetId: sid, ref: ref(f) };
        const exc = rect
          ? row({ ...base, item: 'EW-EXC', description: `Pit for footing ${f.id.split(':')[1]} incl. working space`, n: 1, l: m(W + 2 * off + 2 * ws), b: m(D + 2 * off + 2 * ws), d: m(exD) })
          : row({ ...base, item: 'EW-EXC', description: 'Pit by plan area (non-rectangular footing)', n: 1, l: m2(area(poly)), b: null, d: m(exD) });
        const pcc = rect
          ? row({ ...base, item: 'PCC-FDN', description: 'PCC bed', n: 1, l: m(W + 2 * off), b: m(D + 2 * off), d: m(pccT) })
          : row({ ...base, item: 'PCC-FDN', description: 'PCC bed by plan area', n: 1, l: m2(area(poly)), b: null, d: m(pccT) });
        const vol = rect
          ? row({ ...base, item: 'RCC-FTG', description: 'Footing', n: 1, l: m(W), b: m(D), d: m(fD) })
          : row({ ...base, item: 'RCC-FTG', description: 'Footing by plan area', n: 1, l: m2(area(poly)), b: null, d: m(fD) });
        row({ ...base, item: 'FW-FTG', description: 'Footing sides', n: 1, l: m(perimeter(poly)), b: null, d: m(fD) });
        steel.footing[sid] = (steel.footing[sid] ?? 0) + vol;
        // Backfill = excavation − everything buried in it.
        row({ ...base, item: 'EW-BF', description: 'Excavated volume', n: 1, l: round(exc, 3), b: null, d: null });
        row({ ...base, item: 'EW-BF', description: 'Less PCC bed', n: 1, l: round(pcc, 3), b: null, d: null, deduction: true });
        row({ ...base, item: 'EW-BF', description: 'Less footing', n: 1, l: round(vol, 3), b: null, d: null, deduction: true });
        for (const c of columns) {
          if (!pointInPolygon(centroid(c.geom.poly!), poly)) continue;
          row({ elementId: c.id, sheetId: sid, ref: ref(c), item: 'EW-BF', description: `Less column ${c.id.split(':')[1]} below ground`, n: 1, l: m2(area(c.geom.poly!)), b: null, d: m(stubBelowGL), deduction: true });
          const stubH = stubBelowGL + plinth;
          const cv = row({ elementId: c.id, sheetId: sid, ref: ref(c), item: 'RCC-COL', description: 'Column from footing top to plinth', n: 1, l: colL(c), b: colB(c), d: m(stubH) });
          row({ elementId: c.id, sheetId: sid, ref: ref(c), item: 'FW-COL', description: 'Column sides, footing to plinth', n: 1, l: m(perimeter(c.geom.poly!)), b: null, d: m(stubH) });
          steel.column[sid] = (steel.column[sid] ?? 0) + cv;
        }
      }
    }

    // ---------------- Columns: floor to slab soffit (beam junctions counted in the column)
    function colL(c: Element) { return c.props.w ? m(c.props.w) : m2(area(c.geom.poly!)); }
    function colB(c: Element) { return c.props.w ? m(c.props.d!) : null; }
    for (const c of columns) {
      const h = H - slabT;
      const cv = row({ elementId: c.id, sheetId: sid, ref: ref(c), item: 'RCC-COL', description: 'Column, floor to slab soffit', n: r, l: colL(c), b: colB(c), d: m(h) });
      row({ elementId: c.id, sheetId: sid, ref: ref(c), item: 'FW-COL', description: 'Column sides', n: r, l: m(perimeter(c.geom.poly!)), b: null, d: m(h) });
      steel.column[sid] = (steel.column[sid] ?? 0) + cv;
    }

    // ---------------- Beams: clear span between columns, depth below slab
    const beamD = beams.length ? v('beam.depth') : 0;
    const beamSoffits: { el: Element; area: number }[] = [];
    for (const bm of beams) {
      const t = bm.props.thickness!;
      const inCols = columns.reduce((acc, c) => acc + overlapArea(bm.geom.poly!, c.geom.poly!), 0) / t;
      const clear = Math.max(0, bm.props.length! - inCols);
      const db = beamD - slabT;
      const desc = inCols > 0 ? `Beam, clear span (${Math.round(bm.props.length!)} less ${Math.round(inCols)} in columns)` : 'Beam';
      const bv = row({ elementId: bm.id, sheetId: sid, ref: ref(bm), item: 'RCC-BM', description: `${desc}, below slab`, n: r, l: m(clear), b: m(t), d: m(db) });
      row({ elementId: bm.id, sheetId: sid, ref: ref(bm), item: 'FW-BM', description: 'Beam sides and soffit (girth × span)', n: r, l: m(clear), b: m(t + 2 * db), d: null });
      steel.beam[sid] = (steel.beam[sid] ?? 0) + bv;
      beamSoffits.push({ el: bm, area: clear * t });
    }

    // ---------------- Slabs
    for (const sl of slabs) {
      const A = area(sl.geom.poly!);
      const sv = row({ elementId: sl.id, sheetId: sid, ref: ref(sl), item: 'RCC-SLB', description: 'Slab, plan area × thickness', n: r, l: m2(A), b: null, d: m(slabT) });
      row({ elementId: sl.id, sheetId: sid, ref: ref(sl), item: 'FW-SLB', description: 'Slab soffit', n: r, l: m2(A), b: null, d: null });
      for (const bs of beamSoffits) {
        if (!pointInPolygon(mid(bs.el.geom.a!, bs.el.geom.b!), sl.geom.poly!)) continue;
        row({ elementId: bs.el.id, sheetId: sid, ref: ref(bs.el), item: 'FW-SLB', description: `Less beam ${bs.el.id.split(':')[1]} soffit (measured with beam)`, n: r, l: m2(bs.area), b: null, d: null, deduction: true });
      }
      steel.slab[sid] = (steel.slab[sid] ?? 0) + sv;
    }

    // ---------------- Side classification for walls and openings
    // A point beside a wall is in a room, outside, inside but in no room (a corridor, say), or in a wall.
    // "Outside" is what a flood fill from beyond the building reaches, with walls, openings and closed
    // rooms as barriers; when the fill leaks in through a missed gap, the convex hull of the walls is used.
    const hull = convexHull(walls.flatMap((w) => [w.geom.a!, w.geom.b!]));
    const isOpen = (rm: Element) => RULES.openRooms.test(rm.props.name ?? '');
    const outside = exteriorMask(walls, openings, hull, rooms.filter((rm) => !isOpen(rm)));
    const inWall = (p: Pt, except?: Element) => walls.some((w) => w !== except && pointInPolygon(p, w.geom.poly!));
    const classify = (p: Pt, host?: Element): Side => {
      const room = rooms.find((rm) => pointInPolygon(p, rm.geom.poly!));
      if (room) return { room };
      if (inWall(p, host)) return null;
      if (outside) return outside(p) ? 'ext' : 'int';
      return hull.length >= 3 && pointInPolygon(p, hull) ? 'int' : 'ext';
    };
    const plasterH = H - slabT;
    const facadeH = H;
    // Rooms whose outline is trusted are plastered round their perimeter (corners in-to-in). Every other
    // wall face is plastered face by face: outside, on a balcony or terrace (external finish), or inside.
    const perimeterRoom = (rm: Element) => !isOpen(rm) && (rm.verified || rm.confidence >= 0.9);
    type Face = { kind: 'room' | 'ext' | 'int'; item: 'PL-INT' | 'PL-EXT'; h: number; room?: Element };
    const faceOf = (sd: Side): Face | null => {
      if (sd === null) return null;
      if (sd === 'ext') return { kind: 'ext', item: 'PL-EXT', h: facadeH };
      if (sd === 'int') return { kind: 'int', item: 'PL-INT', h: plasterH };
      if (isOpen(sd.room)) return { kind: 'ext', item: 'PL-EXT', h: plasterH, room: sd.room };
      return { kind: perimeterRoom(sd.room) ? 'room' : 'int', item: 'PL-INT', h: plasterH, room: sd.room };
    };
    const wallDir = (w: Element) => unit(sub(w.geom.b!, w.geom.a!));
    const openingHeight = (o: Element) => o.props.height ?? v(`opening:${o.props.mark}:height`, DEFAULT_OPENING_HEIGHT[o.type as 'door' | 'window']);
    const wallById = new Map(walls.map((w) => [w.id, w]));
    const hosted = (w: Element) => openings.filter((o) => o.props.hostWall === w.id && !o.props.inGap);

    // ---------------- Masonry: wall volume less openings and embedded RCC
    const masonryH = (w: Element) => w.props.heightOverride ?? (beams.length ? H - beamD : H - slabT);
    for (const w of walls) {
      const t = w.props.thickness!, L = w.props.length!, h = masonryH(w);
      // Block sizes (100/150/200/250) are block masonry in m³; other thin walls half-brick in m²; the rest brick in m³.
      const block = RULES.blockWalls.includes(t);
      const half = !block && t <= RULES.halfBrickMaxMm;
      const item = block ? 'BLK' : half ? 'BW-115' : 'BW-230';
      const base = { elementId: w.id, sheetId: sid, ref: ref(w), item };
      const hDesc = w.props.heightOverride ? 'height set in review' : beams.length ? 'up to beam soffit' : 'up to slab soffit';
      row({ ...base, description: `Wall ${t} mm, ${hDesc}`, n: r, l: m(L), b: half ? null : m(t), d: m(h) });
      for (const o of hosted(w)) {
        const oh = openingHeight(o), ow = o.props.width!;
        if ((ow * oh) / 1e6 <= RULES.masonryOpeningNoDeductM2) continue;
        row({ elementId: o.id, sheetId: sid, ref: ref(o), item, description: `Less opening ${o.props.mark}`, n: r, l: m(ow), b: half ? null : m(t), d: m(Math.min(oh, h)), deduction: true });
      }
      // Openings drawn as a gap: the wall over (and under) them isn't drawn, so add it back.
      for (const o of openings.filter((x) => x.props.hostWall === w.id && x.props.inGap)) {
        const oh = openingHeight(o), ow = o.props.width!;
        const gross = (ow * oh) / 1e6 <= RULES.masonryOpeningNoDeductM2;
        const hh = gross ? h : h - Math.min(oh, h);
        if (hh <= 0) continue;
        row({ elementId: o.id, sheetId: sid, ref: ref(o), item, description: `Wall ${gross ? 'across' : 'over and under'} ${o.props.mark} (drawn as a gap)`, n: r, l: m(ow), b: half ? null : m(t), d: m(hh) });
      }
      for (const c of columns) {
        const ov = overlapArea(w.geom.poly!, c.geom.poly!);
        if (ov < 1000) continue; // under 0.001 m² in plan: touching, not embedded
        row({ elementId: c.id, sheetId: sid, ref: ref(c), item, description: `Less column ${c.id.split(':')[1]} embedded`, n: r, l: half ? m(ov / t) : m2(ov), b: null, d: m(h), deduction: true });
      }
    }

    // ---------------- Plaster, painting, flooring, skirting
    for (const rm of rooms) {
      const A = area(rm.geom.poly!), P = perimeter(rm.geom.poly!);
      const base = { elementId: rm.id, sheetId: sid, ref: ref(rm) };
      const name = rm.props.name;
      if (perimeterRoom(rm)) row({ ...base, item: 'PL-INT', description: `${name}: walls, perimeter × height to soffit`, n: r, l: m(P), b: null, d: m(plasterH) });
      row({ ...base, item: 'PL-CEIL', description: `${name}: ceiling`, n: r, l: m2(A), b: null, d: null });
      row({ ...base, item: rm.props.finish === 'ceramic' ? 'FL-CER' : 'FL-VIT', description: `${name}: floor`, n: r, l: m2(A), b: null, d: null });
      row({ ...base, item: 'SK', description: `${name}: perimeter`, n: r, l: m(P), b: null, d: null });
    }

    for (const w of walls) {
      const dir = wallDir(w), c = mid(w.geom.a!, w.geom.b!), t = w.props.thickness!, off = t / 2 + 150;
      for (const sgn of [1, -1]) {
        const f = faceOf(classify(add(c, mul(normal(dir), sgn * off)), w));
        if (!f || f.kind === 'room') continue;
        const description = f.room ? `Wall face in ${f.room.props.name}` : f.kind === 'ext' ? 'External face' : 'Internal wall face (no room outline)';
        row({ elementId: w.id, sheetId: sid, ref: ref(w), item: f.item, description, n: r, l: m(w.props.length!), b: null, d: m(f.h) });
      }
      // Exposed wall ends (the outer corners of long walls) face outward on the adjoining facade.
      for (const [end, outward] of [[w.geom.a!, mul(dir, -1)], [w.geom.b!, dir]] as const) {
        const probe = (k: number) => add(end, mul(outward, k));
        const blocked = [50, 500, 1000, 2000, 3000].some((k) => inWall(probe(k), w) || rooms.some((rm) => pointInPolygon(probe(k), rm.geom.poly!)));
        if (blocked) continue;
        const sideOut = classify(add(probe(50), mul(normal(dir), off)), w) === 'ext' || classify(add(probe(50), mul(normal(dir), -off)), w) === 'ext';
        if (!sideOut) continue;
        row({ elementId: w.id, sheetId: sid, ref: ref(w), item: 'PL-EXT', description: 'Exposed wall end at corner', n: r, l: m(t), b: null, d: m(facadeH) });
      }
    }

    // Openings: IS 1200 Part 12 deductions, skirting at doors, and the count items.
    for (const o of openings) {
      const w = o.props.hostWall ? wallById.get(o.props.hostWall) : undefined;
      const oh = openingHeight(o), ow = o.props.width!, A = (ow * oh) / 1e6;
      const kind = o.type as 'door' | 'window';
      const it = openingItem(kind, o.props.mark!, ow, oh);
      if (!extraItems.has(it.key)) extraItems.set(it.key, it);
      row({ elementId: o.id, sheetId: sid, ref: ref(o), item: it.key, description: `${o.props.mark}${w ? ` in wall ${w.id.split(':')[1]}` : ''}`, n: r, l: null, b: null, d: null });
      if (!w) continue;
      // The opening's own direction: a gap between two corners can run across its host wall.
      const n = normal(o.geom.angle !== undefined ? { x: Math.cos(o.geom.angle), y: Math.sin(o.geom.angle) } : wallDir(w)), off = w.props.thickness! / 2 + 150;
      const faces = [classify(add(o.geom.pos!, mul(n, off)), w), classify(add(o.geom.pos!, mul(n, -off)), w)].map(faceOf).filter((f): f is Face => !!f);
      const base = { elementId: o.id, sheetId: sid, ref: ref(o) };
      if (kind === 'door') for (const f of faces) if (f.room && !isOpen(f.room)) row({ ...base, item: 'SK', description: `Less door ${o.props.mark} in ${f.room.props.name}`, n: r, l: m(ow), b: null, d: null, deduction: true });
      // Part 12: up to 0.5 m² nothing; to 3 m² one face (the external one when there is one); over 3 m² every face plus jambs.
      const oneFace = A > RULES.plaster.noDeductUptoM2 && A <= RULES.plaster.oneFaceUptoM2 ? faces.find((f) => f.kind === 'ext') ?? faces[0] : undefined;
      for (const f of faces) {
        const deduct = A > RULES.plaster.oneFaceUptoM2 || f === oneFace;
        const where = f.room ? f.room.props.name : f.kind === 'ext' ? 'external face' : 'internal face';
        // A face already measured through the opening (a wall row or a room perimeter) takes a deduction;
        // a face across a gap was never measured, so the wall over and under the opening is added instead.
        if (f.kind === 'room' || !o.props.inGap) {
          if (deduct) row({ ...base, item: f.item, description: `Less ${o.props.mark} (${where}, ${A > RULES.plaster.oneFaceUptoM2 ? 'over 3 m²' : 'one face, 0.5–3 m²'})`, n: r, l: m(ow), b: null, d: m(oh), deduction: true });
        } else {
          const hh = deduct ? f.h - oh : f.h;
          if (hh > 0) row({ ...base, item: f.item, description: `Wall face ${deduct ? 'over and under' : 'across'} ${o.props.mark} (${where}, drawn as a gap)`, n: r, l: m(ow), b: null, d: m(hh) });
        }
      }
      if (A > RULES.plaster.oneFaceUptoM2 && faces.some((f) => f.kind !== 'ext')) {
        row({ ...base, item: 'PL-INT', description: `Add jambs and soffit of ${o.props.mark} (over 3 m²)`, n: r, l: m(2 * oh + ow), b: m(w.props.thickness!), d: null });
      }
    }
  }

  // ---------------- Reinforcement by ratio (clearly estimated)
  const sheetName = new Map(sheets.map((s) => [s.id, s.name]));
  const label: Record<string, string> = { footing: 'Footings', column: 'Columns', beam: 'Beams', slab: 'Slabs' };
  for (const [kind, bySheet] of Object.entries(steel)) {
    for (const [sidStr, vol] of Object.entries(bySheet)) {
      if (vol <= 0) continue;
      const sid = Number(sidStr);
      row({ item: 'STL', elementId: null, sheetId: sid, ref: `${sheetName.get(sid)} · all ${label[kind].toLowerCase()}`, description: `${label[kind]}: concrete m³ × kg/m³ (estimated, no BBS)`, n: 1, l: round(vol, 3), b: v(`steel.${kind}`), d: null });
    }
  }

  // ---------------- Painting mirrors plaster
  for (const r of [...rows]) {
    const to = r.item === 'PL-INT' || r.item === 'PL-CEIL' ? 'PT-INT' : r.item === 'PL-EXT' ? 'PT-EXT' : null;
    if (to) rows.push({ ...r, item: to });
  }

  const used = new Set(rows.map((r) => r.item));
  const items = [...ITEMS, ...extraItems.values()].filter((it) => used.has(it.key));
  return { items, rows };
}

/** Quantity of one item: the sum of its rows. */
export const itemQty = (rows: MeasurementRow[], key: string) => rows.filter((r) => r.item === key).reduce((s, r) => s + r.qty, 0);

/**
 * Exterior test by flood fill on a 100 mm grid. Walls, openings across their gaps and closed rooms are solid,
 * grown by one cell so a hairline misfit can't leak. Returns null when the fill reaches over half of the
 * building's hull: some gap was missed and the answer can't be trusted.
 */
function exteriorMask(walls: Element[], openings: Element[], hull: Pt[], rooms: Element[]): ((p: Pt) => boolean) | null {
  if (!walls.length || hull.length < 3) return null;
  const cell = 100, margin = 2000;
  const all = walls.flatMap((w) => w.geom.poly!);
  const x0 = Math.min(...all.map((p) => p.x)) - margin, y0 = Math.min(...all.map((p) => p.y)) - margin;
  const nx = Math.ceil((Math.max(...all.map((p) => p.x)) + margin - x0) / cell) + 1;
  const ny = Math.ceil((Math.max(...all.map((p) => p.y)) + margin - y0) / cell) + 1;
  if (nx * ny > 6_000_000) return null;
  const at = (i: number, j: number) => j * nx + i;
  const raw = new Uint8Array(nx * ny);
  const paint = (poly: Pt[]) => {
    const i0 = Math.max(0, Math.floor((Math.min(...poly.map((p) => p.x)) - x0) / cell)), i1 = Math.min(nx - 1, Math.ceil((Math.max(...poly.map((p) => p.x)) - x0) / cell));
    const j0 = Math.max(0, Math.floor((Math.min(...poly.map((p) => p.y)) - y0) / cell)), j1 = Math.min(ny - 1, Math.ceil((Math.max(...poly.map((p) => p.y)) - y0) / cell));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (pointInPolygon({ x: x0 + i * cell, y: y0 + j * cell }, poly)) raw[at(i, j)] = 1;
    }
  };
  const byId = new Map(walls.map((w) => [w.id, w]));
  walls.forEach((w) => paint(w.geom.poly!));
  rooms.forEach((rm) => paint(rm.geom.poly!));
  for (const o of openings) {
    const w = o.props.hostWall ? byId.get(o.props.hostWall) : undefined;
    if (!w || !o.geom.pos) continue;
    const along = o.geom.angle !== undefined ? { x: Math.cos(o.geom.angle), y: Math.sin(o.geom.angle) } : unit(sub(w.geom.b!, w.geom.a!));
    const d = mul(along, (o.props.width ?? 900) / 2 + cell);
    paint(segmentRect(sub(o.geom.pos, d), add(o.geom.pos, d), w.props.thickness!));
  }
  const solid = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (!raw[at(i, j)]) continue;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      const a = i + di, b = j + dj;
      if (a >= 0 && b >= 0 && a < nx && b < ny) solid[at(a, b)] = 1;
    }
  }
  const out = new Uint8Array(nx * ny);
  const stack: number[] = [];
  const seed = (k: number) => { if (!solid[k] && !out[k]) { out[k] = 1; stack.push(k); } };
  for (let i = 0; i < nx; i++) { seed(at(i, 0)); seed(at(i, ny - 1)); }
  for (let j = 0; j < ny; j++) { seed(at(0, j)); seed(at(nx - 1, j)); }
  while (stack.length) {
    const k = stack.pop()!, i = k % nx, j = (k - i) / nx;
    if (i > 0) seed(k - 1);
    if (i < nx - 1) seed(k + 1);
    if (j > 0) seed(k - nx);
    if (j < ny - 1) seed(k + nx);
  }
  // Leak check: outside cells within the hull, against the hull's area.
  let inside = 0;
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    if (out[at(i, j)] && pointInPolygon({ x: x0 + i * cell, y: y0 + j * cell }, hull)) inside++;
  }
  if (inside * cell * cell > area(hull) * 0.5) return null;
  return (p: Pt) => {
    const i = Math.round((p.x - x0) / cell), j = Math.round((p.y - y0) / cell);
    if (i < 0 || j < 0 || i >= nx || j >= ny) return true;
    // A probe can land in the grown band beside a wall: then take the nearest open cell within 200 mm.
    for (let r = 0; r <= 2; r++) for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= nx || b >= ny) return true;
      if (!solid[at(a, b)]) return !!out[at(a, b)];
    }
    return false;
  };
}
