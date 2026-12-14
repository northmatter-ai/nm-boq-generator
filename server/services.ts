// Project service: ingestion → recognition → building model → quantities → rates → review queue.
import { all, insertId, now, one, run, tx, type DB } from './db.ts';
import { parseDxf, parseDwg, IngestError } from './engine/ingest.ts';
import { recognise, resolveLayerMap, findHost } from './engine/recognise.ts';
import { measure, neededAssumptions, type SheetInput } from './engine/quantities.ts';
import { rank, applyIndex, type Candidate, type RateItem } from './engine/rates.ts';
import { RULES, RULES_VERSION } from './engine/rules.ts';
import { cropSheet, toRegion, type Region } from './engine/region.ts';
import { asRect, centroid, dist, mul, rotate, segmentRect, add, sub, area } from './engine/geometry.ts';
import { ELEMENT_TYPES, TRADES as TRADES_ORDER, type Element, type ElementType, type LayerTarget, type MeasurementRow, type Pt, type QuantityItem, type SheetData } from './engine/types.ts';
import { SAMPLE_ITEMS, SAMPLE_LIBRARY } from './seed/sample-rates.ts';

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const bad = (msg: string) => new HttpError(400, msg);
const notFound = (what = 'Not found') => new HttpError(404, what);

// ------------------------------------------------------------------ seed
export async function seed(db: DB) {
  await tx(db, async (db) => {
    await run(db, 'SELECT pg_advisory_xact_lock(7243101)');
    const sample = await one(db, 'SELECT id FROM rate_libraries WHERE is_sample ORDER BY id LIMIT 1');
    if (sample) {
      // Items added to the sample library in later versions (it is illustrative, so updating it in place is safe).
      const have = new Set((await all(db, 'SELECT code FROM rate_items WHERE library_id = ?', sample.id)).map((r) => r.code));
      for (const [code, description, unit, rate] of SAMPLE_ITEMS) {
        if (!have.has(code)) await run(db, 'INSERT INTO rate_items (library_id, code, description, unit, rate) VALUES (?, ?, ?, ?, ?)', sample.id, code, description, unit, rate);
      }
    }
    if (await one(db, 'SELECT id FROM rate_libraries LIMIT 1')) return;
    const lib = await insertId(db, 'INSERT INTO rate_libraries (name, edition, note, is_sample, created_at) VALUES (?, ?, ?, true, ?)',
      SAMPLE_LIBRARY.name, SAMPLE_LIBRARY.edition, SAMPLE_LIBRARY.note, now());
    for (const [code, description, unit, rate] of SAMPLE_ITEMS) {
      await run(db, 'INSERT INTO rate_items (library_id, code, description, unit, rate) VALUES (?, ?, ?, ?, ?)', lib, code, description, unit, rate);
    }
  });
}

// ------------------------------------------------------------------ rows → objects
const toElement = (r: Record<string, any>): Element => ({
  id: r.id, sheetId: r.sheet_id, type: r.type, geom: r.geom, props: r.props,
  confidence: r.confidence, notes: r.notes, source: r.source, verified: !!r.verified,
});
const elementsOf = async (db: DB, sheetId: number) => (await all(db, 'SELECT * FROM elements WHERE sheet_id = ? AND NOT deleted ORDER BY seq', sheetId)).map(toElement);
const sheetData = (r: Record<string, any>) => r.data as SheetData;
const regionOf = (r: Record<string, any>) => (r.region ?? null) as Region | null;
const layerMapOf = (r: Record<string, any>) => r.layer_map as Record<string, LayerTarget>;
const json = (v: unknown) => JSON.stringify(v);
/** What recognition and review work on: the whole drawing, or only the floor area boxed on it. */
const workingData = (r: Record<string, any>) => { const reg = regionOf(r); return reg ? cropSheet(sheetData(r), reg) : sheetData(r); };

/** Insert elements in batches: one statement per few hundred rows, in recognition order. */
async function insertElements(db: DB, projectId: number, els: Element[], origin = 'auto') {
  const COLS = 11;
  for (let i = 0; i < els.length; i += 400) {
    const batch = els.slice(i, i + 400);
    const values = batch.map((_, k) => `(${Array.from({ length: COLS }, (_, j) => `$${k * COLS + j + 1}`).join(', ')})`).join(', ');
    await db.query(`INSERT INTO elements (id, project_id, sheet_id, type, geom, props, confidence, notes, source, verified, origin) VALUES ${values}`,
      batch.flatMap((e) => [e.id, projectId, e.sheetId, e.type, json(e.geom), json(e.props), e.confidence, json(e.notes), json(e.source), e.verified, origin]));
  }
}

const logCorrection = (db: DB, projectId: number, elementId: string, action: string, before: string | null, after: string | null, user: string) =>
  run(db, 'INSERT INTO corrections (project_id, element_id, action, before, after, by_user, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    projectId, elementId, action, before, after, user, now());

/** Any change to the drawings, elements, assumptions or rates voids a sign-off. */
async function touch(db: DB, projectId: number) {
  await run(db, 'UPDATE projects SET updated_at = ?, verified_by = NULL, verified_at = NULL, verified_snapshot = NULL WHERE id = ?', now(), projectId);
}

// ------------------------------------------------------------------ projects
export async function listProjects(db: DB) {
  const out = [];
  for (const p of await all(db, 'SELECT * FROM projects ORDER BY updated_at DESC')) {
    const c = await compute(db, p.id);
    out.push({ id: p.id as number, name: p.name as string, type: p.type as string, location: p.location as string, total: c.totals.total, open: c.queue.length, verifiedBy: p.verified_by as string | null, updatedAt: iso(p.updated_at), sheets: c.sheets.length });
  }
  return out;
}

export async function getProjectRow(db: DB, id: number) {
  const p = await one(db, 'SELECT * FROM projects WHERE id = ?', id);
  if (!p) throw notFound('Project not found');
  return p;
}

export type ProjectInput = { name?: string; type?: string; location?: string; rateLibraryId?: number; costIndex?: number; locationFactor?: number; gstPct?: number };

function cleanProject(b: ProjectInput, partial: boolean) {
  const out: Record<string, any> = {};
  if (b.name !== undefined || !partial) {
    const name = String(b.name ?? '').trim();
    if (!name) throw bad('Name the project.');
    out.name = name.slice(0, 120);
  }
  if (b.type !== undefined) {
    if (!['residential', 'commercial'].includes(b.type)) throw bad('Type is residential or commercial.');
    out.type = b.type;
  }
  if (b.location !== undefined) out.location = String(b.location).trim().slice(0, 120);
  if (b.rateLibraryId !== undefined) out.rate_library_id = b.rateLibraryId;
  const num = (k: keyof ProjectInput, col: string, min: number, max: number, label: string) => {
    if (b[k] === undefined) return;
    const x = Number(b[k]);
    if (!Number.isFinite(x) || x < min || x > max) throw bad(`${label} must be between ${min} and ${max}.`);
    out[col] = x;
  };
  num('costIndex', 'cost_index', 1, 1000, 'Cost index');
  num('locationFactor', 'location_factor', 0.1, 5, 'Location factor');
  num('gstPct', 'gst_pct', 0, 28, 'GST');
  return out;
}

export async function createProject(db: DB, b: ProjectInput) {
  const v = cleanProject(b, false);
  if (v.rate_library_id !== undefined && !(await one(db, 'SELECT id FROM rate_libraries WHERE id = ?', v.rate_library_id))) throw bad('Unknown rate library.');
  const lib = v.rate_library_id ?? (await one(db, 'SELECT id FROM rate_libraries ORDER BY is_sample, id DESC LIMIT 1'))?.id ?? null;
  const t = now();
  return insertId(db, `INSERT INTO projects (name, type, location, rate_library_id, cost_index, location_factor, gst_pct, created_at, updated_at)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.name, v.type ?? 'residential', v.location ?? '', lib, v.cost_index ?? 100, v.location_factor ?? 1, v.gst_pct ?? 18, t, t);
}

export async function updateProject(db: DB, id: number, b: ProjectInput) {
  await getProjectRow(db, id);
  const v = cleanProject(b, true);
  const keys = Object.keys(v);
  if (!keys.length) return;
  if (v.rate_library_id !== undefined && !(await one(db, 'SELECT id FROM rate_libraries WHERE id = ?', v.rate_library_id))) throw bad('Unknown rate library.');
  await run(db, `UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => v[k]), id);
  await touch(db, id);
}

export async function deleteProject(db: DB, id: number) {
  await getProjectRow(db, id);
  await run(db, 'DELETE FROM projects WHERE id = ?', id);
}

// ------------------------------------------------------------------ sheets
const savedLayerMap = async (db: DB) => Object.fromEntries((await all(db, 'SELECT layer, target FROM layer_maps')).map((r) => [r.layer, r.target as LayerTarget]));

export async function addSheet(db: DB, projectId: number, file: { name: string; buf: Buffer }, meta: { floorName: string; floorHeight?: number; repeat?: number }, user: string) {
  await getProjectRow(db, projectId);
  const floorName = meta.floorName.trim().slice(0, 40);
  if (!floorName) throw bad('Name the floor this sheet shows, for example GF plan.');
  const repeat = Math.max(1, Math.min(60, Math.round(meta.repeat ?? 1)));
  const ext = file.name.toLowerCase().split('.').pop();
  let data: SheetData;
  try {
    if (ext === 'dxf') data = parseDxf(file.buf.toString('utf8'));
    else if (ext === 'dwg') data = await parseDwg(file.buf);
    else throw new IngestError('Upload a DXF or DWG file. Vector PDF, scans and IFC come in later phases.');
  } catch (e) {
    if (e instanceof IngestError) throw bad(e.message);
    throw e;
  }

  return tx(db, async (db) => {
    const prev = await one(db, 'SELECT MAX(version) AS v FROM sheets WHERE project_id = ? AND floor_name = ?', projectId, floorName);
    const layerMap = resolveLayerMap(data, await savedLayerMap(db));
    const sheetId = await insertId(db, 'INSERT INTO sheets (project_id, file_name, floor_name, repeat, version, data, layer_map, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      projectId, file.name.slice(0, 200), floorName, repeat, (prev?.v ?? 0) + 1, json(data), json(layerMap), now());
    await insertElements(db, projectId, recognise(data, sheetId, layerMap));
    if (meta.floorHeight && meta.floorHeight > 1500 && meta.floorHeight < 10000) {
      await run(db, `INSERT INTO assumptions (project_id, key, label, value, unit, reason, sheet_id, resolved_by, resolved_at)
               VALUES (?, ?, ?, ?, 'mm', 'Entered at upload', ?, ?, ?)`,
        projectId, `sheet:${sheetId}:floorHeight`, `${floorName}: floor-to-floor height`, Math.round(meta.floorHeight), sheetId, user, now());
    }
    await ensureAssumptions(db, projectId);
    await touch(db, projectId);
    return sheetId;
  });
}

/** A sheet's row; the drawing itself (often megabytes) only when asked for. */
export async function getSheet(db: DB, sheetId: number, withData = false) {
  const s = await one(db, `SELECT id, project_id, file_name, floor_name, repeat, version, layer_map, region, uploaded_at${withData ? ', data' : ''} FROM sheets WHERE id = ?`, sheetId);
  if (!s) throw notFound('Sheet not found');
  return s;
}

/** By default the data is cropped to the sheet's floor area; `full` returns the whole drawing for the area picker. */
export async function sheetDetail(db: DB, sheetId: number, full = false) {
  const s = await getSheet(db, sheetId, true);
  const whole = sheetData(s);
  const region = regionOf(s);
  return {
    id: s.id as number, projectId: s.project_id as number, fileName: s.file_name as string, floorName: s.floor_name as string, repeat: s.repeat as number, version: s.version as number,
    layerMap: layerMapOf(s), region, span: spanOf(whole),
    data: full || !region ? whole : cropSheet(whole, region), elements: await elementsOf(db, sheetId),
  };
}

/** The larger side of the drawing's extents, in mm. Large spans usually mean several plans on one sheet. */
const spanOf = (d: SheetData) => Math.round(Math.max(d.extents.max.x - d.extents.min.x, d.extents.max.y - d.extents.min.y));
export const sheetSpan = async (db: DB, sheetId: number) => {
  const r = await one(db, "SELECT data->'extents' AS e FROM sheets WHERE id = ?", sheetId);
  if (!r) throw notFound('Sheet not found');
  return spanOf({ extents: r.e } as SheetData);
};

function parseRegion(b: unknown): Region {
  const r = b as { min?: Pt; max?: Pt } | null | undefined;
  if (!r?.min || !r?.max) throw bad('Draw a box around the floor plan first.');
  const reg = toRegion({ x: Number(r.min.x), y: Number(r.min.y) }, { x: Number(r.max.x), y: Number(r.max.y) });
  if (!reg) throw bad('That box is too small. Draw it around a whole floor plan.');
  return reg;
}

/** Measure only what lies inside the box (or the whole drawing when null). Re-reads the sheet, so review edits on it are replaced. */
export async function setRegion(db: DB, sheetId: number, body: unknown, user: string) {
  const s = await getSheet(db, sheetId, true);
  const region = body === null ? null : parseRegion(body);
  await tx(db, async (db) => {
    await run(db, 'UPDATE sheets SET region = ? WHERE id = ?', region ? json(region) : null, sheetId);
    await rerun(db, s.project_id, sheetId, workingData({ ...s, region }), layerMapOf(s), user);
  });
}

/** Save another floor from the same uploaded drawing: same file, a different box. */
export async function addFloorFromSheet(db: DB, sheetId: number, b: { region?: unknown; floorName?: string; repeat?: number }, user: string) {
  const s = await getSheet(db, sheetId, true);
  const region = parseRegion(b.region);
  const floorName = String(b.floorName ?? '').trim().slice(0, 40);
  if (!floorName) throw bad('Name the floor, for example 1st floor plan.');
  const repeat = Math.max(1, Math.min(60, Math.round(Number(b.repeat) || 1)));
  return tx(db, async (db) => {
    const prev = await one(db, 'SELECT MAX(version) AS v FROM sheets WHERE project_id = ? AND floor_name = ?', s.project_id, floorName);
    // Copy the drawing inside the database rather than sending it back and forth.
    const id = (await one(db, `INSERT INTO sheets (project_id, file_name, floor_name, repeat, version, data, layer_map, region, uploaded_at)
                               SELECT project_id, file_name, ?, ?, ?, data, layer_map, ?, ? FROM sheets WHERE id = ? RETURNING id`,
      floorName, repeat, (prev?.v ?? 0) + 1, json(region), now(), sheetId))!.id as number;
    // Same file, same units: carry over a confirmed unit scale so it isn't asked again.
    const units = await one(db, 'SELECT * FROM assumptions WHERE project_id = ? AND key = ? AND resolved_by IS NOT NULL', s.project_id, `sheet:${sheetId}:units`);
    if (units) {
      await run(db, `INSERT INTO assumptions (project_id, key, label, value, unit, reason, sheet_id, resolved_by, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        s.project_id, `sheet:${id}:units`, String(units.label).replace(s.floor_name, floorName), units.value, units.unit, units.reason, id, units.resolved_by, units.resolved_at);
    }
    await insertElements(db, s.project_id, recognise(cropSheet(sheetData(s), region), id, layerMapOf(s)));
    await logCorrection(db, s.project_id, `sheet:${id}`, 'floor-from-sheet', String(sheetId), json(region), user);
    await ensureAssumptions(db, s.project_id);
    await touch(db, s.project_id);
    return id;
  });
}

export async function updateSheet(db: DB, sheetId: number, b: { floorName?: string; repeat?: number }) {
  const s = await getSheet(db, sheetId);
  if (b.floorName !== undefined) {
    const n = String(b.floorName).trim().slice(0, 40);
    if (!n) throw bad('Floor name cannot be empty.');
    await run(db, 'UPDATE sheets SET floor_name = ? WHERE id = ?', n, sheetId);
  }
  if (b.repeat !== undefined) await run(db, 'UPDATE sheets SET repeat = ? WHERE id = ?', Math.max(1, Math.min(60, Math.round(Number(b.repeat) || 1))), sheetId);
  await touch(db, s.project_id);
}

export async function deleteSheet(db: DB, sheetId: number) {
  const s = await getSheet(db, sheetId);
  await tx(db, async (db) => {
    await run(db, 'DELETE FROM sheets WHERE id = ?', sheetId);
    await ensureAssumptions(db, s.project_id);
    await touch(db, s.project_id);
  });
}

/** Save layer mappings (reused on later uploads) and re-run recognition on this sheet. Replaces edits on it. */
export async function setLayerMap(db: DB, sheetId: number, map: Record<string, LayerTarget>, user: string) {
  const s = await getSheet(db, sheetId, true);
  const valid = new Set<string>([...ELEMENT_TYPES, 'ignore']);
  const data = workingData(s);
  const current = layerMapOf(s);
  const next = { ...current };
  await tx(db, async (db) => {
    for (const [layer, target] of Object.entries(map)) {
      if (!valid.has(target)) throw bad(`Unknown element type ${target}.`);
      if (!(layer in current)) continue;
      next[layer] = target;
      await run(db, 'INSERT INTO layer_maps (layer, target, updated_at) VALUES (?, ?, ?) ON CONFLICT (layer) DO UPDATE SET target = excluded.target, updated_at = excluded.updated_at',
        layer.toUpperCase(), target, now());
    }
    await run(db, 'UPDATE sheets SET layer_map = ? WHERE id = ?', json(next), sheetId);
    await rerun(db, s.project_id, sheetId, data, next, user);
  });
}

async function rerun(db: DB, projectId: number, sheetId: number, data: SheetData, map: Record<string, LayerTarget>, user: string) {
  await logCorrection(db, projectId, `sheet:${sheetId}`, 'rerun', null, json(map), user);
  await run(db, 'DELETE FROM elements WHERE sheet_id = ?', sheetId);
  await insertElements(db, projectId, recognise(data, sheetId, map));
  await ensureAssumptions(db, projectId);
  await touch(db, projectId);
}

function scaleSheet(data: SheetData, k: number): SheetData {
  const P = (p: Pt) => mul(p, k);
  return {
    ...data,
    extents: { min: P(data.extents.min), max: P(data.extents.max) },
    lines: data.lines.map((l) => ({ ...l, a: P(l.a), b: P(l.b) })),
    polylines: data.polylines.map((p) => ({ ...p, pts: p.pts.map(P) })),
    arcs: data.arcs.map((a) => ({ ...a, c: P(a.c), r: a.r * k })),
    inserts: data.inserts.map((i) => ({ ...i, pos: P(i.pos), w: i.w * k, d: i.d * k })),
    texts: data.texts.map((t) => ({ ...t, pos: P(t.pos), height: t.height * k })),
    blocks: Object.fromEntries(Object.entries(data.blocks).map(([n, b]) => [n, {
      lines: b.lines.map((l) => ({ a: P(l.a), b: P(l.b) })),
      polylines: b.polylines.map((p) => ({ ...p, pts: p.pts.map(P) })),
      arcs: b.arcs.map((a) => ({ ...a, c: P(a.c), r: a.r * k })),
    }])),
  };
}

// ------------------------------------------------------------------ assumptions
async function sheetInputs(db: DB, projectId: number): Promise<SheetInput[]> {
  // Only the units flag from the drawing: the drawing itself can be megabytes.
  const rows = await all(db, "SELECT id, floor_name, repeat, (data->>'unitsAssumed')::boolean AS units_assumed FROM sheets WHERE project_id = ? ORDER BY id", projectId);
  const els = await all(db, 'SELECT e.* FROM elements e JOIN sheets s ON s.id = e.sheet_id WHERE s.project_id = ? AND NOT e.deleted ORDER BY e.seq', projectId);
  return rows.map((s) => ({
    id: s.id, name: s.floor_name, repeat: s.repeat, unitsAssumed: !!s.units_assumed, elements: els.filter((e) => e.sheet_id === s.id).map(toElement),
  }));
}

async function ensureAssumptions(db: DB, projectId: number) {
  const needed = neededAssumptions(await sheetInputs(db, projectId));
  const keys = new Set(needed.map((n) => n.key));
  for (const n of needed) {
    await run(db, `INSERT INTO assumptions (project_id, key, label, value, unit, reason, sheet_id) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (project_id, key) DO NOTHING`,
      projectId, n.key, n.label, n.value, n.unit, n.reason, n.sheetId);
  }
  for (const a of await all(db, 'SELECT key FROM assumptions WHERE project_id = ? AND resolved_by IS NULL', projectId)) {
    if (!keys.has(a.key)) await run(db, 'DELETE FROM assumptions WHERE project_id = ? AND key = ?', projectId, a.key);
  }
}

export async function resolveAssumption(db: DB, projectId: number, key: string, value: number | undefined, user: string) {
  const a = await one(db, 'SELECT * FROM assumptions WHERE project_id = ? AND key = ?', projectId, key);
  if (!a) throw notFound('Assumption not found');
  const v = value === undefined ? a.value : Number(value);
  if (!Number.isFinite(v) || v <= 0) throw bad('Enter a positive number.');
  await tx(db, async (db) => {
    await run(db, 'UPDATE assumptions SET value = ?, resolved_by = ?, resolved_at = ? WHERE project_id = ? AND key = ?', v, user, now(), projectId, key);
    await logCorrection(db, projectId, `assumption:${key}`, 'resolve', String(a.value), String(v), user);
    const unitsKey = /^sheet:(\d+):units$/.exec(key);
    if (unitsKey && v !== a.value) {
      const s = await getSheet(db, Number(unitsKey[1]), true);
      const k = v / a.value;
      const data = scaleSheet(sheetData(s), k);
      const reg = regionOf(s);
      const region = reg ? { min: mul(reg.min, k), max: mul(reg.max, k) } : null;
      await run(db, 'UPDATE sheets SET data = ?, region = ? WHERE id = ?', json(data), region ? json(region) : null, s.id);
      await rerun(db, projectId, s.id, region ? cropSheet(data, region) : data, layerMapOf(s), user);
    }
    await touch(db, projectId);
  });
}

// ------------------------------------------------------------------ elements (review edits)
const FAMILY: Record<ElementType, string> = { wall: 'linear', beam: 'linear', column: 'rect', footing: 'rect', slab: 'area', room: 'area', door: 'opening', window: 'opening' };
export const retypeOptions = (t: ElementType) => ELEMENT_TYPES.filter((x) => FAMILY[x] === FAMILY[t] || (FAMILY[t] === 'rect' && FAMILY[x] === 'area'));

async function getElement(db: DB, id: string) {
  const r = await one(db, 'SELECT * FROM elements WHERE id = ?', id);
  if (!r) throw notFound('Element not found');
  return { row: r, el: toElement(r) };
}

async function saveElement(db: DB, projectId: number, before: Element, after: Element, action: string, user: string, deleted = false) {
  await run(db, 'UPDATE elements SET type = ?, geom = ?, props = ?, confidence = ?, notes = ?, verified = ?, deleted = ? WHERE id = ?',
    after.type, json(after.geom), json(after.props), after.confidence, json(after.notes), after.verified, deleted, after.id);
  await logCorrection(db, projectId, after.id, action, json(before), json(after), user);
}

export type ElementPatch = { type?: ElementType; props?: Partial<Element['props']>; verified?: boolean; deleted?: boolean };

export async function updateElement(db: DB, id: string, patch: ElementPatch, user: string) {
  const { row, el } = await getElement(db, id);
  const next: Element = structuredClone(el);
  let action = 'edit';
  if (patch.type && patch.type !== el.type) {
    if (!retypeOptions(el.type).includes(patch.type)) throw bad(`A ${el.type} can't become a ${patch.type}.`);
    next.type = patch.type;
    action = 'retype';
    if (FAMILY[patch.type] === 'area' && FAMILY[el.type] === 'rect') { next.props = {}; }
    if (patch.type === 'room' && !next.props.name) next.props.name = 'Room';
  }
  if (patch.props) {
    const allowed: (keyof Element['props'])[] = ['thickness', 'heightOverride', 'width', 'height', 'mark', 'name', 'finish', 'w', 'd'];
    for (const k of allowed) {
      if (!(k in patch.props)) continue;
      const val = (patch.props as any)[k];
      if (val === null || val === '') { delete (next.props as any)[k]; continue; }
      if (['mark', 'name', 'finish'].includes(k)) (next.props as any)[k] = String(val).trim().slice(0, 60);
      else {
        const x = Number(val);
        if (!Number.isFinite(x) || x <= 0 || x > 50_000) throw bad(`${k} must be a positive size in mm.`);
        (next.props as any)[k] = Math.round(x);
      }
    }
    if (next.props.mark) next.props.mark = next.props.mark.toUpperCase();
    rebuildGeom(next);
  }
  if (patch.verified !== undefined) { next.verified = !!patch.verified; if (action === 'edit') action = patch.verified ? 'verify' : 'unverify'; }
  if (action !== 'verify' && action !== 'unverify') next.verified = true; // the engineer has looked at it
  if (next.verified) next.confidence = Math.max(next.confidence, 1);
  await tx(db, async (db) => {
    if (patch.deleted) await saveElement(db, row.project_id, el, next, 'delete', user, true);
    else await saveElement(db, row.project_id, el, next, action, user);
    await ensureAssumptions(db, row.project_id);
    await touch(db, row.project_id);
  });
}

function rebuildGeom(e: Element) {
  if ((e.type === 'wall' || e.type === 'beam') && e.geom.a && e.geom.b && e.props.thickness) {
    e.geom.poly = segmentRect(e.geom.a, e.geom.b, e.props.thickness);
  }
  if ((e.type === 'column' || e.type === 'footing') && e.geom.poly && e.props.w && e.props.d) {
    const r = asRect(e.geom.poly);
    const c = r?.c ?? centroid(e.geom.poly);
    const dir = r?.dir ?? { x: 1, y: 0 };
    const ang = Math.atan2(dir.y, dir.x);
    const hw = e.props.w / 2, hd = e.props.d / 2;
    e.geom.poly = [{ x: -hw, y: -hd }, { x: hw, y: -hd }, { x: hw, y: hd }, { x: -hw, y: hd }].map((q) => add(c, rotate(q, ang)));
  }
}

export async function splitElement(db: DB, id: string, at: number, user: string) {
  const { row, el } = await getElement(db, id);
  if (el.type !== 'wall' && el.type !== 'beam') throw bad('Only walls and beams can be split.');
  const f = Math.min(0.95, Math.max(0.05, Number(at) || 0.5));
  const a = el.geom.a!, b = el.geom.b!;
  const m = add(a, mul(sub(b, a), f));
  const part = (suffix: string, p: Pt, q: Pt): Element => ({
    ...structuredClone(el), id: `${el.id}${suffix}`, verified: true, confidence: 1,
    geom: { a: p, b: q, poly: segmentRect(p, q, el.props.thickness!) }, props: { ...el.props, length: dist(p, q) },
  });
  const parts = [part('a', a, m), part('b', m, b)];
  await tx(db, async (db) => {
    if (await one(db, 'SELECT id FROM elements WHERE id IN (?, ?)', parts[0].id, parts[1].id)) throw bad('This wall was already split; split one of its parts.');
    await run(db, 'UPDATE elements SET deleted = true WHERE id = ?', id);
    await insertElements(db, row.project_id, parts, 'manual');
    // Openings follow whichever part they sit on.
    for (const o of (await all(db, "SELECT * FROM elements WHERE sheet_id = ? AND type IN ('door','window') AND NOT deleted", el.sheetId)).map(toElement)) {
      if (o.props.hostWall !== id) continue;
      const { host } = findHost(o.geom.pos!, o.props.width ?? 900, parts);
      o.props.hostWall = host?.id ?? parts[0].id;
      await run(db, 'UPDATE elements SET props = ? WHERE id = ?', json(o.props), o.id);
    }
    await logCorrection(db, row.project_id, id, 'split', json(el), json(parts), user);
    await touch(db, row.project_id);
  });
}

export type TraceInput = { sheetId: number; type: ElementType; points: Pt[]; thickness?: number; width?: number; mark?: string; name?: string };

export async function traceElement(db: DB, b: TraceInput, user: string) {
  const s = await getSheet(db, b.sheetId);
  if (!ELEMENT_TYPES.includes(b.type)) throw bad('Unknown element type.');
  const pts = (b.points ?? []).map((p) => ({ x: Number(p.x), y: Number(p.y) }));
  if (pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) throw bad('Bad points.');
  const n = ((await one(db, "SELECT COUNT(*)::int AS n FROM elements WHERE sheet_id = ? AND origin = 'manual'", b.sheetId))?.n ?? 0) + 1;
  const prefix = { wall: 'W', column: 'C', beam: 'B', slab: 'S', footing: 'F', door: 'D', window: 'N', room: 'R' }[b.type];
  const base = { id: `s${b.sheetId}:${prefix}m${n}`, sheetId: b.sheetId, type: b.type, confidence: 1, notes: ['Traced in review'], source: { handles: [], layer: 'traced' }, verified: true };
  let el: Element;
  if (b.type === 'wall' || b.type === 'beam') {
    if (pts.length !== 2 || dist(pts[0], pts[1]) < 100) throw bad('Click both ends of the centreline.');
    const t = Math.round(Number(b.thickness) || 230);
    el = { ...base, geom: { a: pts[0], b: pts[1], poly: segmentRect(pts[0], pts[1], t) }, props: { thickness: t, length: dist(pts[0], pts[1]) } };
  } else if (b.type === 'column' || b.type === 'footing') {
    if (pts.length !== 2) throw bad('Click two opposite corners.');
    const [p, q] = pts;
    const poly = [p, { x: q.x, y: p.y }, q, { x: p.x, y: q.y }];
    const w = Math.abs(q.x - p.x), d = Math.abs(q.y - p.y);
    if (w < 100 || d < 100) throw bad('That rectangle is under 100 mm.');
    el = { ...base, geom: { poly }, props: { w: Math.round(Math.max(w, d)), d: Math.round(Math.min(w, d)) } };
  } else if (b.type === 'room' || b.type === 'slab') {
    if (pts.length < 3 || area(pts) < 250_000) throw bad('Click at least three corners around an area over 0.25 m².');
    el = { ...base, geom: { poly: pts }, props: b.type === 'room' ? { name: (b.name ?? 'Room').trim() || 'Room', finish: RULES.wetRooms.test(b.name ?? '') ? 'ceramic' : 'vitrified' } : {} };
  } else {
    if (pts.length !== 1) throw bad('Click where the opening sits.');
    const width = Math.round(Number(b.width) || (b.type === 'door' ? 900 : 1200));
    const walls = (await elementsOf(db, b.sheetId)).filter((e) => e.type === 'wall');
    const { host, inGap } = findHost(pts[0], width, walls);
    if (!host) throw bad('Place the opening on a wall.');
    el = {
      ...base, geom: { pos: pts[0], angle: Math.atan2(host.geom.b!.y - host.geom.a!.y, host.geom.b!.x - host.geom.a!.x) },
      props: { mark: (b.mark ?? '').trim().toUpperCase() || `${b.type === 'door' ? 'D' : 'W'}-${width}`, width, hostWall: host.id, inGap },
    };
  }
  await tx(db, async (db) => {
    await insertElements(db, s.project_id, [el], 'manual');
    await logCorrection(db, s.project_id, el.id, 'trace', null, json(el), user);
    await ensureAssumptions(db, s.project_id);
    await touch(db, s.project_id);
  });
  return el.id;
}

// ------------------------------------------------------------------ rates
export async function libraryItems(db: DB, libraryId: number): Promise<RateItem[]> {
  return (await all(db, 'SELECT id, code, description, unit, rate FROM rate_items WHERE library_id = ? ORDER BY id', libraryId)) as RateItem[];
}

export async function chooseRate(db: DB, projectId: number, itemKey: string, b: { rateItemId?: number; manualRate?: number; note?: string }, user: string) {
  const p = await getProjectRow(db, projectId);
  if (b.rateItemId) {
    const ri = await one(db, 'SELECT * FROM rate_items WHERE id = ? AND library_id = ?', Number(b.rateItemId), p.rate_library_id);
    if (!ri) throw bad('That rate is not in the project\'s rate library.');
    await tx(db, async (db) => {
      await run(db, `INSERT INTO rate_choices (project_id, item_key, rate_item_id, manual_rate, manual_note, confirmed_by, confirmed_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)
               ON CONFLICT (project_id, item_key) DO UPDATE SET rate_item_id = excluded.rate_item_id, manual_rate = NULL, manual_note = NULL, confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at`,
        projectId, itemKey, ri.id, user, now());
      await run(db, `INSERT INTO match_memory (library_id, item_key, rate_item_id, count) VALUES (?, ?, ?, 1)
               ON CONFLICT (library_id, item_key) DO UPDATE SET
                 count = CASE WHEN match_memory.rate_item_id = excluded.rate_item_id THEN match_memory.count + 1 ELSE 1 END,
                 rate_item_id = excluded.rate_item_id`,
        p.rate_library_id, memoryKey(itemKey), ri.id);
      await touch(db, projectId);
    });
    return;
  }
  const r = Number(b.manualRate);
  if (!Number.isFinite(r) || r <= 0) throw bad('Enter a rate in rupees, or pick one from the library.');
  await run(db, `INSERT INTO rate_choices (project_id, item_key, rate_item_id, manual_rate, manual_note, confirmed_by, confirmed_at) VALUES (?, ?, NULL, ?, ?, ?, ?)
           ON CONFLICT (project_id, item_key) DO UPDATE SET rate_item_id = NULL, manual_rate = excluded.manual_rate, manual_note = excluded.manual_note, confirmed_by = excluded.confirmed_by, confirmed_at = excluded.confirmed_at`,
    projectId, itemKey, r, String(b.note ?? 'Market rate').slice(0, 120), user, now());
  await touch(db, projectId);
}

/** Door/window items are per mark; they share what the engine learns. */
const memoryKey = (k: string) => k.replace(/^(DR|WN)-.*/, '$1');

export async function importLibrary(db: DB, b: { name: string; edition: string; csv: string }) {
  const name = String(b.name ?? '').trim(), edition = String(b.edition ?? '').trim();
  if (!name || !edition) throw bad('Name the library and its edition, for example CPWD DSR, 2023.');
  const rows = parseCsv(String(b.csv ?? ''));
  if (rows.length < 2) throw bad('The CSV needs a header row and at least one item.');
  const head = rows[0].map((h) => h.toLowerCase().trim());
  const col = (names: string[]) => head.findIndex((h) => names.includes(h));
  const ci = col(['code', 'item code', 'item no', 'sl no', 'item']), di = col(['description', 'desc', 'item description']), ui = col(['unit', 'uom']), ri = col(['rate', 'rate (rs)', 'rate (₹)', 'amount']);
  if (ci < 0 || di < 0 || ui < 0 || ri < 0) throw bad('The CSV needs columns code, description, unit and rate.');
  const items = rows.slice(1).filter((r) => r.length > 1).map((r, i) => {
    const rate = Number(String(r[ri] ?? '').replace(/[₹,\s]/g, ''));
    if (!r[ci] || !r[di] || !Number.isFinite(rate)) throw bad(`Row ${i + 2}: code, description and a numeric rate are required.`);
    return [r[ci].trim(), r[di].trim(), r[ui]?.trim() || 'each', rate] as const;
  });
  return tx(db, async (db) => {
    const id = await insertId(db, 'INSERT INTO rate_libraries (name, edition, note, is_sample, created_at) VALUES (?, ?, NULL, false, ?)', name, edition, now());
    for (let i = 0; i < items.length; i += 500) {
      const batch = items.slice(i, i + 500);
      await db.query(`INSERT INTO rate_items (library_id, code, description, unit, rate) VALUES ${batch.map((_, k) => `($1, $${k * 4 + 2}, $${k * 4 + 3}, $${k * 4 + 4}, $${k * 4 + 5})`).join(', ')}`,
        [id, ...batch.flat()]);
    }
    return { id, count: items.length };
  });
}

function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); out.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((c) => c.trim()));
}

// ------------------------------------------------------------------ compute: the BOQ and its review queue
export type BoqLine = QuantityItem & {
  qty: number; baseRate: number | null; rate: number | null; amount: number;
  rateItem: RateItem | null; manualRate: number | null; manualNote: string | null;
  confirmed: boolean; confirmedBy: string | null; candidates: Candidate[];
};

export type QueueItem =
  | { kind: 'element'; id: string; sheetId: number; title: string; detail: string; confidence: number }
  | { kind: 'assumption'; key: string; label: string; value: number; unit: string; reason: string; sheetId: number | null }
  | { kind: 'rate'; key: string; title: string; detail: string; amount: number };

export async function compute(db: DB, projectId: number) {
  const p = await getProjectRow(db, projectId);
  const sheets = await sheetInputs(db, projectId);
  const assumptions = await all(db, 'SELECT * FROM assumptions WHERE project_id = ? ORDER BY sheet_id IS NOT NULL, seq', projectId);
  const values = Object.fromEntries(assumptions.map((a) => [a.key, a.value as number]));
  const { items, rows } = measure(sheets, values);

  const lib = p.rate_library_id ? await libraryItems(db, p.rate_library_id) : [];
  const libRow = p.rate_library_id ? await one(db, 'SELECT * FROM rate_libraries WHERE id = ?', p.rate_library_id) : undefined;
  const choices = new Map((await all(db, 'SELECT * FROM rate_choices WHERE project_id = ?', projectId)).map((c) => [c.item_key, c]));
  const memory = new Map(p.rate_library_id ? (await all(db, 'SELECT * FROM match_memory WHERE library_id = ?', p.rate_library_id)).map((m) => [m.item_key, m.rate_item_id as number]) : []);
  const sheetRows = await all(db, 'SELECT id, file_name, floor_name, repeat, version, region, uploaded_at FROM sheets WHERE project_id = ? ORDER BY id', projectId);
  const libById = new Map(lib.map((r) => [r.id, r]));

  const qtyOf = new Map<string, number>();
  for (const r of rows) qtyOf.set(r.item, (qtyOf.get(r.item) ?? 0) + r.qty);

  const lines: BoqLine[] = items.map((it) => {
    const qty = Math.round((qtyOf.get(it.key) ?? 0) * 1000) / 1000;
    const choice = choices.get(it.key);
    const candidates = rank(it, lib, memory.get(memoryKey(it.key)));
    let rateItem: RateItem | null = null, manualRate: number | null = null;
    if (choice?.rate_item_id && libById.has(choice.rate_item_id)) rateItem = libById.get(choice.rate_item_id)!;
    else if (choice?.manual_rate) manualRate = choice.manual_rate;
    else if (candidates[0]) rateItem = candidates[0];
    const confirmed = !!choice && (!!manualRate || !!(choice.rate_item_id && libById.has(choice.rate_item_id)));
    const baseRate = manualRate ?? rateItem?.rate ?? null;
    // Market rates are entered at today's prices; only schedule rates take the cost index and location factor.
    const rate = baseRate === null ? null : manualRate !== null ? manualRate : applyIndex(baseRate, p.cost_index, p.location_factor);
    const amount = rate === null ? 0 : Math.round(qty * rate);
    return {
      ...it, qty, baseRate, rate, amount, rateItem: rateItem ? { id: rateItem.id, code: rateItem.code, description: rateItem.description, unit: rateItem.unit, rate: rateItem.rate } : null,
      manualRate, manualNote: choice?.manual_note ?? null, confirmed, confirmedBy: choice?.confirmed_by ?? null, candidates,
    };
  });
  const order = (t: string) => TRADES_ORDER.indexOf(t as any);
  lines.sort((a, b) => order(a.trade) - order(b.trade));

  const byTrade = TRADES_ORDER.map((t) => ({ trade: t, amount: lines.filter((l) => l.trade === t).reduce((s, l) => s + l.amount, 0) })).filter((t) => t.amount > 0 || lines.some((l) => l.trade === t.trade));
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const gst = Math.round((subtotal * p.gst_pct) / 100);

  // Review queue, by risk: low-confidence elements, then assumptions, then unconfirmed rates by value.
  const queue: QueueItem[] = [];
  for (const s of sheets) {
    for (const e of s.elements) {
      if (e.verified || e.confidence >= RULES.reviewConfidence) continue;
      queue.push({ kind: 'element', id: e.id, sheetId: s.id, title: `${titleCase(e.type)} ${e.id.split(':')[1]} on ${s.name}`, detail: e.notes.join('; ') || 'Low confidence', confidence: e.confidence });
    }
  }
  queue.sort((a, b) => (a as any).confidence - (b as any).confidence);
  for (const a of assumptions) {
    if (a.resolved_by) continue;
    queue.push({ kind: 'assumption', key: a.key, label: a.label, value: a.value, unit: a.unit, reason: a.reason, sheetId: a.sheet_id });
  }
  const unconfirmed = lines.filter((l) => !l.confirmed && l.qty !== 0).sort((a, b) => b.amount - a.amount);
  for (const l of unconfirmed) {
    queue.push({ kind: 'rate', key: l.key, title: shortDesc(l.description), detail: l.rateItem ? `Suggested ${l.rateItem.code}` : 'No rate found', amount: l.amount });
  }

  return {
    project: {
      id: p.id, name: p.name, type: p.type, location: p.location, rateLibraryId: p.rate_library_id, costIndex: p.cost_index,
      locationFactor: p.location_factor, gstPct: p.gst_pct, verifiedBy: p.verified_by as string | null, verifiedAt: p.verified_at ? iso(p.verified_at) : null,
      library: libRow ? { id: libRow.id, name: libRow.name, edition: libRow.edition, isSample: !!libRow.is_sample } : null,
      rulesVersion: RULES_VERSION,
    },
    sheets: sheetRows.map((s) => ({
      id: s.id as number, fileName: s.file_name as string, floorName: s.floor_name as string, repeat: s.repeat as number, version: s.version as number,
      uploadedAt: iso(s.uploaded_at), region: regionOf(s),
      counts: countBy(sheets.find((x) => x.id === s.id)!.elements.map((e) => e.type)),
    })),
    lines, rows, queue,
    assumptions: assumptions.map((a) => ({ key: a.key, label: a.label, value: a.value, unit: a.unit, reason: a.reason, sheetId: a.sheet_id, resolvedBy: a.resolved_by, resolvedAt: a.resolved_at ? iso(a.resolved_at) : null })),
    totals: { byTrade, subtotal, gstPct: p.gst_pct, gst, total: subtotal + gst },
  };
}

export async function signOff(db: DB, projectId: number, name: string) {
  const who = String(name ?? '').trim();
  if (who.length < 2) throw bad('Enter the verifying engineer\'s name.');
  const c = await compute(db, projectId);
  if (!c.sheets.length) throw bad('Upload a drawing first.');
  if (c.queue.length) throw bad(`${c.queue.length} ${c.queue.length === 1 ? 'item still needs' : 'items still need'} review.`);
  const snap = { total: c.totals.total, rulesVersion: RULES_VERSION, library: c.project.library, costIndex: c.project.costIndex, locationFactor: c.project.locationFactor };
  await run(db, 'UPDATE projects SET verified_by = ?, verified_at = ?, verified_snapshot = ? WHERE id = ?', who.slice(0, 80), now(), json(snap), projectId);
}

export function elementRows(rows: MeasurementRow[], elementId: string) {
  return rows.filter((r) => r.elementId === elementId);
}

/** Timestamps come back from PostgreSQL as Dates; the API sends ISO strings. */
const iso = (d: Date | string) => (d instanceof Date ? d.toISOString() : String(d));
const titleCase = (s: string) => s[0].toUpperCase() + s.slice(1);
const shortDesc = (s: string) => (s.length > 70 ? `${s.slice(0, 68)}…` : s);
function countBy(xs: string[]) {
  const m: Record<string, number> = {};
  for (const x of xs) m[x] = (m[x] ?? 0) + 1;
  return m;
}
