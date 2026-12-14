// Ingestion: turn an uploaded drawing into one standard SheetData in real-world millimetres.
// DXF is read with dxf-parser. DWG is read in-process with LibreDWG (WebAssembly), or through
// ODA File Converter instead when ODA_CONVERTER points at it.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BlockGeom, Pt, SheetData } from './types.ts';

const DxfParser = createRequire(import.meta.url)('dxf-parser') as new () => { parseSync(s: string): any };

const UNIT_SCALE: Record<number, [SheetData['units'], number]> = {
  1: ['in', 25.4], 2: ['ft', 304.8], 4: ['mm', 1], 5: ['cm', 10], 6: ['m', 1000],
};

export class IngestError extends Error {}

export async function parseDwg(buf: Buffer): Promise<SheetData> {
  if (process.env.ODA_CONVERTER) return parseDxf(odaToDxf(buf, process.env.ODA_CONVERTER));
  return toSheet(await readDwg(buf));
}

// ---- LibreDWG (WebAssembly). Loaded once, on the first DWG upload. GPL-3.0.
let libredwg: Promise<{ lib: any; DWG: number }> | null = null;
function loadLibreDwg() {
  libredwg ??= (async () => {
    // The package's CommonJS build is broken; its ES module build works in Node.
    const entry = import.meta.resolve('@mlightcad/libredwg-web'); // → dist/libredwg-web.js (the "import" condition)
    const dir = dirname(dirname(fileURLToPath(entry)));
    const mod = await import(entry);
    const lib = await mod.LibreDwg.create(join(dir, 'wasm') + '/');
    return { lib, DWG: mod.Dwg_File_Type.DWG };
  })();
  return libredwg;
}

/** Read a DWG and reshape its model space into the same raw form dxf-parser produces. */
async function readDwg(buf: Buffer): Promise<RawDrawing> {
  const { lib, DWG } = await loadLibreDwg();
  let dwg: any;
  try {
    dwg = lib.dwg_read_data(new Uint8Array(buf), DWG);
  } catch (e) {
    throw new IngestError(`This DWG could not be read (${(e as Error).message}). Save it as DXF and upload that instead.`);
  }
  if (!dwg) throw new IngestError('This DWG could not be read. Save it as DXF and upload that instead.');
  let db: any;
  try { db = lib.convert(dwg); } finally { lib.dwg_free(dwg); }
  const records: any[] = db.tables?.BLOCK_RECORD?.entries ?? [];
  const model = records.find((b) => String(b.name).toUpperCase() === '*MODEL_SPACE');
  const entities = (model?.entities ?? db.entities ?? []).filter((e: any) => !e.isInPaperSpace);
  const blocks: RawDrawing['blocks'] = {};
  for (const b of records) {
    if (!b.name || String(b.name).startsWith('*')) continue;
    blocks[b.name] = { position: b.basePoint, entities: (b.entities ?? []).map(fromDwg).filter(Boolean) };
  }
  return { header: { $INSUNITS: db.header?.INSUNITS }, entities: entities.map(fromDwg).filter(Boolean), blocks };
}

function fromDwg(e: any): any {
  const base = { type: e.type, layer: e.layer, handle: e.handle };
  // Mirrored objects are stored in object coordinates with the extrusion pointing down: X runs backwards.
  if ((e.extrusionDirection?.z ?? 1) < 0) e = mirrorOcs(e);
  switch (e.type) {
    case 'LINE': return { ...base, vertices: [e.startPoint, e.endPoint] };
    // DWG keeps "closed" in bit 512 of an LWPOLYLINE's flag (DXF uses bit 1).
    case 'LWPOLYLINE': return { ...base, vertices: e.vertices, shape: (e.flag & 512) !== 0 };
    case 'POLYLINE2D': return { ...base, type: 'POLYLINE', vertices: e.vertices, shape: (e.flag & 1) !== 0 };
    case 'ARC': return { ...base, center: e.center, radius: e.radius, startAngle: e.startAngle, endAngle: e.endAngle };
    case 'CIRCLE': return { ...base, center: e.center, radius: e.radius };
    // DWG stores rotation in radians; dxf-parser gives degrees.
    case 'INSERT': return { ...base, name: e.name, position: e.insertionPoint, rotation: ((e.rotation ?? 0) * 180) / Math.PI, xScale: e.xScale, yScale: e.yScale };
    case 'TEXT': return { ...base, text: e.text, startPoint: e.startPoint, textHeight: e.textHeight };
    case 'MTEXT': return { ...base, text: e.text, position: e.insertionPoint, height: e.textHeight };
    default: return null;
  }
}

function mirrorOcs(e: any): any {
  const fx = (p: any) => (p ? { ...p, x: -p.x } : p);
  switch (e.type) {
    case 'INSERT': return { ...e, insertionPoint: fx(e.insertionPoint), rotation: Math.PI - (e.rotation ?? 0), xScale: -(e.xScale ?? 1) };
    case 'ARC': return { ...e, center: fx(e.center), startAngle: Math.PI - e.endAngle, endAngle: Math.PI - e.startAngle };
    case 'CIRCLE': return { ...e, center: fx(e.center) };
    case 'LWPOLYLINE': case 'POLYLINE2D': return { ...e, vertices: e.vertices.map(fx) };
    case 'TEXT': return { ...e, startPoint: fx(e.startPoint) };
    case 'MTEXT': return { ...e, insertionPoint: fx(e.insertionPoint) };
    default: return e;
  }
}

type RawDrawing = { header?: { $INSUNITS?: number }; entities: any[]; blocks?: Record<string, { position: any; entities: any[] }> };

function odaToDxf(buf: Buffer, exe: string): string {
  const inDir = mkdtempSync(join(tmpdir(), 'boq-in-'));
  const outDir = mkdtempSync(join(tmpdir(), 'boq-out-'));
  try {
    writeFileSync(join(inDir, 'sheet.dwg'), buf);
    execFileSync(exe, [inDir, outDir, 'ACAD2018', 'DXF', '0', '1', '*.DWG'], { timeout: 120_000 });
    const out = readdirSync(outDir).find((f) => f.toLowerCase().endsWith('.dxf'));
    if (!out) throw new IngestError('ODA File Converter produced no DXF.');
    return readFileSync(join(outDir, out), 'utf8');
  } finally {
    rmSync(inDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  }
}

export function parseDxf(text: string): SheetData {
  let dxf: any;
  try {
    dxf = new DxfParser().parseSync(text);
  } catch (e) {
    throw new IngestError(`This file could not be read as DXF (${(e as Error).message}).`);
  }
  if (!dxf?.entities) throw new IngestError('This DXF has no entities.');
  return toSheet(dxf);
}

/** Shared by DXF and DWG: raw entities (dxf-parser shape) → SheetData in mm. */
function toSheet(dxf: RawDrawing): SheetData {

  const insUnits = Number(dxf.header?.$INSUNITS ?? 0);
  let units: SheetData['units'] = 'mm', k = 1, unitsAssumed = false;
  if (UNIT_SCALE[insUnits]) [units, k] = UNIT_SCALE[insUnits];
  else {
    // Unitless drawing: a building under 500 units across is almost certainly drawn in metres.
    unitsAssumed = true;
    const span = rawSpan(dxf.entities);
    if (span > 0 && span < 500) { units = 'm'; k = 1000; }
  }
  const P = (p: any): Pt => ({ x: (p?.x ?? 0) * k, y: (p?.y ?? 0) * k });

  const blocks: Record<string, BlockGeom> = {};
  for (const [name, b] of Object.entries<any>(dxf.blocks ?? {})) {
    if (name.startsWith('*')) continue; // model/paper space and anonymous dimension blocks
    const g: BlockGeom = { lines: [], polylines: [], arcs: [] };
    const base = P(b.position);
    const L = (p: any) => { const q = P(p); return { x: q.x - base.x, y: q.y - base.y }; };
    for (const e of b.entities ?? []) {
      if (e.type === 'LINE' && e.vertices?.length === 2) g.lines.push({ a: L(e.vertices[0]), b: L(e.vertices[1]) });
      else if ((e.type === 'LWPOLYLINE' || e.type === 'POLYLINE') && e.vertices?.length) g.polylines.push({ pts: e.vertices.map(L), closed: !!e.shape });
      else if (e.type === 'ARC') g.arcs.push({ c: L(e.center), r: e.radius * k, start: e.startAngle, end: e.endAngle });
      else if (e.type === 'CIRCLE') g.arcs.push({ c: L(e.center), r: e.radius * k, start: 0, end: Math.PI * 2 });
    }
    blocks[name] = g;
  }

  const sheet: SheetData = {
    units, unitsAssumed, extents: { min: { x: Infinity, y: Infinity }, max: { x: -Infinity, y: -Infinity } },
    layers: [], lines: [], polylines: [], arcs: [], inserts: [], texts: [], blocks,
  };
  const counts = new Map<string, number>();
  let auto = 0;
  for (const e of dxf.entities) {
    const layer = String(e.layer ?? '0');
    const h = String(e.handle ?? `x${++auto}`);
    let used = true;
    switch (e.type) {
      case 'LINE':
        if (e.vertices?.length === 2) sheet.lines.push({ h, layer, a: P(e.vertices[0]), b: P(e.vertices[1]) });
        break;
      case 'LWPOLYLINE':
      case 'POLYLINE':
        if (e.vertices?.length >= 2) sheet.polylines.push({ h, layer, pts: e.vertices.map(P), closed: !!e.shape });
        break;
      case 'ARC':
        sheet.arcs.push({ h, layer, c: P(e.center), r: e.radius * k, start: e.startAngle, end: e.endAngle });
        break;
      case 'CIRCLE':
        sheet.arcs.push({ h, layer, c: P(e.center), r: e.radius * k, start: 0, end: Math.PI * 2 });
        break;
      case 'INSERT': {
        const sx = e.xScale ?? 1, sy = e.yScale ?? 1;
        const bb = blockBox(blocks[e.name]);
        sheet.inserts.push({
          h, layer, block: String(e.name), pos: P(e.position), rotation: ((e.rotation ?? 0) * Math.PI) / 180,
          sx, sy, w: Math.abs(bb.w * sx), d: Math.abs(bb.d * sy),
        });
        break;
      }
      case 'TEXT':
      case 'MTEXT': {
        const raw = String(e.text ?? '').replace(/\\P/g, ' ').replace(/\\[A-Za-z][^;]*;/g, '').replace(/[{}]/g, '').trim();
        if (raw) sheet.texts.push({ h, layer, text: raw, pos: P(e.startPoint ?? e.position), height: (e.textHeight ?? e.height ?? 0) * k });
        break;
      }
      default:
        used = false;
    }
    if (used) counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  sheet.layers = [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));

  // Extents frame the viewer. Real drawings carry stray objects kilometres away, so frame the
  // central 99% of points (plus a margin) rather than the absolute min and max.
  const pts: Pt[] = [];
  sheet.lines.forEach((l) => pts.push(l.a, l.b));
  sheet.polylines.forEach((p) => pts.push(...p.pts));
  sheet.inserts.forEach((i) => pts.push(i.pos));
  if (!pts.length) throw new IngestError('No drawable geometry found in this drawing.');
  const xs = pts.map((p) => p.x).sort((a, b) => a - b), ys = pts.map((p) => p.y).sort((a, b) => a - b);
  const cut = pts.length > 200 ? 0.005 : 0;
  const at = (a: number[], f: number) => a[Math.round(f * (a.length - 1))];
  const [x0, x1, y0, y1] = [at(xs, cut), at(xs, 1 - cut), at(ys, cut), at(ys, 1 - cut)];
  const mx = cut ? (x1 - x0) * 0.05 : 0, my = cut ? (y1 - y0) * 0.05 : 0;
  sheet.extents = { min: { x: x0 - mx, y: y0 - my }, max: { x: x1 + mx, y: y1 + my } };
  return sheet;
}

function blockBox(b: BlockGeom | undefined): { w: number; d: number } {
  if (!b) return { w: 0, d: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const g = (p: Pt) => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); };
  b.lines.forEach((l) => { g(l.a); g(l.b); });
  b.polylines.forEach((p) => p.pts.forEach(g));
  // Door swings: count only the chord ends, so a 90° swing doesn't double the leaf width.
  b.arcs.forEach((a) => { g({ x: a.c.x + a.r * Math.cos(a.start), y: a.c.y + a.r * Math.sin(a.start) }); g({ x: a.c.x + a.r * Math.cos(a.end), y: a.c.y + a.r * Math.sin(a.end) }); });
  return Number.isFinite(x0) ? { w: x1 - x0, d: y1 - y0 } : { w: 0, d: 0 };
}

function rawSpan(entities: any[]): number {
  let x0 = Infinity, x1 = -Infinity;
  for (const e of entities) for (const v of e.vertices ?? []) { x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); }
  return Number.isFinite(x0) ? x1 - x0 : 0;
}
