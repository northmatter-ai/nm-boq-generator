// Element recognition, layer 1: rules for CAD files. Layer mapping, parallel line pairs at standard
// thicknesses, rectangles for columns/footings/beams, block inserts for doors and windows, closed
// polylines for rooms and slabs. Every element gets a confidence score and a link back to its source.
import type { Element, ElementType, LayerTarget, Pt, SheetData } from './types.ts';
import { LAYER_RULES, RULES, DEFAULT_OPENING_HEIGHT } from './rules.ts';
import {
  add, area, asRect, centroid, cleanPoly, cross, dist, dot, mul, normal, overlapArea, perpDist,
  pointInPolygon, project, rotate, segmentRect, sub, unit,
} from './geometry.ts';

export function defaultTarget(layer: string): LayerTarget {
  for (const [re, t] of LAYER_RULES) if (re.test(layer)) return t;
  return 'ignore';
}

export function resolveLayerMap(sheet: SheetData, saved: Record<string, LayerTarget>): Record<string, LayerTarget> {
  const out: Record<string, LayerTarget> = {};
  for (const { name } of sheet.layers) out[name] = saved[name.toUpperCase()] ?? defaultTarget(name);
  return out;
}

const PREFIX: Record<ElementType, string> = { wall: 'W', column: 'C', beam: 'B', slab: 'S', footing: 'F', door: 'D', window: 'N', room: 'R' };
const SIZE_RE = /(\d{3,4})\s*[xX×*]\s*(\d{3,4})/;
/** Opening marks: D1, W2, V, DR-3, S/D/W12 (sliding door-window), D/W8 … */
const MARK_RE = /^(?:(?:S\/D\/W|D\/W|DR|WN|KW|FD|MD|SD|D|W|V)[-_]?\d{1,2}[A-Z]?|V|S\/D)$/i;
const normMark = (t: string) => t.replace(/\s+/g, '').toUpperCase();
const isMark = (t: string) => MARK_RE.test(normMark(t));
const markKind = (mark: string): 'door' | 'window' => (/^(W|WN|KW|V)/.test(mark) ? 'window' : 'door');
/** Nearest standard thickness within the snapping tolerance. */
const snapThickness = (t: number) => {
  const best = RULES.standardWalls.reduce((b, s) => (Math.abs(s - t) < Math.abs(b - t) ? s : b));
  return Math.abs(best - t) <= RULES.wallSnapTol ? best : undefined;
};

type Seg = { h: string; layer: string; a: Pt; b: Pt; dir: Pt; len: number };

export function recognise(sheet: SheetData, sheetId: number, layerMap: Record<string, LayerTarget>): Element[] {
  const target = (layer: string) => layerMap[layer] ?? 'ignore';
  const out: Element[] = [];
  const counters: Partial<Record<ElementType, number>> = {};
  const make = (type: ElementType, e: Omit<Element, 'id' | 'sheetId' | 'type' | 'verified'>): Element => {
    counters[type] = (counters[type] ?? 0) + 1;
    const el: Element = { id: `s${sheetId}:${PREFIX[type]}${counters[type]}`, sheetId, type, verified: false, ...e };
    out.push(el);
    return el;
  };

  // ---- linear members: walls and beams from rectangles and line pairs
  for (const kind of ['wall', 'beam'] as const) {
    const range = kind === 'wall' ? RULES.wallThicknessRange : RULES.beamWidthRange;
    const segs: Seg[] = [];
    for (const l of sheet.lines) if (target(l.layer) === kind) pushSeg(segs, l.h, l.layer, l.a, l.b);
    for (const p of sheet.polylines) {
      if (target(p.layer) !== kind) continue;
      const r = p.closed ? asRect(p.pts) : null;
      if (r && r.short >= range[0] && r.short <= range[1]) {
        const half = mul(r.dir, r.long / 2);
        addLinear(kind, sub(r.c, half), add(r.c, half), r.short, [p.h], p.layer, 'rectangle');
        continue;
      }
      const pts = cleanPoly(p.pts);
      for (let i = 0; i < pts.length - (p.closed ? 0 : 1); i++) pushSeg(segs, p.h, p.layer, pts[i], pts[(i + 1) % pts.length]);
    }
    for (const w of pairLines(segs, range)) addLinear(kind, w.a, w.b, w.t, w.handles, w.layer, 'pair');
  }

  function addLinear(kind: 'wall' | 'beam', a: Pt, b: Pt, measured: number, handles: string[], layer: string, how: string) {
    const std = kind === 'wall' ? snapThickness(measured) : undefined;
    const thickness = std ?? Math.round(measured);
    const notes: string[] = [];
    let confidence = how === 'rectangle' ? 0.95 : 0.92;
    if (kind === 'wall' && !std) { confidence = 0.6; notes.push(`Non-standard wall thickness ${Math.round(measured)} mm`); }
    make(kind, {
      geom: { a, b, poly: segmentRect(a, b, thickness) },
      props: { thickness, length: dist(a, b) },
      confidence, notes, source: { handles, layer },
    });
  }

  // ---- columns and footings: rectangles (polylines or block inserts)
  for (const kind of ['column', 'footing'] as const) {
    for (const p of sheet.polylines) {
      if (target(p.layer) !== kind || !p.closed) continue;
      const poly = cleanPoly(p.pts);
      const r = asRect(poly);
      if (!r) {
        make(kind, { geom: { poly }, props: { w: 0, d: 0 }, confidence: 0.4, notes: ['Not a rectangle; measured by plan area'], source: { handles: [p.h], layer: p.layer } });
        continue;
      }
      make(kind, { geom: { poly }, props: { w: Math.round(r.long), d: Math.round(r.short) }, confidence: 0.95, notes: [], source: { handles: [p.h], layer: p.layer } });
    }
    for (const ins of sheet.inserts) {
      if (target(ins.layer) !== kind || !ins.w || !ins.d) continue;
      const hw = ins.w / 2, hd = ins.d / 2;
      const poly = [{ x: -hw, y: -hd }, { x: hw, y: -hd }, { x: hw, y: hd }, { x: -hw, y: hd }].map((q) => add(ins.pos, rotate(q, ins.rotation)));
      make(kind, {
        geom: { poly }, props: { w: Math.round(Math.max(ins.w, ins.d)), d: Math.round(Math.min(ins.w, ins.d)) },
        confidence: 0.85, notes: ['Block insert; base point taken as centre'], source: { handles: [ins.h], layer: ins.layer },
      });
    }
  }

  // ---- slabs and rooms: closed polylines
  const roomPolys: { el: Element; poly: Pt[] }[] = [];
  for (const p of sheet.polylines) {
    const t = target(p.layer);
    if ((t !== 'slab' && t !== 'room') || !p.closed) continue;
    const poly = cleanPoly(p.pts);
    if (poly.length < 3 || area(poly) < 250_000) continue; // under 0.25 m²: a symbol, not a room
    if (t === 'slab') {
      make('slab', { geom: { poly }, props: {}, confidence: 0.9, notes: [], source: { handles: [p.h], layer: p.layer } });
      continue;
    }
    const label = sheet.texts
      .filter((tx) => pointInPolygon(tx.pos, poly) && !SIZE_RE.test(tx.text) && !/^[\d.'"\s×xX-]+$/.test(tx.text) && !MARK_RE.test(tx.text))
      .sort((x, y) => y.height - x.height)[0];
    const name = label?.text.replace(/\s+/g, ' ').trim();
    const el = make('room', {
      geom: { poly },
      props: { name: name ?? `Room ${(counters.room ?? 0) + 1}`, finish: name && RULES.wetRooms.test(name) ? 'ceramic' : 'vitrified' },
      confidence: name ? 0.95 : 0.7, notes: name ? [] : ['No room name found inside the outline'],
      source: { handles: [p.h, ...(label ? [label.h] : [])], layer: p.layer },
    });
    roomPolys.push({ el, poly });
  }

  // ---- doors and windows: block inserts
  const walls = out.filter((e) => e.type === 'wall');
  const schedule = readSchedule(sheet);
  const usedText = new Set<string>(schedule.handles);
  for (const ins of sheet.inserts) {
    const t = target(ins.layer);
    let kind: 'door' | 'window' | null = t === 'door' || t === 'window' ? t : null;
    if (!kind && t === 'ignore') {
      if (/^(d|dr|door)[-_ ]?\d/i.test(ins.block) || /door/i.test(ins.block)) kind = 'door';
      else if (/^(w|v|win|kw)[-_ ]?\d/i.test(ins.block) || /window|vent/i.test(ins.block)) kind = 'window';
    }
    if (!kind) continue;
    if (schedule.area && ins.pos.x >= schedule.area.min.x && ins.pos.x <= schedule.area.max.x && ins.pos.y >= schedule.area.min.y && ins.pos.y <= schedule.area.max.y) continue; // a picture in the schedule table
    const near = sheet.texts.filter((tx) => dist(tx.pos, ins.pos) < 1500 && !schedule.handles.has(tx.h)).sort((x, y) => dist(x.pos, ins.pos) - dist(y.pos, ins.pos));
    const markTx = isMark(ins.block) ? undefined : near.find((tx) => isMark(tx.text));
    if (markTx) usedText.add(markTx.h);
    const markText = isMark(ins.block) ? normMark(ins.block) : markTx ? normMark(markTx.text) : undefined;
    const fromSchedule = markText ? schedule.marks.get(markText) : undefined;
    // A size beside the block counts only when the text is just a size, not a room label like "BALCONY 2400 X 9140".
    const sizeRe = SIZE_RE.exec(ins.block) ?? near.map((tx) => (/^\s*\d{3,4}\s*[xX×*]\s*\d{3,4}\s*$/.test(tx.text) ? SIZE_RE.exec(tx.text) : null)).find(Boolean) ?? null;
    const sizeSrc = fromSchedule ? [fromSchedule.width, fromSchedule.height] : sizeRe ? [Number(sizeRe[1]), Number(sizeRe[2])] : null;
    const notes: string[] = [];
    let width = sizeSrc ? sizeSrc[0] : Math.round(ins.w);
    let height: number | undefined = sizeSrc ? sizeSrc[1] : undefined;
    let confidence = 0.9;
    if (!width) { width = kind === 'door' ? 900 : 1200; confidence = 0.5; notes.push('Width not readable from the block; default used'); }
    const mark = (markText ?? `${kind === 'door' ? 'D' : 'W'}-${width}`).toUpperCase();

    const { host, inGap } = findHost(ins.pos, width, walls);
    if (!host) { confidence = Math.min(confidence, 0.4); notes.push('Not inside any wall'); }
    make(kind, {
      geom: { pos: ins.pos, angle: host ? Math.atan2(host.geom.b!.y - host.geom.a!.y, host.geom.b!.x - host.geom.a!.x) : ins.rotation },
      props: { mark, width, height, hostWall: host?.id, inGap },
      confidence, notes, source: { handles: [ins.h], layer: ins.layer },
    });
  }

  // ---- doors and windows drawn as a mark tag beside a gap in the wall (no blocks)
  const blockOpenings = out.filter((e) => e.type === 'door' || e.type === 'window');
  const openingLayers = new Set(sheet.layers.map((l) => l.name).filter((l) => target(l) === 'door' || target(l) === 'window'));
  const tags = sheet.texts.filter((tx) => isMark(tx.text) && !usedText.has(tx.h)
    && (openingLayers.size === 0 || openingLayers.has(tx.layer))
    && !blockOpenings.some((o) => o.props.mark === normMark(tx.text) && dist(o.geom.pos!, tx.pos) < 1500));
  if (tags.length) {
    const gaps = wallGaps(walls);
    const want = tags.map((tx) => schedule.marks.get(normMark(tx.text)));
    // Every tag-gap pair within reach, best first: near, and the gap the scheduled width.
    const pairs: { t: number; g: number; score: number }[] = [];
    tags.forEach((tx, t) => gaps.forEach((gp, g) => {
      const d = dist(tx.pos, gp.mid);
      if (d > RULES.tagSearchMm) return;
      const w = want[t]?.width;
      pairs.push({ t, g, score: d + (w ? 2 * Math.abs(gp.width - w) : 0) });
    }));
    pairs.sort((a, b) => a.score - b.score);
    const tagGap = new Map<number, number>(), takenGap = new Set<number>();
    for (const p of pairs) {
      if (tagGap.has(p.t) || takenGap.has(p.g)) continue;
      tagGap.set(p.t, p.g); takenGap.add(p.g);
    }
    tags.forEach((tx, t) => {
      const mark = normMark(tx.text);
      const sch = want[t];
      const kind = sch?.kind ?? markKind(mark);
      const gp = tagGap.has(t) ? gaps[tagGap.get(t)!] : undefined;
      const notes: string[] = [];
      let confidence = 0.9;
      let width = sch?.width;
      if (gp) {
        const tol = Math.max(RULES.gapWidthTolMm, (width ?? 0) * RULES.gapWidthTolFrac);
        if (width && Math.abs(gp.width - width) > tol) { confidence = 0.6; notes.push(`Wall gap is ${Math.round(gp.width)} mm; schedule says ${width} mm`); }
        width ??= Math.round(gp.width);
      } else {
        confidence = 0.4; notes.push(`No gap in a wall found near tag ${mark}`);
      }
      if (!sch) { confidence = Math.min(confidence, 0.6); notes.push(`${mark} is not in the door and window schedule`); }
      width ??= kind === 'door' ? 900 : 1200;
      make(kind, {
        geom: { pos: gp ? gp.mid : tx.pos, angle: gp ? Math.atan2(gp.dir.y, gp.dir.x) : 0 },
        props: { mark, width, height: sch?.height, hostWall: gp?.host.id, inGap: !!gp },
        confidence, notes, source: { handles: [tx.h, ...(sch ? [sch.handle] : [])], layer: tx.layer },
      });
    });
  }

  // ---- rooms from labels like "MASTER BED ROOM 6030 X 3650", where no room outline is drawn
  const roomLayers = new Set(sheet.layers.map((l) => l.name).filter((l) => target(l) === 'room'));
  const labels = sheet.texts
    .filter((tx) => (roomLayers.size === 0 || roomLayers.has(tx.layer)) && !schedule.handles.has(tx.h))
    .map((tx) => ({ tx, lb: parseRoomLabel(tx.text) }))
    .filter((x): x is { tx: (typeof sheet.texts)[number]; lb: NonNullable<ReturnType<typeof parseRoomLabel>> } => !!x.lb)
    .filter(({ tx }) => !roomPolys.some((r) => pointInPolygon(tx.pos, r.poly)));
  if (labels.length) {
    const segs = axisSegments(sheet, walls, out.filter((e) => (e.type === 'door' || e.type === 'window') && e.props.inGap));
    const placed: Pt[][] = [];
    for (const { tx, lb } of labels) {
      const fit = fitRoom(tx, lb.a, lb.b, segs);
      let poly: Pt[], confidence: number;
      const notes: string[] = [];
      if (fit) {
        poly = fit.poly;
        confidence = fit.cover >= 0.8 ? 0.9 : 0.75;
        if (fit.cover < 0.8) notes.push(`Outline fitted to the ${lb.a} × ${lb.b} label; only ${Math.round(fit.cover * 100)}% of its edges are drawn`);
      } else {
        const c = labelCentre(tx);
        poly = [{ x: c.x - lb.a / 2, y: c.y - lb.b / 2 }, { x: c.x + lb.a / 2, y: c.y - lb.b / 2 }, { x: c.x + lb.a / 2, y: c.y + lb.b / 2 }, { x: c.x - lb.a / 2, y: c.y + lb.b / 2 }];
        confidence = 0.5;
        notes.push(`No walls found that fit ${lb.a} × ${lb.b}; outline placed around the label`);
      }
      const A = area(poly);
      if (placed.some((q) => overlapArea(q, poly) > A * 0.5)) continue; // a second label for the same room
      placed.push(poly);
      make('room', {
        geom: { poly },
        props: { name: lb.name, finish: RULES.wetRooms.test(lb.name) ? 'ceramic' : 'vitrified' },
        confidence, notes, source: { handles: [tx.h], layer: tx.layer },
      });
    }
  }
  return out;
}

/** "TOILET 2400 X 1220", "BED R00M -03 3510X3345", "KITCHEN 3.0 x 3.6" → name and clear size in mm. Shafts, lifts and voids are not rooms. */
export function parseRoomLabel(text: string): { name: string; a: number; b: number } | null {
  const m = /^(.*[A-Za-z].*?)[\s\-–:]*?(\d{1,5}(?:\.\d+)?)\s*[xX×*]\s*(\d{1,5}(?:\.\d+)?)\s*(?:MM)?\s*$/.exec(text.replace(/\s+/g, ' ').trim());
  if (!m) return null;
  let a = Number(m[2]), b = Number(m[3]);
  if (a < 30 && b < 30) { a *= 1000; b *= 1000; } // metres
  if (a < 500 || b < 500 || a > 30000 || b > 30000) return null;
  const name = m[1].replace(/R00M/gi, 'ROOM').replace(/[\s\-–:]+$/, '').trim();
  if (!name || /\b(O\.?\s?T\.?\s?S\.?|SHAFT|DUCT|LIFT|STAIR\w*|CUT[- ]?OUT|VOID|OPEN TO SKY)\b/i.test(name) || /^O\.?T\.?S/i.test(name)) return null;
  return { name, a: Math.round(a), b: Math.round(b) };
}

/** Where a label's text sits: its insertion point is the left end of the baseline. */
function labelCentre(tx: SheetData['texts'][number]): Pt {
  return { x: tx.pos.x + (tx.text.length * tx.height * 0.6) / 2, y: tx.pos.y + tx.height / 2 };
}

type AxisSeg = { at: number; lo: number; hi: number };

/** Axis-aligned edges a room can sit against: wall faces, openings across gaps, and any drawn line. */
function axisSegments(sheet: SheetData, walls: Element[], gapOpenings: Element[]) {
  const v: AxisSeg[] = [], h: AxisSeg[] = [];
  const push = (p: Pt, q: Pt) => {
    if (Math.abs(p.x - q.x) < 5 && Math.abs(p.y - q.y) >= 100) v.push({ at: (p.x + q.x) / 2, lo: Math.min(p.y, q.y), hi: Math.max(p.y, q.y) });
    else if (Math.abs(p.y - q.y) < 5 && Math.abs(p.x - q.x) >= 100) h.push({ at: (p.y + q.y) / 2, lo: Math.min(p.x, q.x), hi: Math.max(p.x, q.x) });
  };
  const ring = (pts: Pt[], closed: boolean) => { for (let i = 0; i < pts.length - (closed ? 0 : 1); i++) push(pts[i], pts[(i + 1) % pts.length]); };
  walls.forEach((w) => ring(w.geom.poly!, true));
  for (const o of gapOpenings) {
    const host = walls.find((w) => w.id === o.props.hostWall);
    if (!host || o.geom.angle === undefined) continue;
    const d = { x: Math.cos(o.geom.angle), y: Math.sin(o.geom.angle) };
    ring(segmentRect(sub(o.geom.pos!, mul(d, o.props.width! / 2)), add(o.geom.pos!, mul(d, o.props.width! / 2)), host.props.thickness!), true);
  }
  sheet.lines.forEach((l) => push(l.a, l.b));
  sheet.polylines.forEach((p) => ring(p.pts, p.closed));
  return { v, h };
}

/**
 * Fit an a × b rectangle (either way round) around a label so that its edges lie on drawn edges:
 * candidate sides are edge positions the stated size apart; the pair of pairs whose sides are best
 * covered by drawn edges wins.
 */
function fitRoom(tx: SheetData['texts'][number], a: number, b: number, segs: { v: AxisSeg[]; h: AxisSeg[] }) {
  const c = labelCentre(tx), R = Math.max(a, b) + 1500;
  const near = (list: AxisSeg[], axisPos: number, cross: number) => list.filter((s) => Math.abs(s.at - axisPos) < R && s.hi > cross - R && s.lo < cross + R);
  const vs = near(segs.v, c.x, c.y).sort((p, q) => p.at - q.at), hs = near(segs.h, c.y, c.x).sort((p, q) => p.at - q.at);
  const inside = (lo: number, hi: number, p: number) => p >= lo - 200 && p <= hi + 200;
  const pairs = (list: AxisSeg[], span: number, p1: number, p2: number) => {
    const at = [...new Set(list.map((s) => Math.round(s.at)))].sort((x, y) => x - y);
    const tol = Math.max(50, span * 0.015), out: [number, number][] = [];
    let j = 0;
    for (const lo of at) {
      while (j < at.length && at[j] < lo + span - tol) j++;
      for (let k = j; k < at.length && at[k] <= lo + span + tol; k++) {
        if (inside(lo, at[k], p1) || inside(lo, at[k], p2)) out.push([lo, at[k]]);
      }
    }
    return out;
  };
  // How much of the side at `at` from lo to hi lies on drawn edges (lists are sorted by position).
  const cover = (list: AxisSeg[], at: number, lo: number, hi: number) => {
    let i0 = 0, i1 = list.length;
    while (i0 < i1) { const k = (i0 + i1) >> 1; if (list[k].at < at - 20) i0 = k + 1; else i1 = k; }
    const iv: (readonly [number, number])[] = [];
    for (let k = i0; k < list.length && list[k].at <= at + 20; k++) {
      const sg = list[k];
      if (sg.hi > lo && sg.lo < hi) iv.push([Math.max(lo, sg.lo), Math.min(hi, sg.hi)]);
    }
    iv.sort((p, q) => p[0] - q[0]);
    let got = 0, end = lo;
    for (const [s0, s1] of iv) { if (s1 > end) { got += s1 - Math.max(s0, end); end = s1; } }
    return got / (hi - lo);
  };
  let best: { poly: Pt[]; cover: number; score: number } | null = null;
  for (const [w, d] of [[a, b], [b, a]] as const) {
    for (const [x0, x1] of pairs(vs, w, tx.pos.x, c.x)) for (const [y0, y1] of pairs(hs, d, tx.pos.y, c.y)) {
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      if (!((inside(x0, x1, tx.pos.x) && inside(y0, y1, tx.pos.y)) || (inside(x0, x1, c.x) && inside(y0, y1, c.y)))) continue;
      const sides = [cover(vs, x0, y0, y1), cover(vs, x1, y0, y1), cover(hs, y0, x0, x1), cover(hs, y1, x0, x1)];
      const mean = sides.reduce((p, q) => p + q, 0) / 4;
      if (Math.min(...sides) < 0.25 || mean < 0.55) continue;
      const score = mean - (Math.abs(x1 - x0 - w) + Math.abs(y1 - y0 - d)) / 2000 - dist({ x: cx, y: cy }, c) / 20000;
      if (!best || score > best.score) best = { poly: [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], cover: mean, score };
    }
  }
  return best;
}

/**
 * The door and window schedule drawn on the sheet: a column of marks, each with an NNNNxNNNN size on
 * its row. Needs three or more rows stacked in a column, so a tag beside a room size isn't read as one.
 */
function readSchedule(sheet: SheetData) {
  const marks = sheet.texts.filter((t) => isMark(t.text));
  const sizes = sheet.texts.map((t) => ({ t, m: SIZE_RE.exec(t.text) })).filter((x) => x.m);
  const rows: { mark: string; h: string; sizeH: string; x: number; width: number; height: number }[] = [];
  for (const mk of marks) {
    let best: (typeof sizes)[number] | undefined, bestDy = Infinity;
    for (const sz of sizes) {
      const dx = sz.t.pos.x - mk.pos.x, dy = Math.abs(sz.t.pos.y - mk.pos.y);
      if (dx <= 0 || dx > 6000 || dy > 400) continue;
      if (dy < bestDy) { best = sz; bestDy = dy; }
    }
    if (best) rows.push({ mark: normMark(mk.text), h: mk.h, sizeH: best.t.h, x: mk.pos.x, width: Number(best.m![1]), height: Number(best.m![2]) });
  }
  // Group rows into columns by mark x; the biggest column is the schedule, smaller ones only fill gaps.
  const columns: (typeof rows)[] = [];
  for (const r of [...rows].sort((p, q) => p.x - q.x)) {
    const c = columns.find((col) => Math.abs(col[0].x - r.x) < 1000);
    if (c) c.push(r); else columns.push([r]);
  }
  const inColumn = columns.filter((c) => c.length >= 3).sort((p, q) => q.length - p.length).flat();
  const out = new Map<string, { width: number; height: number; kind: 'door' | 'window'; handle: string }>();
  for (const r of inColumn) if (!out.has(r.mark)) out.set(r.mark, { width: r.width, height: r.height, kind: markKind(r.mark), handle: r.h });
  // Tags and schedules disagree on the sliding prefix (S/D/W8 on plan, D/W8 in the schedule): accept either.
  const pts = sheet.texts.filter((t) => inColumn.some((r) => r.h === t.h || r.sizeH === t.h)).map((t) => t.pos);
  const area = pts.length ? {
    min: { x: Math.min(...pts.map((q) => q.x)) - 1000, y: Math.min(...pts.map((q) => q.y)) - 1000 },
    max: { x: Math.max(...pts.map((q) => q.x)) + 6000, y: Math.max(...pts.map((q) => q.y)) + 1000 },
  } : null;
  const lookup = (m: string) => out.get(m) ?? out.get(m.replace(/^S\//, '')) ?? out.get(`S/${m}`);
  return { marks: { get: lookup, size: out.size }, area, handles: new Set(inColumn.flatMap((r) => [r.h, r.sizeH])) };
}

/**
 * Openings drawn as gaps. Two shapes: a break along a wall (from a wall end, the next wall straight
 * ahead), and a break between the ends of two parallel walls at L corners (a wide sliding door or
 * window spanning between them). The wall the gap starts from hosts the opening.
 */
function wallGaps(walls: Element[]) {
  const gaps: { mid: Pt; dir: Pt; width: number; host: Element }[] = [];
  const [minGap, maxGap] = RULES.openingGapMm;
  const dirOf = (w: Element) => unit(sub(w.geom.b!, w.geom.a!));
  const parallel = (a: Pt, b: Pt) => Math.abs(cross(a, b)) < 0.02;
  const nearest = (from: Pt, d: Pt, self: Element) => {
    let best = Infinity, hit: Element | undefined;
    for (const v of walls) {
      if (v === self) continue;
      const t = rayToPoly(from, d, v.geom.poly!);
      if (t < best) { best = t; hit = v; }
    }
    return { d: best, v: hit };
  };
  const add_ = (mid: Pt, dir: Pt, width: number, host: Element) => {
    if (gaps.some((g) => dist(g.mid, mid) < 150 && Math.abs(g.width - width) < 100)) return; // seen from the other side
    gaps.push({ mid, dir, width, host });
  };
  for (const w of walls) {
    const dir = dirOf(w), t = w.props.thickness!;
    for (const [end, out] of [[w.geom.a!, mul(dir, -1)], [w.geom.b!, dir]] as const) {
      // Straight ahead: up to a full window run when the next wall continues the line, door width when it
      // is a cross wall (beyond that it is more likely the far side of a room).
      const ahead = nearest(end, out, w);
      if (ahead.v && ahead.d >= minGap && ahead.d <= (parallel(dirOf(ahead.v), dir) ? maxGap : 1500)) add_(add(end, mul(out, ahead.d / 2)), dir, ahead.d, w);
      // Across, from the end square: to the end of a parallel wall.
      const c = sub(end, mul(out, t / 2));
      for (const n of [normal(dir), mul(normal(dir), -1)]) {
        const start = add(c, mul(n, t / 2));
        const { d, v } = nearest(start, n, w);
        if (!v || d < minGap || d > maxGap || !parallel(dirOf(v), dir)) continue;
        const hitAt = project(add(start, mul(n, d)), v.geom.a!, dirOf(v)), L = v.props.length!, tol = v.props.thickness! + 150;
        if (hitAt > tol && hitAt < L - tol) continue; // hits the middle of a wall: a room, not an opening
        add_(add(start, mul(n, d / 2)), n, d, w);
      }
    }
  }
  return gaps;
}

/** Distance along a ray to a polygon (0 when it starts inside, Infinity when it misses). */
function rayToPoly(o: Pt, d: Pt, poly: Pt[]) {
  if (pointInPolygon(o, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], e = sub(q, p);
    const den = cross(d, e);
    if (Math.abs(den) < 1e-9) continue;
    const w = sub(p, o);
    const t = cross(w, e) / den, u = cross(w, d) / den;
    if (t >= 0 && u >= 0 && u <= 1 && t < best) best = t;
  }
  return best;
}

/** Host wall for an opening: the nearest wall whose band contains the point, else a wall it sits in a gap of. */
export function findHost(pos: Pt, width: number, walls: Element[]): { host?: Element; inGap: boolean } {
  let host: Element | undefined, inGap = false, best = Infinity;
  for (const w of walls) {
    const dir = unit(sub(w.geom.b!, w.geom.a!));
    const off = perpDist(pos, w.geom.a!, dir), along = project(pos, w.geom.a!, dir);
    const L = w.props.length!, tol = w.props.thickness! / 2 + 100;
    if (off > tol) continue;
    if (along >= -50 && along <= L + 50) {
      if (off < best || inGap) { best = off; host = w; inGap = false; }
    } else if ((!host || inGap) && along > -width - 100 && along < L + width + 100) {
      if (!host) { host = w; inGap = true; }
    }
  }
  return { host, inGap };
}

export const defaultOpeningHeight = (kind: 'door' | 'window') => DEFAULT_OPENING_HEIGHT[kind];

function pushSeg(segs: Seg[], h: string, layer: string, a: Pt, b: Pt) {
  const len = dist(a, b);
  if (len < 50) return;
  segs.push({ h, layer, a, b, dir: unit(sub(b, a)), len });
}

/**
 * Pair parallel lines into linear members. Closest pairs win; a line can host several pairs along its
 * length (an outer wall line against several inner segments at a T junction). Each member then extends
 * past its overlap to pick up a corner, but never into a stretch another member already holds, so a
 * corner or junction square is measured once (long walls out-to-out, short walls in-to-in).
 */
function pairLines(segs: Seg[], range: [number, number]) {
  type Cand = { i: number; j: number; d: number; s: number; t0: number; t1: number; std: boolean };
  const cands: Cand[] = [];
  const sin = Math.sin((0.5 * Math.PI) / 180);
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const A = segs[i], B = segs[j];
      if (Math.abs(cross(A.dir, B.dir)) > sin) continue;
      const signed = cross(A.dir, sub(B.a, A.a));
      const d = Math.abs(signed);
      if (d < range[0] || d > range[1]) continue;
      const p1 = project(B.a, A.a, A.dir), p2 = project(B.b, A.a, A.dir);
      const t0 = Math.max(0, Math.min(p1, p2)), t1 = Math.min(A.len, Math.max(p1, p2));
      if (t1 - t0 < RULES.minPairOverlapMm) continue;
      const std = snapThickness(d) !== undefined;
      cands.push({ i, j, d, s: Math.sign(signed), t0, t1, std });
    }
  }
  cands.sort((x, y) => Number(y.std) - Number(x.std) || x.d - y.d);

  // Consumed stretches per line, in that line's own parameter space.
  const used = segs.map(() => [] as [number, number][]);
  const covered = (k: number, a: number, b: number) =>
    used[k].reduce((s, [u, v]) => s + Math.max(0, Math.min(b, v) - Math.max(a, u)), 0);
  const onB = (c: Cand, t: number) => project(add(segs[c.i].a, mul(segs[c.i].dir, t)), segs[c.j].a, segs[c.j].dir);
  const span = (k: number, a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];

  const accepted: Cand[] = [];
  for (const c of cands) {
    const len = c.t1 - c.t0;
    const bs = span(c.j, onB(c, c.t0), onB(c, c.t1));
    if (covered(c.i, c.t0, c.t1) > len * 0.5 || covered(c.j, bs[0], bs[1]) > len * 0.5) continue;
    used[c.i].push([c.t0, c.t1]);
    used[c.j].push(bs);
    accepted.push({ ...c });
  }

  // Corner extension, in acceptance order.
  const rects: Pt[][] = accepted.map((c) => memberRect(c, c.t0, c.t1));
  function memberRect(c: Cand, t0: number, t1: number) {
    const A = segs[c.i];
    const n = mul(normal(A.dir), (c.s * c.d) / 2);
    const a = add(add(A.a, mul(A.dir, t0)), n), b = add(add(A.a, mul(A.dir, t1)), n);
    return segmentRect(a, b, c.d);
  }
  const freeFrom = (k: number, t: number, dirSign: 1 | -1, limit: number) => {
    let free = limit;
    for (const [u, v] of used[k]) {
      if (dirSign > 0 && u >= t - 1e-6) free = Math.min(free, u - t);
      if (dirSign < 0 && v <= t + 1e-6) free = Math.min(free, t - v);
    }
    return Math.max(0, free);
  };
  accepted.forEach((c, idx) => {
    const A = segs[c.i];
    for (const end of [-1, 1] as const) {
      const t = end < 0 ? c.t0 : c.t1;
      // How far does each of the two lines run past this end?
      const runA = end < 0 ? t : A.len - t;
      const tb = onB(c, t), B = segs[c.j];
      const bDirSame = dot(A.dir, B.dir) > 0;
      const bSign = (end * (bDirSame ? 1 : -1)) as 1 | -1;
      const runB = bSign > 0 ? B.len - tb : tb;
      const lim = RULES.cornerExtendMaxMm;
      const extA = Math.min(runA, freeFrom(c.i, t, end, lim), lim);
      const extB = Math.min(runB, freeFrom(c.j, tb, bSign, lim), lim);
      const ext = Math.max(extA, extB);
      if (ext < 20) continue;
      const nt0 = end < 0 ? c.t0 - ext : c.t0, nt1 = end < 0 ? c.t1 : c.t1 + ext;
      const region = end < 0 ? memberRect(c, c.t0 - ext, c.t0) : memberRect(c, c.t1, c.t1 + ext);
      const regionArea = ext * c.d;
      const clash = rects.some((r, k) => k !== idx && overlapArea(region, r) > regionArea * 0.3);
      if (clash) continue;
      if (extA >= extB) used[c.i].push(end < 0 ? [t - ext, t] : [t, t + ext]);
      else used[c.j].push(bSign < 0 ? [tb - ext, tb] : [tb, tb + ext]);
      c.t0 = nt0; c.t1 = nt1;
      rects[idx] = memberRect(c, c.t0, c.t1);
    }
  });

  return accepted.map((c) => {
    const A = segs[c.i];
    const n = mul(normal(A.dir), (c.s * c.d) / 2);
    return {
      a: add(add(A.a, mul(A.dir, c.t0)), n), b: add(add(A.a, mul(A.dir, c.t1)), n),
      t: c.d, handles: [segs[c.i].h, segs[c.j].h], layer: A.layer,
    };
  });
}

export { centroid };
