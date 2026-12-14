// The review workflow end to end on a fresh PostgreSQL database per test (PGlite unless TEST_DATABASE_URL is set).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { one, run, type DB } from '../server/db.ts';
import { testDb } from './testdb.ts';
import * as S from '../server/services.ts';

const dxf = readFileSync(new URL('../samples/sample-house.dxf', import.meta.url));
let db: DB, pid: number, sid: number;
const qty = async (k: string) => (await S.compute(db, pid)).lines.find((l) => l.key === k)?.qty ?? 0;

beforeEach(async () => {
  db = await testDb();
  await S.seed(db);
  pid = await S.createProject(db, { name: 'Test house' });
  sid = await S.addSheet(db, pid, { name: 'house.dxf', buf: dxf }, { floorName: 'GF', floorHeight: 3000 }, 'Tester');
});
afterEach(() => db.close());

describe('review workflow', () => {
  it('a floor height entered at upload is not queued', async () => {
    const keys = (await S.compute(db, pid)).queue.map((q: any) => q.key);
    expect(keys).not.toContain(`sheet:${sid}:floorHeight`);
    expect(keys).toContain('slab.thickness');
  });

  it('changing an assumption changes quantities and is recorded', async () => {
    const before = await qty('RCC-SLB');
    await S.resolveAssumption(db, pid, 'slab.thickness', 150, 'Tester');
    expect(await qty('RCC-SLB')).toBeCloseTo((before * 150) / 125, 3);
    expect((await S.compute(db, pid)).queue.some((q: any) => q.key === 'slab.thickness')).toBe(false);
  });

  it('deleting an element removes its rows; corrections are kept as training data', async () => {
    const before = await qty('BW-115');
    await S.updateElement(db, `s${sid}:W1`, { deleted: true }, 'Tester'); // the 115 partition
    expect(await qty('BW-115')).toBe(0);
    expect(before).toBeGreaterThan(0);
    expect((await one(db, 'SELECT COUNT(*)::int AS n FROM corrections WHERE action = ?', 'delete'))?.n).toBe(1);
  });

  it('a wall height override changes only that wall', async () => {
    const before = await qty('BW-115');
    await S.updateElement(db, `s${sid}:W1`, { props: { heightOverride: 1200 } }, 'Tester');
    expect(await qty('BW-115')).toBeCloseTo(4.27 * 1.2 - 0.75 * 1.2, 3); // door is taller than the wall: deduct up to the wall height
    expect(await qty('BW-115')).toBeLessThan(before);
  });

  it('splitting a wall keeps its quantity', async () => {
    const before = await qty('BW-230');
    await S.splitElement(db, `s${sid}:W2`, 0.4, 'Tester');
    expect(await qty('BW-230')).toBeCloseTo(before, 6);
  });

  it('tracing a wall adds masonry', async () => {
    const before = await qty('BW-230');
    await S.traceElement(db, { sheetId: sid, type: 'wall', points: [{ x: 1000, y: 2000 }, { x: 3000, y: 2000 }], thickness: 230 }, 'Tester');
    expect(await qty('BW-230')).toBeCloseTo(before + 2 * 0.23 * 2.55, 3);
  });

  it('retyping is limited to compatible elements', async () => {
    await expect(S.updateElement(db, `s${sid}:W2`, { type: 'door' }, 'Tester')).rejects.toThrow();
    await S.updateElement(db, `s${sid}:W2`, { type: 'beam' }, 'Tester');
    expect((await S.compute(db, pid)).lines.find((l) => l.key === 'RCC-BM')).toBeTruthy();
  });

  it('sign-off needs an empty queue, and any change voids it', async () => {
    await expect(S.signOff(db, pid, 'A Engineer')).rejects.toThrow(/still need/);
    for (const q of (await S.compute(db, pid)).queue) {
      if (q.kind === 'assumption') await S.resolveAssumption(db, pid, q.key, undefined, 'Tester');
      if (q.kind === 'element') await S.updateElement(db, q.id, { verified: true }, 'Tester');
    }
    const c = await S.compute(db, pid);
    for (const l of c.lines) if (l.rateItem) await S.chooseRate(db, pid, l.key, { rateItemId: l.rateItem.id }, 'Tester');
    else await S.chooseRate(db, pid, l.key, { manualRate: 100 }, 'Tester');
    expect((await S.compute(db, pid)).queue).toHaveLength(0);
    await S.signOff(db, pid, 'A Engineer');
    expect((await S.compute(db, pid)).project.verifiedBy).toBe('A Engineer');
    await S.resolveAssumption(db, pid, 'slab.thickness', 150, 'Tester');
    expect((await S.compute(db, pid)).project.verifiedBy).toBeNull();
  });

  it('a confirmed rate is suggested first on the next project', async () => {
    const lib = (await S.compute(db, pid)).project.rateLibraryId!;
    const alt = (await S.libraryItems(db, lib)).find((r) => r.code === 'S-2.2')!;
    await S.chooseRate(db, pid, 'EW-EXC', { rateItemId: alt.id }, 'Tester');
    const p2 = await S.createProject(db, { name: 'Next house' });
    await S.addSheet(db, p2, { name: 'house.dxf', buf: dxf }, { floorName: 'GF' }, 'Tester');
    const line = (await S.compute(db, p2)).lines.find((l) => l.key === 'EW-EXC')!;
    expect(line.rateItem?.code).toBe('S-2.2');
    expect(line.confirmed).toBe(false); // still needs confirming on this project
  });

  it('imports a rate library from CSV', async () => {
    const r = await S.importLibrary(db, { name: 'CPWD DSR', edition: 'Test', csv: 'code,description,unit,rate\n"2.8.1","Earth work in excavation, foundation trenches",cum,"1,234.50"\n' });
    expect(r.count).toBe(1);
    expect((await S.libraryItems(db, r.id))[0].rate).toBe(1234.5);
  });

  it('remembers layer mappings for the next upload', async () => {
    await S.setLayerMap(db, sid, { 'A-ROOM': 'ignore' }, 'Tester');
    expect((await S.sheetDetail(db, sid)).elements.filter((e) => e.type === 'room')).toHaveLength(0);
    const s2 = await S.addSheet(db, pid, { name: 'ff.dxf', buf: dxf }, { floorName: 'FF' }, 'Tester');
    expect((await S.sheetDetail(db, s2)).layerMap['A-ROOM']).toBe('ignore');
  });

  it('a floor area box limits what is measured, and can be cleared', async () => {
    const all = (await S.sheetDetail(db, sid)).elements.length;
    const ext = (await S.sheetDetail(db, sid)).data.extents;
    const midX = (ext.min.x + ext.max.x) / 2;
    await S.setRegion(db, sid, { min: { x: ext.min.x - 500, y: ext.min.y - 500 }, max: { x: midX, y: ext.max.y + 500 } }, 'Tester');
    const half = await S.sheetDetail(db, sid);
    expect(half.region).not.toBeNull();
    expect(half.elements.length).toBeGreaterThan(0);
    expect(half.elements.length).toBeLessThan(all);
    expect(half.data.lines.every((l) => (l.a.x + l.b.x) / 2 <= midX)).toBe(true);
    await S.setRegion(db, sid, null, 'Tester');
    expect((await S.sheetDetail(db, sid)).elements.length).toBe(all);
    await expect(S.setRegion(db, sid, { min: { x: 0, y: 0 }, max: { x: 200, y: 200 } }, 'Tester')).rejects.toThrow(/too small/);
  });

  it('saves another floor from the same drawing with its own box', async () => {
    const ext = (await S.sheetDetail(db, sid)).data.extents;
    const box = { min: { x: ext.min.x - 500, y: ext.min.y - 500 }, max: { x: ext.max.x + 500, y: ext.max.y + 500 } };
    const before = await qty('BW-230');
    const s2 = await S.addFloorFromSheet(db, sid, { region: box, floorName: 'FF', repeat: 2 }, 'Tester');
    const d2 = await S.sheetDetail(db, s2);
    expect(d2.fileName).toBe('house.dxf');
    expect(d2.region).toEqual(box);
    expect(d2.elements.length).toBe((await S.sheetDetail(db, sid)).elements.length);
    expect(await qty('BW-230')).toBeCloseTo(before * 3, 2); // GF + FF × 2
    expect((await S.compute(db, pid)).sheets.map((s) => s.floorName)).toEqual(['GF', 'FF']);
  });

  it('tops up the sample library on an existing database', async () => {
    await run(db, "DELETE FROM rate_items WHERE code = 'S-6.4'");
    await S.seed(db);
    const lib = (await S.compute(db, pid)).project.library!;
    expect((await S.libraryItems(db, lib.id)).some((i) => i.code === 'S-6.4')).toBe(true);
    expect((await S.libraryItems(db, lib.id)).filter((i) => i.code === 'S-6.1')).toHaveLength(1);
  });
});
