import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useProject } from '../App.tsx';
import { api, getUser, setUser, type Element, type ElementType, type QueueItem } from '../api.ts';
import Viewer, { type TraceState } from '../components/Viewer.tsx';
import { AppNav, Ghost, Icon, Title, useAction, useLoad } from '../components/ui.tsx';
import { date, m3, plural, qty } from '../format.ts';

const THRESHOLD = 0.8;
const FAMILY: Record<ElementType, string> = { wall: 'linear', beam: 'linear', column: 'rect', footing: 'rect', slab: 'area', room: 'area', door: 'opening', window: 'opening' };
const retypeOptions = (t: ElementType) => (Object.keys(FAMILY) as ElementType[]).filter((x) => FAMILY[x] === FAMILY[t] || (FAMILY[t] === 'rect' && FAMILY[x] === 'area'));
const NAMES: Record<ElementType, string> = { wall: 'Wall', beam: 'Beam', column: 'Column', footing: 'Footing', slab: 'Slab', room: 'Room', door: 'Door', window: 'Window' };
const short = (id: string) => id.split(':')[1];

export default function Review() {
  const { project, reload } = useProject();
  const [params, setParams] = useSearchParams();
  const sheets = project.sheets;
  const urlEl = params.get('el');
  const initialSheet = urlEl ? Number(/^s(\d+):/.exec(urlEl)?.[1]) : sheets[0]?.id;
  const [sheetId, setSheetId] = useState<number | undefined>(initialSheet);
  const [selected, setSelected] = useState<string | null>(urlEl);
  const [focus, setFocus] = useState<string | null>(urlEl);
  const [trace, setTrace] = useState<TraceState>(null);
  const sheet = useLoad(() => (sheetId ? api.sheet(sheetId) : Promise.resolve(null)), [sheetId]);
  const [signName, setSignName] = useState(getUser());
  const act = useAction();

  useEffect(() => { if (!sheetId && sheets[0]) setSheetId(sheets[0].id); }, [sheets, sheetId]);
  const refresh = async () => { await Promise.all([reload(), sheet.reload()]); };
  const select = (id: string | null, zoom = false) => {
    setSelected(id);
    if (zoom) setFocus(id);
    if (params.get('el')) { params.delete('el'); setParams(params, { replace: true }); }
  };
  const goTo = (id: string, sid: number) => { if (sid !== sheetId) setSheetId(sid); select(id, true); };

  const p = project.project;
  const queue = project.queue;
  const canSign = sheets.length > 0 && queue.length === 0 && !p.verifiedBy;
  const el = sheet.data?.elements.find((e) => e.id === selected) ?? null;

  const cta = p.verifiedBy ? null : (
    <button className="cta" form="signoff" type="submit" disabled={!canSign || !!act.busy}>{act.busy === 'sign' ? 'Signing…' : 'Sign off'}</button>
  );

  if (!sheets.length) {
    return (
      <>
        <AppNav />
        <main className="page"><div className="page-head"><Title>Review</Title></div><p className="body">Nothing to review yet. <Link to={`/projects/${p.id}/drawings`}>Upload a drawing</Link>.</p></main>
      </>
    );
  }

  return (
    <>
      <AppNav right={cta} />
      <div className="review">
        {sheet.data ? (
          <Viewer sheet={sheet.data} selected={selected} focus={focus} threshold={THRESHOLD}
            onSelect={(id) => select(id)} trace={trace}
            onTracePoint={(pt) => setTrace((t) => (t ? { ...t, points: [...t.points, pt] } : t))}
            tools={<button className="icon-btn" aria-pressed={!!trace} aria-label="Trace an element" title="Trace an element" onClick={() => { setTrace(trace ? null : { type: 'wall', points: [] }); setSelected(null); }}><Icon name="trace" /></button>} />
        ) : <div className="viewer" style={{ padding: 32 }}><Ghost lines={3} label="Loading drawing" /></div>}

        <aside className="panel">
          {sheets.length > 1 && (
            <div className="pills" role="group" aria-label="Sheet" style={{ marginBottom: 24 }}>
              {sheets.map((s) => <button key={s.id} className="pill" aria-pressed={s.id === sheetId} onClick={() => { setSheetId(s.id); select(null); }}>{s.floorName}</button>)}
            </div>
          )}
          {trace && sheetId ? (
            <TracePanel trace={trace} setTrace={setTrace} sheetId={sheetId} onDone={async (id) => { setTrace(null); await refresh(); select(id); }} />
          ) : el ? (
            <ElementPanel key={el.id} el={el} rows={project.rows.filter((r) => r.elementId === el.id && !r.item.startsWith('PT-'))} onBack={() => select(null)} onChanged={refresh} />
          ) : (
            <div className="stack-3">
              <div className="stack-1">
                <Title>Review</Title>
                {p.verifiedBy
                  ? <p className="note">Verified by {p.verifiedBy}, {date(p.verifiedAt!)}. Any change clears it.</p>
                  : <p className="note">{queue.length ? `${plural(queue.length, 'item')} before sign-off, riskiest first.` : 'Nothing left to check.'}</p>}
              </div>
              {queue.length > 0 && <Queue items={queue} pid={p.id} onGo={goTo} onChanged={reload} />}
              {!p.verifiedBy && queue.length === 0 && (
                <form id="signoff" className="stack-2" onSubmit={(e) => { e.preventDefault(); act.run('sign', async () => { setUser(signName); await api.signOff(p.id, signName); await reload(); }); }}>
                  <label className="field"><span>Verified by</span><input className="input" required minLength={2} value={signName} onChange={(e) => setSignName(e.target.value)} placeholder="Engineer's name" /></label>
                  <p className="note">The name and date print on the BOQ.</p>
                </form>
              )}
              {act.error && <p className="error">{act.error}</p>}
              <ReviewerName />
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

function Queue({ items, pid, onGo, onChanged }: { items: QueueItem[]; pid: number; onGo: (id: string, sheetId: number) => void; onChanged: () => Promise<void> }) {
  return (
    <div role="list" aria-label="Review queue">
      {items.map((q) => {
        if (q.kind === 'element') return (
          <div key={q.id} className="q-row" role="listitem">
            <span className="q-icon"><span style={{ width: 8, height: 8, borderRadius: 9999, background: 'var(--signal)' }} /></span>
            <div><button className="title-btn" onClick={() => onGo(q.id, q.sheetId)}>{q.title}</button><div className="note">{q.detail}</div></div>
            <span className="muted small tnum">{Math.round(q.confidence * 100)}%</span>
          </div>
        );
        if (q.kind === 'assumption') return <AssumptionRow key={q.key} q={q} pid={pid} onChanged={onChanged} />;
        return (
          <div key={q.key} className="q-row" role="listitem">
            <span className="q-icon"><Icon name="rates" size={16} color="var(--text-muted)" /></span>
            <div><span style={{ color: 'var(--ink)' }}>{q.title}</span><div className="note">{q.detail}</div></div>
            <Link className="small" to={`/projects/${pid}/boq?item=${encodeURIComponent(q.key)}`}>Check rate</Link>
          </div>
        );
      })}
    </div>
  );
}

function AssumptionRow({ q, pid, onChanged }: { q: Extract<QueueItem, { kind: 'assumption' }>; pid: number; onChanged: () => Promise<void> }) {
  const [v, setV] = useState(String(q.value));
  const { busy, error, run } = useAction();
  return (
    <div className="q-row" role="listitem" style={{ gridTemplateColumns: '20px 1fr' }}>
      <span className="q-icon"><Icon name="ruler" size={16} color="var(--text-muted)" /></span>
      <div className="stack-1">
        <div><span style={{ color: 'var(--ink)' }}>{q.label}</span><div className="note">{q.reason}</div></div>
        <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); run('ok', async () => { await api.resolve(pid, q.key, Number(v)); await onChanged(); }); }}>
          <input className="input sm num" style={{ width: 88 }} aria-label={`${q.label} (${q.unit})`} value={v} onChange={(e) => setV(e.target.value.replace(/[^\d.]/g, ''))} />
          <span className="muted small">{q.unit}</span>
          <button className="btn sm" disabled={!!busy}>{busy ? 'Confirming…' : 'Confirm'}</button>
        </form>
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}

function ElementPanel({ el, rows, onBack, onChanged }: { el: Element; rows: { item: string; description: string; qty: number; n: number; l: number | null; b: number | null; d: number | null; deduction: boolean }[]; onBack: () => void; onChanged: () => Promise<void> }) {
  const [type, setType] = useState<ElementType>(el.type);
  const [props, setProps] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(el.props).map(([k, v]) => [k, v === undefined ? '' : String(v)])));
  const { busy, error, run } = useAction();
  const save = (patch: object, key = 'save') => run(key, async () => { await api.updateElement(el.id, patch); await onChanged(); });
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setProps({ ...props, [k]: e.target.value });
  const field = (k: string, label: string, placeholder?: string) => (
    <><span>{label}</span><input className="input sm num" value={props[k] ?? ''} placeholder={placeholder} onChange={set(k)} inputMode="numeric" /></>
  );
  const editable = ({ wall: ['thickness', 'heightOverride'], beam: ['thickness'], column: ['w', 'd'], footing: ['w', 'd'], room: ['name', 'finish'], door: ['mark', 'width', 'height'], window: ['mark', 'width', 'height'], slab: [] } as Record<ElementType, string[]>)[el.type];
  const changed = type !== el.type || editable.some((k) => (props[k] ?? '') !== String((el.props as any)[k] ?? ''));

  return (
    <div className="stack-3">
      <button className="link back" onClick={onBack}>← Review queue</button>
      <div className="stack-1">
        <h2 className="title">{NAMES[el.type]} {short(el.id)}</h2>
        <p className="note">
          {el.verified ? 'Checked in review' : `${Math.round(el.confidence * 100)}% confidence`} · layer {el.source.layer}
          {el.notes.length > 0 && <><br />{el.notes.join('; ')}</>}
        </p>
      </div>
      <div className="kv">
        <span>Type</span>
        <select className="input sm" value={type} onChange={(e) => setType(e.target.value as ElementType)}>
          {retypeOptions(el.type).map((t) => <option key={t} value={t}>{NAMES[t]}</option>)}
        </select>
        {(el.type === 'wall' || el.type === 'beam') && <><span>Length</span><span className="tnum">{Math.round(el.props.length ?? 0)} mm</span></>}
        {editable.includes('thickness') && field('thickness', el.type === 'beam' ? 'Width (mm)' : 'Thickness (mm)')}
        {editable.includes('heightOverride') && field('heightOverride', 'Height (mm)', 'From floor height')}
        {editable.includes('w') && field('w', 'Length (mm)')}
        {editable.includes('d') && field('d', 'Width (mm)')}
        {editable.includes('mark') && <><span>Mark</span><input className="input sm" value={props.mark ?? ''} onChange={set('mark')} /></>}
        {editable.includes('width') && field('width', 'Width (mm)')}
        {editable.includes('height') && field('height', 'Height (mm)', 'From schedule assumption')}
        {editable.includes('name') && <><span>Name</span><input className="input sm" value={props.name ?? ''} onChange={set('name')} /></>}
        {editable.includes('finish') && <><span>Floor finish</span>
          <select className="input sm" value={props.finish ?? 'vitrified'} onChange={set('finish')}><option value="vitrified">Vitrified tile</option><option value="ceramic">Ceramic anti-skid</option></select></>}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row wrap">
        <button className="btn" disabled={!changed || !!busy} onClick={() => save({ type: type !== el.type ? type : undefined, props: Object.fromEntries(editable.map((k) => [k, props[k] ?? ''])) })}>{busy === 'save' ? 'Saving…' : 'Save'}</button>
        {!el.verified && <button className="link" disabled={!!busy} onClick={() => save({ verified: true }, 'verify')}>{busy === 'verify' ? 'Marking…' : 'Looks right'}</button>}
        {(el.type === 'wall' || el.type === 'beam') && <button className="link quiet" disabled={!!busy} onClick={() => run('split', async () => { await api.splitElement(el.id); onBack(); await onChanged(); })}>Split in half</button>}
        <span className="spacer" />
        <button className="link danger" disabled={!!busy} onClick={() => confirm(`Delete ${NAMES[el.type].toLowerCase()} ${short(el.id)}? It leaves the BOQ.`) && run('del', async () => { await api.updateElement(el.id, { deleted: true }); onBack(); await onChanged(); })}>Delete</button>
      </div>
      <div>
        <div className="label" style={{ marginBottom: 8 }}>Measurement rows</div>
        {rows.length === 0 && <p className="note">This element adds nothing to the BOQ.</p>}
        {rows.map((r, i) => (
          <div key={i} className="dv-row" style={{ gridTemplateColumns: '64px 1fr 84px', padding: '8px 0', color: r.deduction ? 'var(--text-muted)' : undefined }}>
            <span className="key small">{r.item}</span>
            <span className="small">{r.description}<br /><span className="muted tnum">{[r.n, m3(r.l), m3(r.b), m3(r.d)].filter((x) => x !== '' && x !== 1).join(' × ') || r.n}</span></span>
            <span className="num small">{r.deduction ? '−' : ''}{qty(Math.abs(r.qty))}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

const TRACE_TYPES: ElementType[] = ['wall', 'column', 'room', 'door', 'window', 'beam', 'footing', 'slab'];
const HOW: Record<string, string> = { linear: 'Click both ends of the centreline.', rect: 'Click two opposite corners.', area: 'Click each corner, then Finish.', opening: 'Click where it sits on a wall.' };

function TracePanel({ trace, setTrace, sheetId, onDone }: { trace: NonNullable<TraceState>; setTrace: (t: TraceState) => void; sheetId: number; onDone: (id: string) => Promise<void> }) {
  const [thickness, setThickness] = useState('230');
  const [width, setWidth] = useState('900');
  const [mark, setMark] = useState('');
  const [name, setName] = useState('');
  const { busy, error, run, setError } = useAction();
  const fam = FAMILY[trace.type];
  const need = fam === 'linear' || fam === 'rect' ? 2 : fam === 'opening' ? 1 : Infinity;
  const submit = (points = trace.points) => run('trace', async () => {
    const { id } = await api.trace({ sheetId, type: trace.type, points, thickness: Number(thickness), width: Number(width), mark, name });
    await onDone(id);
  }).then((ok) => { if (!ok) setTrace({ ...trace, points: [] }); });

  useEffect(() => { if (trace.points.length >= need && !busy) submit(); }, [trace.points.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setTrace(null); if (e.key === 'Enter' && fam === 'area' && trace.points.length >= 3) submit(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  return (
    <div className="stack-3">
      <div className="stack-1"><Title>Trace</Title><p className="note">{HOW[fam]} Esc cancels.</p></div>
      <div className="pills" role="group" aria-label="Element type">
        {TRACE_TYPES.map((t) => <button key={t} className="pill" aria-pressed={trace.type === t} onClick={() => { setError(null); setTrace({ type: t, points: [] }); }}>{NAMES[t]}</button>)}
      </div>
      <div className="kv">
        {fam === 'linear' && <><span>{trace.type === 'beam' ? 'Width (mm)' : 'Thickness (mm)'}</span><input className="input sm num" value={thickness} onChange={(e) => setThickness(e.target.value)} /></>}
        {fam === 'opening' && <><span>Mark</span><input className="input sm" value={mark} onChange={(e) => setMark(e.target.value)} placeholder={trace.type === 'door' ? 'D1' : 'W1'} /><span>Width (mm)</span><input className="input sm num" value={width} onChange={(e) => setWidth(e.target.value)} /></>}
        {trace.type === 'room' && <><span>Name</span><input className="input sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Bedroom 3" /></>}
        <span>Points</span><span className="tnum">{trace.points.length}{need !== Infinity ? ` of ${need}` : ''}</span>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row">
        {fam === 'area' && <button className="btn" disabled={trace.points.length < 3 || !!busy} onClick={() => submit()}>{busy ? 'Adding…' : 'Finish'}</button>}
        <button className="link quiet" onClick={() => setTrace(null)}>Cancel</button>
      </div>
    </div>
  );
}

function ReviewerName() {
  const [n, setN] = useState(getUser());
  return (
    <label className="field" style={{ marginTop: 48 }}>
      <span>Reviewing as</span>
      <input className="input sm" value={n} placeholder="Your name, recorded with each correction" onChange={(e) => { setN(e.target.value); setUser(e.target.value); }} />
    </label>
  );
}
