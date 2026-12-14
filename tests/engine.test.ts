// Every rule checked against a hand calculation. The sample house (scripts/make-sample-dxf.ts):
// 10230 x 8230 mm outside, 230 walls, one 115 partition, 9 columns 230x300, 9 footings 1500x1500.
// Defaults: floor 3000, slab 125, beam 450, footing 450, excavation 1500, PCC 100 with 150 offset, working space 300.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseDxf } from '../server/engine/ingest.ts';
import { recognise, resolveLayerMap, parseRoomLabel } from '../server/engine/recognise.ts';
import { measure, neededAssumptions, itemQty } from '../server/engine/quantities.ts';
import { rank } from '../server/engine/rates.ts';
import { ITEMS } from '../server/engine/rules.ts';
import { area, segmentRect } from '../server/engine/geometry.ts';
import { SAMPLE_ITEMS } from '../server/seed/sample-rates.ts';
import type { Element, SheetData } from '../server/engine/types.ts';

const sheet = parseDxf(readFileSync(new URL('../samples/sample-house.dxf', import.meta.url), 'utf8'));
const els = recognise(sheet, 1, resolveLayerMap(sheet, {}));
const input = [{ id: 1, name: 'GF', repeat: 1, elements: els }];
const { rows } = measure(input, {});
const q = (k: string) => itemQty(rows, k);
const count = (t: Element['type']) => els.filter((e) => e.type === t).length;

describe('ingestion', () => {
  it('reads units, layers and blocks', () => {
    expect(sheet.units).toBe('mm');
    expect(sheet.unitsAssumed).toBe(false);
    expect(sheet.inserts.find((i) => i.block === 'D1')?.w).toBe(1000);
  });
});

describe('recognition', () => {
  it('finds every element', () => {
    expect([count('wall'), count('column'), count('footing'), count('beam'), count('slab'), count('room'), count('door'), count('window')])
      .toEqual([14, 9, 9, 6, 1, 5, 5, 6]);
  });
  it('measures corners once: long walls out-to-out, short walls in-to-in', () => {
    const walls230 = els.filter((e) => e.type === 'wall' && e.props.thickness === 230);
    // external: 10230 bottom + 10000 top + 8000 right + 7770 left; internal spine 7540 + cross walls 9540
    const total = walls230.reduce((s, w) => s + w.props.length!, 0);
    expect(Math.round(total)).toBe(53080);
  });
  it('snaps the partition to 115 and hosts every opening in a wall', () => {
    expect(els.filter((e) => e.type === 'wall' && e.props.thickness === 115)).toHaveLength(1);
    expect(els.filter((e) => (e.type === 'door' || e.type === 'window') && !e.props.hostWall)).toHaveLength(0);
  });
  it('names rooms from the text inside them', () => {
    expect(els.filter((e) => e.type === 'room').map((r) => r.props.name).sort()).toEqual(['BEDROOM 1', 'BEDROOM 2', 'KITCHEN', 'LIVING', 'TOILET']);
    expect(els.find((e) => e.props.name === 'TOILET')?.props.finish).toBe('ceramic');
  });
  it('flags missing opening heights as assumptions', () => {
    const keys = neededAssumptions(input).map((a) => a.key);
    expect(keys).toContain('opening:W1:height');
    expect(keys).toContain('sheet:1:floorHeight');
  });
});

describe('quantities (IS 1200)', () => {
  it('earthwork: pits with working space, backfill = excavation − buried', () => {
    expect(q('EW-EXC')).toBeCloseTo(77.76, 6);          // 9 × 2.4 × 2.4 × 1.5
    // 77.76 − PCC 2.916 − footings 9.1125 − 9 column stubs 0.069 × (1.5 − 0.1 − 0.45)
    expect(q('EW-BF')).toBeCloseTo(77.76 - 2.916 - 9.1125 - 9 * 0.069 * 0.95, 2);
  });
  it('concrete', () => {
    expect(q('PCC-FDN')).toBeCloseTo(2.916, 6);         // 9 × 1.8 × 1.8 × 0.1
    expect(q('RCC-FTG')).toBeCloseTo(9.1125, 3); // 9 × 1.5 × 1.5 × 0.45
    // columns: 9 × 0.069 × ((3.0 − 0.125) + (0.95 + 0.45))
    expect(q('RCC-COL')).toBeCloseTo(9 * 0.069 * (2.875 + 1.4), 3);
    expect(q('RCC-SLB')).toBeCloseTo(10.23 * 8.23 * 0.125, 3);
  });
  it('masonry: deducts openings over 0.1 m² and embedded columns', () => {
    const gross = 53.08 * 0.23 * 2.55;
    const openings = (2.1 + 3 * 1.89 + 4 * 1.8 + 1.44 + 0.72) * 0.23;
    const columns = (8 * 0.069 + 0.23 * 0.07) * 2.55;
    expect(q('BW-230')).toBeCloseTo(gross - openings - columns, 3);
    expect(q('BW-115')).toBeCloseTo(4.27 * 2.55 - 0.75 * 2.1, 3); // half brick in m²
  });
  it('plaster: Part 12 thresholds', () => {
    // External: perimeter 36.92 × 3.0, less D1, 4×W1, W2, V1 (all 0.5–3 m², external face)
    expect(q('PL-EXT')).toBeCloseTo(36.92 * 3 - (2.1 + 7.2 + 1.44 + 0.72), 3);
    // Internal: room perimeters 76.63 × 2.875, less internal doors on one face
    expect(q('PL-INT')).toBeCloseTo(76.63 * 2.875 - (3 * 1.89 + 1.575), 3);
    expect(q('PT-INT')).toBeCloseTo(q('PL-INT') + q('PL-CEIL'), 3);
  });
  it('flooring and skirting', () => {
    expect(q('FL-CER')).toBeCloseTo(1.885 * 4.27, 3);
    // skirting: perimeters less each door width on each room side (D1 one side, D2 ×3 and D3 two sides)
    expect(q('SK')).toBeCloseTo(76.63 - (1.0 + 2 * 3 * 0.9 + 2 * 0.75), 3);
  });
  it('typical floors multiply superstructure but never foundations', () => {
    const r3 = measure([{ ...input[0], repeat: 3 }], {}).rows;
    expect(itemQty(r3, 'EW-EXC')).toBeCloseTo(q('EW-EXC'), 3);
    expect(itemQty(r3, 'RCC-SLB')).toBeCloseTo(q('RCC-SLB') * 3, 3);
  });
  it('rows add up: every quantity is the sum of N × L × B × D', () => {
    for (const r of rows) {
      const p = [r.l, r.b, r.d].reduce<number>((a, f) => (f === null ? a : a * f), r.n);
      expect(r.qty).toBeCloseTo(r.deduction ? -p : p, 9);
    }
  });
});

describe('rate matching', () => {
  const lib = SAMPLE_ITEMS.map(([code, description, unit, rate], i) => ({ id: i + 1, code, description, unit, rate }));
  const top = (key: string) => rank(ITEMS.find((i) => i.key === key)!, lib)[0]?.code;
  it('ranks the right schedule item first', () => {
    expect(top('RCC-COL')).toBe('S-5.2');
    expect(top('FW-SLB')).toBe('S-5.11');
    expect(top('BW-230')).toBe('S-6.1');
    expect(top('BLK')).toBe('S-6.4');
    expect(top('PL-INT')).toBe('S-13.1');
    expect(top('STL')).toBe('S-5.22');
  });
  it('a learned choice is suggested first', () => {
    expect(rank(ITEMS.find((i) => i.key === 'RCC-COL')!, lib, 9)[0].id).toBe(9);
  });
});

// Drawings without door blocks (common in Indian practice): openings are gaps in the walls with a mark
// tag beside them, and sizes come from the door and window schedule drawn on the sheet.
describe('tagged openings in wall gaps', () => {
  const L = (h: string, x0: number, x1: number, y: number) => ({ h, layer: 'WALL', a: { x: x0, y }, b: { x: x1, y } });
  const T = (h: string, layer: string, text: string, x: number, y: number) => ({ h, layer, text, pos: { x, y }, height: 150 });
  // A 150 mm wall along x with a 900 gap at 4000–4900 and a 1500 gap at 7000–8500.
  const spans: [number, number][] = [[0, 4000], [4900, 7000], [8500, 10000]];
  const sheet: SheetData = {
    units: 'mm', unitsAssumed: false, extents: { min: { x: 0, y: -1000 }, max: { x: 25000, y: 6000 } },
    layers: [{ name: 'WALL', count: 6 }, { name: 'DOOR WINDOW', count: 2 }, { name: 'TITLE', count: 8 }],
    lines: spans.flatMap(([a, b], i) => [L(`w${i}a`, a, b, 0), L(`w${i}b`, a, b, 150)]),
    polylines: [], arcs: [], inserts: [], blocks: {},
    texts: [
      T('t1', 'DOOR WINDOW', 'D2', 4450, 700), T('t2', 'DOOR WINDOW', 'S/D/W8', 7750, -600),
      // The schedule: marks in a column, sizes on the same rows.
      T('s1', 'TITLE', 'D1', 20000, 5000), T('z1', 'TITLE', '1200X2400', 22000, 5000),
      T('s2', 'TITLE', 'D2', 20000, 4500), T('z2', 'TITLE', '900X2400', 22000, 4500),
      T('s3', 'TITLE', 'D/W8', 20000, 4000), T('z3', 'TITLE', '1500X2400', 22000, 4000),
      T('s4', 'TITLE', 'W1', 20000, 3500), T('z4', 'TITLE', '1600X1475', 22000, 3500),
    ],
  };
  const found = recognise(sheet, 1, resolveLayerMap(sheet, {}));
  const openings = found.filter((e) => e.type === 'door' || e.type === 'window');

  it('takes 150 mm block walls as standard', () => {
    const walls = found.filter((e) => e.type === 'wall');
    expect(walls).toHaveLength(3);
    expect(walls.every((w) => w.props.thickness === 150 && w.confidence >= 0.9)).toBe(true);
  });
  it('places each tag in its gap with the scheduled size', () => {
    expect(openings.map((o) => [o.type, o.props.mark, o.props.width, o.props.height, o.props.inGap, Math.round(o.geom.pos!.x)]).sort())
      .toEqual([['door', 'D2', 900, 2400, true, 4450], ['door', 'S/D/W8', 1500, 2400, true, 7750]]);
    expect(openings.every((o) => o.props.hostWall && o.confidence >= 0.9)).toBe(true);
  });
  it('does not read the schedule itself as openings', () => {
    expect(openings.some((o) => o.source.handles[0].startsWith('s'))).toBe(false);
  });
  it('measures the wall over a gap opening', () => {
    // Masonry height 3000 − 125 slab = 2875. Walls 7.6 m; over D2 0.9 × 0.475; over S/D/W8 1.5 × 0.475; 150 mm block, m³.
    const { rows } = measure([{ id: 1, name: 'GF', repeat: 1, elements: found }], {});
    expect(itemQty(rows, 'BLK')).toBeCloseTo((7.6 * 2.875 + 0.9 * 0.475 + 1.5 * 0.475) * 0.15, 6);
    expect(itemQty(rows, 'BW-115')).toBe(0);
  });
});

describe('wide openings between wall ends', () => {
  const L = (h: string, a: [number, number], b: [number, number]) => ({ h, layer: 'WALL', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] } });
  const T = (h: string, layer: string, text: string, x: number, y: number) => ({ h, layer, text, pos: { x, y }, height: 150 });
  // Top and bottom 150 walls end at x = 0; the left side is a 3850 sliding door between their ends.
  const sheet: SheetData = {
    units: 'mm', unitsAssumed: false, extents: { min: { x: -1000, y: -1000 }, max: { x: 25000, y: 6000 } },
    layers: [{ name: 'WALL', count: 6 }, { name: 'DOOR WINDOW', count: 1 }, { name: 'TITLE', count: 6 }],
    lines: [
      L('t1', [0, 3925], [5075, 3925]), L('t2', [0, 4075], [5075, 4075]),
      L('b1', [0, -75], [5075, -75]), L('b2', [0, 75], [5075, 75]),
      L('r1', [4925, 75], [4925, 3925]), L('r2', [5075, 75], [5075, 3925]),
    ],
    polylines: [], arcs: [], inserts: [], blocks: {},
    texts: [
      T('tag', 'DOOR WINDOW', 'S/D/W1', 450, 2000),
      T('s1', 'TITLE', 'S/D/W1', 20000, 5000), T('z1', 'TITLE', '3850X2400', 22000, 5000),
      T('s2', 'TITLE', 'D1', 20000, 4500), T('z2', 'TITLE', '1200X2400', 22000, 4500),
      T('s3', 'TITLE', 'W1', 20000, 4000), T('z3', 'TITLE', '1600X1475', 22000, 4000),
    ],
  };
  it('finds the gap between two parallel wall ends', () => {
    const o = recognise(sheet, 1, resolveLayerMap(sheet, {})).find((e) => e.type === 'door')!;
    expect([o.props.mark, o.props.width, o.props.inGap, Math.round(o.geom.pos!.x), Math.round(o.geom.pos!.y), o.confidence]).toEqual(['S/D/W1', 3850, true, 75, 2000, 0.9]);
  });
});

describe('external faces without room outlines', () => {
  // A 230 mm shell, 12 × 10 m, with a 3 m wide, 4 m deep recess in the top side. Hull-based tests call the
  // recess walls internal; the flood fill from outside reaches them.
  const W = (id: string, a: [number, number], b: [number, number]): Element => {
    const A = { x: a[0], y: a[1] }, B = { x: b[0], y: b[1] };
    return { id, sheetId: 1, type: 'wall', geom: { a: A, b: B, poly: segmentRect(A, B, 230) }, props: { thickness: 230, length: Math.hypot(b[0] - a[0], b[1] - a[1]) }, confidence: 1, notes: [], source: { handles: [], layer: 'W' }, verified: true };
  };
  const shell = [
    W('s1:W1', [-115, 0], [12115, 0]), W('s1:W2', [12000, 0], [12000, 10000]), W('s1:W3', [0, -115], [0, 10115]),
    W('s1:W4', [-115, 10000], [4615, 10000]), W('s1:W5', [7385, 10000], [12115, 10000]),
    W('s1:W6', [4500, 10115], [4500, 5885]), W('s1:W7', [7500, 10115], [7500, 5885]), W('s1:W8', [4385, 6000], [7615, 6000]),
  ];
  it('counts the recess walls as external', () => {
    const { rows } = measure([{ id: 1, name: 'GF', repeat: 1, elements: shell }], {});
    const faces = rows.filter((r) => r.item === 'PL-EXT' && r.description === 'External face');
    expect(faces).toHaveLength(8); // one face each: the inner faces stay internal
    const ext = new Set(faces.map((r) => r.elementId));
    expect([...ext].sort()).toEqual(['s1:W1', 's1:W2', 's1:W3', 's1:W4', 's1:W5', 's1:W6', 's1:W7', 's1:W8']);
  });
});

describe('rooms from labels', () => {
  it('reads names and sizes, and skips shafts, lifts and voids', () => {
    expect(parseRoomLabel('MASTER BED ROOM 6030 X 3650')).toEqual({ name: 'MASTER BED ROOM', a: 6030, b: 3650 });
    expect(parseRoomLabel('BED R00M -03 3510X3345')).toEqual({ name: 'BED ROOM -03', a: 3510, b: 3345 });
    expect(parseRoomLabel('KITCHEN 3.0 x 3.6')).toEqual({ name: 'KITCHEN', a: 3000, b: 3600 });
    expect(parseRoomLabel('O.T.S 2400 X 4690')).toBeNull();
    expect(parseRoomLabel('LIFT 2450 X 2000')).toBeNull();
    expect(parseRoomLabel('PLUMBING SHAFT')).toBeNull();
    expect(parseRoomLabel('3800X2400')).toBeNull();
  });

  // Two rooms side by side in a 230 shell: BED ROOM 3000 × 4000 (clear) and BALCONY 1500 × 4000.
  const L = (h: string, a: [number, number], b: [number, number]) => ({ h, layer: 'A-WALL', a: { x: a[0], y: a[1] }, b: { x: b[0], y: b[1] } });
  const T = (h: string, text: string, x: number, y: number) => ({ h, layer: 'ROOM TEXT', text, pos: { x, y }, height: 150 });
  const sheet: SheetData = {
    units: 'mm', unitsAssumed: false, extents: { min: { x: -1000, y: -1000 }, max: { x: 6000, y: 5000 } },
    layers: [{ name: 'A-WALL', count: 8 }, { name: 'ROOM TEXT', count: 2 }],
    lines: [
      // bedroom: clear 0..3000 × 0..4000, 230 walls left, bottom, top, and a 230 wall at 3000..3230 to the balcony
      L('l1', [-230, -230], [-230, 4230]), L('l2', [0, 0], [0, 4000]),
      L('b1', [-230, -230], [3230, -230]), L('b2', [0, 0], [3000, 0]),
      L('t1', [-230, 4230], [3230, 4230]), L('t2', [0, 4000], [3000, 4000]),
      L('m1', [3000, 0], [3000, 4000]), L('m2', [3230, -230], [3230, 4230]),
      // balcony 3230..4730, open on the far side (a railing line only)
      L('r1', [4730, 0], [4730, 4000]), L('bb', [3230, 0], [4730, 0]), L('bt', [3230, 4000], [4730, 4000]),
    ],
    polylines: [], arcs: [], inserts: [], blocks: {},
    texts: [T('x1', 'BED ROOM 3000 X 4000', 400, 2000), T('x2', 'BALCONY 1500X4000', 3300, 2000)],
  };
  const found = recognise(sheet, 1, resolveLayerMap(sheet, { 'ROOM TEXT': 'room' }));
  const rooms = found.filter((e) => e.type === 'room');
  it('fits each label to the walls around it', () => {
    const bed = rooms.find((r) => r.props.name === 'BED ROOM')!;
    expect(bed.confidence).toBe(0.9);
    expect(bed.geom.poly!.map((p) => [Math.round(p.x), Math.round(p.y)])).toEqual([[0, 0], [3000, 0], [3000, 4000], [0, 4000]]);
    const bal = rooms.find((r) => r.props.name === 'BALCONY')!;
    expect(bal.props.finish).toBe('ceramic');
    expect(Math.round(area(bal.geom.poly!) / 1e4) / 100).toBe(6);
  });
  it('plasters a closed room round its perimeter and a balcony wall as external', () => {
    const { rows } = measure([{ id: 1, name: 'GF', repeat: 1, elements: found }], {});
    const bed = rooms.find((r) => r.props.name === 'BED ROOM')!;
    // 14 m perimeter × (3000 − 125) to the soffit
    expect(rows.filter((r) => r.elementId === bed.id && r.item === 'PL-INT').reduce((s, r) => s + r.qty, 0)).toBeCloseTo(14 * 2.875, 6);
    const wallToBalcony = found.find((e) => e.type === 'wall' && Math.abs(e.geom.a!.x - 3115) < 1 && Math.abs(e.geom.b!.x - 3115) < 1)!;
    expect(rows.some((r) => r.elementId === wallToBalcony.id && r.item === 'PL-EXT' && r.description === 'Wall face in BALCONY')).toBe(true);
    expect(itemQty(rows, 'FL-VIT')).toBeCloseTo(12, 6);
    expect(itemQty(rows, 'FL-CER')).toBeCloseTo(6, 6);
  });
});
