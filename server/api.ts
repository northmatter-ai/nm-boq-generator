import express, { type Request, type Response, type NextFunction } from 'express';
import type { DB } from './db.ts';
import { all, one } from './db.ts';
import * as S from './services.ts';
import { workbook, boqCsv } from './excel.ts';

/** No sign-in in Phase 1: the reviewer's name travels in a header so corrections are attributed. */
const userOf = (req: Request) => {
  const raw = String(req.header('x-user') ?? '').trim();
  try { return decodeURIComponent(raw).slice(0, 80) || 'Unknown'; } catch { return 'Unknown'; }
};
const id = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new S.HttpError(400, 'Bad id');
  return n;
};
const fileSafe = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'boq';

export function apiRouter(db: DB) {
  const r = express.Router();
  r.use(express.json({ limit: '20mb' }));

  // ---- projects
  r.get('/projects', async (_req, res) => { res.json(await S.listProjects(db)); });
  r.post('/projects', async (req, res) => { res.status(201).json({ id: await S.createProject(db, req.body ?? {}) }); });
  r.get('/projects/:id', async (req, res) => { res.json(await S.compute(db, id(req.params.id))); });
  r.patch('/projects/:id', async (req, res) => { await S.updateProject(db, id(req.params.id), req.body ?? {}); res.json(await S.compute(db, id(req.params.id))); });
  r.delete('/projects/:id', async (req, res) => { await S.deleteProject(db, id(req.params.id)); res.status(204).end(); });

  // ---- sheets: raw upload body, metadata in the query string
  r.post('/projects/:id/sheets', express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
    const name = String(req.query.file ?? '');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw new S.HttpError(400, 'The file arrived empty. Choose the drawing again.');
    const sheetId = await S.addSheet(db, id(req.params.id), { name, buf: req.body }, {
      floorName: String(req.query.floor ?? ''),
      floorHeight: req.query.height ? Number(req.query.height) : undefined,
      repeat: req.query.repeat ? Number(req.query.repeat) : 1,
    }, userOf(req));
    res.status(201).json({ id: sheetId, span: await S.sheetSpan(db, sheetId) });
  });
  r.get('/sheets/:id', async (req, res) => { res.json(await S.sheetDetail(db, id(req.params.id), req.query.full === '1')); });
  r.put('/sheets/:id/region', async (req, res) => { await S.setRegion(db, id(req.params.id), req.body?.region ?? null, userOf(req)); res.json({ ok: true }); });
  r.post('/sheets/:id/floors', async (req, res) => { res.status(201).json({ id: await S.addFloorFromSheet(db, id(req.params.id), req.body ?? {}, userOf(req)) }); });
  r.patch('/sheets/:id', async (req, res) => { await S.updateSheet(db, id(req.params.id), req.body ?? {}); res.json({ ok: true }); });
  r.delete('/sheets/:id', async (req, res) => { await S.deleteSheet(db, id(req.params.id)); res.status(204).end(); });
  r.put('/sheets/:id/layers', async (req, res) => { await S.setLayerMap(db, id(req.params.id), req.body ?? {}, userOf(req)); res.json(await S.sheetDetail(db, id(req.params.id))); });

  // ---- review
  r.patch('/elements/:eid', async (req, res) => { await S.updateElement(db, req.params.eid, req.body ?? {}, userOf(req)); res.json({ ok: true }); });
  r.post('/elements/:eid/split', async (req, res) => { await S.splitElement(db, req.params.eid, req.body?.at, userOf(req)); res.json({ ok: true }); });
  r.post('/elements', async (req, res) => { res.status(201).json({ id: await S.traceElement(db, req.body ?? {}, userOf(req)) }); });
  r.put('/projects/:id/assumptions/:key', async (req, res) => { await S.resolveAssumption(db, id(req.params.id), req.params.key, req.body?.value, userOf(req)); res.json({ ok: true }); });
  r.put('/projects/:id/rates/:key', async (req, res) => { await S.chooseRate(db, id(req.params.id), req.params.key, req.body ?? {}, userOf(req)); res.json({ ok: true }); });
  r.post('/projects/:id/signoff', async (req, res) => { await S.signOff(db, id(req.params.id), req.body?.name); res.json({ ok: true }); });

  // ---- outputs
  r.get('/projects/:id/boq.xlsx', async (req, res) => {
    const c = await S.compute(db, id(req.params.id));
    const buf = await workbook(c);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSafe(c.project.name)}-BOQ.xlsx"`);
    res.send(buf);
  });
  r.get('/projects/:id/boq.csv', async (req, res) => {
    const c = await S.compute(db, id(req.params.id));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${fileSafe(c.project.name)}-BOQ.csv"`);
    res.send(boqCsv(c));
  });
  r.get('/projects/:id/boq.json', async (req, res) => {
    const c = await S.compute(db, id(req.params.id));
    res.json({ project: c.project, totals: c.totals, lines: c.lines.map(({ candidates, ...l }) => l), measurement: c.rows, assumptions: c.assumptions });
  });

  r.get('/sample.dxf', async (_req, res) => {
    res.setHeader('Content-Type', 'application/dxf');
    res.download(new URL('../samples/sample-house.dxf', import.meta.url).pathname, 'sample-house.dxf');
  });

  // ---- rate libraries
  r.get('/libraries', async (_req, res) => {
    res.json((await all(db, 'SELECT l.*, (SELECT COUNT(*)::int FROM rate_items WHERE library_id = l.id) AS items FROM rate_libraries l ORDER BY l.is_sample, l.id DESC'))
      .map((l) => ({ id: l.id, name: l.name, edition: l.edition, note: l.note, isSample: !!l.is_sample, items: l.items })));
  });
  r.get('/libraries/:id', async (req, res) => {
    const l = await one(db, 'SELECT * FROM rate_libraries WHERE id = ?', id(req.params.id));
    if (!l) throw new S.HttpError(404, 'Library not found');
    res.json({ id: l.id, name: l.name, edition: l.edition, note: l.note, isSample: !!l.is_sample, items: await S.libraryItems(db, l.id) });
  });
  r.post('/libraries', async (req, res) => { res.status(201).json(await S.importLibrary(db, req.body ?? {})); });

  r.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof S.HttpError) { res.status(err.status).json({ error: err.message }); return; }
    if ((err as any)?.type === 'entity.too.large') { res.status(413).json({ error: 'That file is too large.' }); return; }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });
  return r;
}
