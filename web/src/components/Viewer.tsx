import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Element, SheetDetail } from '../api.ts';
import { Icon } from './ui.tsx';

type Pt = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
export type TraceState = { type: Element['type']; points: Pt[] } | null;
export type Region = { min: Pt; max: Pt };
/** Box picking: the first corner (null before the first click), and what to do with each click. */
export type Pick = { from: Pt | null; onPoint: (p: Pt) => void };
/** Boxes drawn over the plan: the floor area being set, and areas already saved from the same file. */
export type Overlay = { region: Region; label?: string; current?: boolean };

// Colour by kind, from the chart-* set (a categorical legend), plus ink for walls.
const STYLE: Record<Element['type'], { fill: string; stroke: string; fillOpacity: number; dash?: string }> = {
  wall: { fill: 'var(--ink)', stroke: 'var(--ink)', fillOpacity: 0.22 },
  column: { fill: 'var(--chart-hold)', stroke: 'var(--chart-hold)', fillOpacity: 0.55 },
  footing: { fill: 'var(--chart-hold)', stroke: 'var(--chart-hold)', fillOpacity: 0.06 },
  beam: { fill: 'var(--chart-open)', stroke: 'var(--chart-open)', fillOpacity: 0.12 },
  slab: { fill: 'none', stroke: 'var(--chart-open)', fillOpacity: 0, dash: '2 4' },
  room: { fill: 'var(--tint)', stroke: 'none', fillOpacity: 0.9 },
  door: { fill: 'none', stroke: 'var(--chart-done)', fillOpacity: 0 },
  window: { fill: 'none', stroke: 'var(--chart-done)', fillOpacity: 0 },
};
const LAYER_ORDER: Element['type'][] = ['room', 'slab', 'footing', 'beam', 'wall', 'column', 'door', 'window'];

export default function Viewer({ sheet, selected, onSelect, focus, trace, onTracePoint, threshold, tools, pick, overlays, legend = true }: {
  sheet: SheetDetail; selected: string | null; onSelect: (id: string | null) => void; focus: string | null;
  trace: TraceState; onTracePoint: (p: Pt) => void; threshold: number; tools?: ReactNode;
  pick?: Pick; overlays?: Overlay[]; legend?: boolean;
}) {
  const [hover, setHover] = useState<Pt | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const { data, elements } = sheet;
  const full = useMemo<Box>(() => {
    const { min, max } = data.extents;
    const w = max.x - min.x || 1000, h = max.y - min.y || 1000, m = Math.max(w, h) * 0.06;
    return { x: min.x - m, y: -max.y - m, w: w + 2 * m, h: h + 2 * m };
  }, [data]);
  const [box, setBox] = useState<Box>(full);
  useEffect(() => setBox(full), [full]);

  // Zoom to an element when the queue or BOQ points at it.
  useEffect(() => {
    if (!focus) return;
    const el = elements.find((e) => e.id === focus);
    if (!el) return;
    const pts = el.geom.poly ?? (el.geom.pos ? [el.geom.pos] : []);
    if (!pts.length) return;
    const xs = pts.map((p) => p.x), ys = pts.map((p) => -p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const size = Math.max(x1 - x0, y1 - y0, 3000) * 2.2;
    setBox({ x: (x0 + x1) / 2 - size / 2, y: (y0 + y1) / 2 - size / 2, w: size, h: size });
  }, [focus, elements]);

  const toWorld = useCallback((cx: number, cy: number): Pt => {
    const s = svg.current!;
    const p = s.createSVGPoint();
    p.x = cx; p.y = cy;
    const q = p.matrixTransform(s.getScreenCTM()!.inverse());
    return { x: q.x, y: q.y };
  }, []);

  const onWheel = (e: React.WheelEvent) => {
    const k = Math.exp(e.deltaY * 0.0015);
    const p = toWorld(e.clientX, e.clientY);
    setBox((b) => ({ x: p.x - (p.x - b.x) * k, y: p.y - (p.y - b.y) * k, w: b.w * k, h: b.h * k }));
  };
  const zoom = (k: number) => setBox((b) => ({ x: b.x + (b.w * (1 - k)) / 2, y: b.y + (b.h * (1 - k)) / 2, w: b.w * k, h: b.h * k }));

  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
    (e.target as globalThis.Element).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (pick?.from && (!d || !d.moved)) { const w = toWorld(e.clientX, e.clientY); setHover({ x: w.x, y: -w.y }); }
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    const s = svg.current!.getBoundingClientRect();
    const k = Math.max(box.w / s.width, box.h / s.height);
    setBox((b) => ({ ...b, x: b.x - dx * k, y: b.y - dy * k }));
    d.x = e.clientX; d.y = e.clientY;
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) return;
    const w = toWorld(e.clientX, e.clientY);
    const world = { x: Math.round(w.x), y: Math.round(-w.y) };
    if (pick) { pick.onPoint(world); return; }
    if (trace) { onTracePoint(world); return; }
    const hit = (e.target as globalThis.Element).closest?.('[data-el]')?.getAttribute('data-el');
    onSelect(hit ?? null);
  };

  const sorted = useMemo(() => [...elements].sort((a, b) => LAYER_ORDER.indexOf(a.type) - LAYER_ORDER.indexOf(b.type)), [elements]);
  const px = box.w / 1000; // ~1 screen px at 1000px wide
  // Memoised so hovering while picking a box doesn't redraw thousands of shapes.
  const shapes = useMemo(() => sorted.map((e) => <Shape key={e.id} el={e} selected={e.id === selected} review={!e.verified && e.confidence < threshold} px={px} />), [sorted, selected, threshold, px]);
  const preview = pick?.from && hover ? { min: { x: Math.min(pick.from.x, hover.x), y: Math.min(pick.from.y, hover.y) }, max: { x: Math.max(pick.from.x, hover.x), y: Math.max(pick.from.y, hover.y) } } : null;

  return (
    <div className={`viewer ${trace || pick ? 'tracing' : ''}`}>
      <svg ref={svg} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} preserveAspectRatio="xMidYMid meet"
        onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} role="img" aria-label={`${sheet.floorName} drawing`}>
        <g transform="scale(1,-1)">
          <Raw sheet={sheet} />
          {shapes}
          {overlays?.map((o, i) => <AreaBox key={i} region={o.region} label={o.label} current={!!o.current} px={px} />)}
          {preview && <AreaBox region={preview} current px={px} />}
          {pick?.from && <circle cx={pick.from.x} cy={pick.from.y} r={px * 4} style={{ fill: 'var(--accent)', pointerEvents: 'none' }} />}
          {trace && trace.points.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              <polyline points={trace.points.map((p) => `${p.x},${p.y}`).join(' ')} style={{ fill: 'none', stroke: 'var(--accent)', strokeWidth: 2 }} vectorEffect="non-scaling-stroke" />
              {trace.points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={px * 4} style={{ fill: 'var(--accent)' }} />)}
            </g>
          )}
        </g>
      </svg>
      <div className="viewer-tools">
        <button className="icon-btn" aria-label="Zoom in" title="Zoom in" onClick={() => zoom(0.7)}><Icon name="plus" /></button>
        <button className="icon-btn" aria-label="Zoom out" title="Zoom out" onClick={() => zoom(1.4)}><Icon name="minus" /></button>
        <button className="icon-btn" aria-label="Fit drawing" title="Fit drawing" onClick={() => setBox(full)}><Icon name="fit" /></button>
        {tools}
      </div>
      {legend && <div className="viewer-legend" aria-hidden="true">
        <span><i style={{ background: 'var(--ink)', opacity: 0.5 }} />Walls</span>
        <span><i style={{ background: 'var(--chart-hold)' }} />Columns, footings</span>
        <span><i style={{ background: 'var(--chart-open)' }} />Beams, slab</span>
        <span><i style={{ background: 'var(--chart-done)' }} />Doors, windows</span>
        <span><i style={{ border: '2px dashed var(--signal)' }} />Needs review</span>
      </div>}
    </div>
  );
}

/** A floor area: the one being set in accent, others saved from the same file in muted ink. */
function AreaBox({ region, label, current, px }: { region: Region; label?: string; current: boolean; px: number }) {
  const { min, max } = region;
  const colour = current ? 'var(--accent)' : 'var(--text-muted)';
  return (
    <g style={{ pointerEvents: 'none' }}>
      <rect x={min.x} y={min.y} width={max.x - min.x} height={max.y - min.y} vectorEffect="non-scaling-stroke"
        style={{ fill: colour, fillOpacity: current ? 0.05 : 0.03, stroke: colour, strokeWidth: current ? 2 : 1.25, strokeDasharray: current ? undefined : '6 4' }} />
      {label && <text transform={`translate(${min.x + px * 8},${max.y - px * 20}) scale(1,-1)`} style={{ fill: colour, fontSize: px * 13, fontWeight: 600, fontFamily: 'Inter, sans-serif' }}>{label}</text>}
    </g>
  );
}

/** The drawing itself, faint, so detected elements read on top of it. */
const Raw = memo(function Raw({ sheet }: { sheet: SheetDetail }) {
  const { data } = sheet;
  // Room names are drawn by the room overlay; skip the source text so it isn't doubled.
  const used = new Set(sheet.elements.filter((e) => e.type === 'room').flatMap((e) => e.source.handles));
  const st = { fill: 'none', stroke: 'var(--text-faint)', strokeWidth: 1 } as const;
  return (
    <g style={{ pointerEvents: 'none' }}>
      {data.lines.map((l) => <line key={l.h} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} style={st} vectorEffect="non-scaling-stroke" />)}
      {data.polylines.map((p) => <polyline key={p.h} points={(p.closed ? [...p.pts, p.pts[0]] : p.pts).map((q) => `${q.x},${q.y}`).join(' ')} style={st} vectorEffect="non-scaling-stroke" />)}
      {data.arcs.map((a) => <path key={a.h} d={arcPath(a.c, a.r, a.start, a.end)} style={st} vectorEffect="non-scaling-stroke" />)}
      {data.inserts.map((i) => {
        const b = data.blocks[i.block];
        if (!b) return null;
        return (
          <g key={i.h} transform={`translate(${i.pos.x},${i.pos.y}) rotate(${(i.rotation * 180) / Math.PI}) scale(${i.sx},${i.sy})`}>
            {b.lines.map((l, k) => <line key={k} x1={l.a.x} y1={l.a.y} x2={l.b.x} y2={l.b.y} style={st} vectorEffect="non-scaling-stroke" />)}
            {b.polylines.map((p, k) => <polyline key={`p${k}`} points={(p.closed ? [...p.pts, p.pts[0]] : p.pts).map((q) => `${q.x},${q.y}`).join(' ')} style={st} vectorEffect="non-scaling-stroke" />)}
            {b.arcs.map((a, k) => <path key={`a${k}`} d={arcPath(a.c, a.r, a.start, a.end)} style={st} vectorEffect="non-scaling-stroke" />)}
          </g>
        );
      })}
      {data.texts.filter((t) => !used.has(t.h)).map((t) => (
        <text key={t.h} transform={`translate(${t.pos.x},${t.pos.y}) scale(1,-1)`} style={{ fill: 'var(--text-faint)', fontSize: Math.max(t.height, 100), fontFamily: 'Inter, sans-serif' }}>{t.text}</text>
      ))}
    </g>
  );
});

function Shape({ el, selected, review, px }: { el: Element; selected: boolean; review: boolean; px: number }) {
  const s = STYLE[el.type];
  const common = {
    'data-el': el.id,
    style: {
      fill: s.fill, fillOpacity: selected ? Math.max(s.fillOpacity, 0.35) : s.fillOpacity,
      stroke: review ? 'var(--signal)' : s.stroke, strokeWidth: selected ? 3 : review ? 2 : 1.25,
      strokeDasharray: review ? '6 4' : s.dash, cursor: 'pointer',
    },
    vectorEffect: 'non-scaling-stroke' as const,
  };
  if (el.type === 'door' || el.type === 'window') {
    const w = el.props.width ?? 900, a = el.geom.angle ?? 0, p = el.geom.pos!;
    const dx = (Math.cos(a) * w) / 2, dy = (Math.sin(a) * w) / 2;
    return (
      <g data-el={el.id} style={{ cursor: 'pointer' }}>
        <line x1={p.x - dx} y1={p.y - dy} x2={p.x + dx} y2={p.y + dy} data-el={el.id} vectorEffect="non-scaling-stroke"
          style={{ stroke: review ? 'var(--signal)' : selected ? 'var(--ink)' : 'var(--chart-done)', strokeWidth: selected ? 8 : 6, strokeLinecap: 'butt' }} />
        <line x1={p.x - dx} y1={p.y - dy} x2={p.x + dx} y2={p.y + dy} data-el={el.id} style={{ stroke: 'transparent', strokeWidth: px * 20 }} />
      </g>
    );
  }
  const poly = el.geom.poly;
  if (!poly) return null;
  const pts = poly.map((q) => `${q.x},${q.y}`).join(' ');
  if (el.type === 'room') {
    const c = centroid(poly);
    // Name only when the room is wide enough on screen to hold it, so a zoomed-out plan stays legible.
    const xs = poly.map((q) => q.x), roomPx = (Math.max(...xs) - Math.min(...xs)) / px;
    const showName = roomPx > (el.props.name?.length ?? 0) * 7.5;
    return (
      <g>
        <polygon points={pts} {...common} style={{ ...common.style, stroke: selected ? 'var(--ink)' : review ? 'var(--signal)' : 'none' }} />
        {showName && <text transform={`translate(${c.x},${c.y}) scale(1,-1)`} textAnchor="middle" style={{ fill: 'var(--text-muted)', fontSize: px * 13, fontFamily: 'Inter, sans-serif', pointerEvents: 'none' }}>{el.props.name}</text>}
      </g>
    );
  }
  return <polygon points={pts} {...common} />;
}

function arcPath(c: Pt, r: number, start: number, end: number) {
  let sweep = end - start;
  if (sweep <= 0) sweep += Math.PI * 2;
  if (sweep >= Math.PI * 2 - 1e-6) return `M ${c.x - r} ${c.y} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`;
  const a = { x: c.x + r * Math.cos(start), y: c.y + r * Math.sin(start) };
  const b = { x: c.x + r * Math.cos(start + sweep), y: c.y + r * Math.sin(start + sweep) };
  return `M ${a.x} ${a.y} A ${r} ${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${b.x} ${b.y}`;
}

function centroid(poly: Pt[]): Pt {
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length], f = p.x * q.y - q.x * p.y;
    a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  return Math.abs(a) < 1e-9 ? poly[0] : { x: cx / (3 * a), y: cy / (3 * a) };
}
