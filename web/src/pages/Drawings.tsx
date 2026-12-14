import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useProject } from '../App.tsx';
import { api, type LayerTarget } from '../api.ts';
import { AppNav, Ghost, Title, useAction, useLoad } from '../components/ui.tsx';
import { date, plural } from '../format.ts';

const TARGETS: LayerTarget[] = ['wall', 'column', 'beam', 'slab', 'footing', 'door', 'window', 'room', 'ignore'];
const COLS = '1fr 1.4fr 2fr 90px 230px';
/** Drawings wider than this usually hold several plans side by side; send the user to box one floor. */
const MULTI_PLAN_SPAN = 150_000;

export default function Drawings() {
  const { project, reload } = useProject();
  const [uploading, setUploading] = useState(project.sheets.length === 0);
  const [open, setOpen] = useState<number | null>(null);
  const { busy, error, run } = useAction();
  const pid = project.project.id;
  const navigate = useNavigate();

  return (
    <>
      <AppNav right={!uploading && <button className="cta" onClick={() => setUploading(true)}>Upload drawing</button>} />
      <main className="page">
        <div className="page-head"><Title>Drawings</Title><Link className="back" to="/">{project.project.name}</Link></div>

        {uploading && <Upload pid={pid} first={project.sheets.length === 0} onDone={async (r) => { await reload(); setUploading(false); if (r.span > MULTI_PLAN_SPAN) navigate(`/projects/${pid}/drawings/${r.id}/area?new=1`); }} onCancel={project.sheets.length ? () => setUploading(false) : undefined} />}

        {project.sheets.length > 0 && (
          <div className="dv section" role="table" aria-label="Sheets">
            <div className="dv-row head" role="row" style={{ gridTemplateColumns: COLS }}>
              <span role="columnheader">Floor</span><span role="columnheader">File</span><span role="columnheader">Found</span>
              <span role="columnheader" className="num">Floors</span><span role="columnheader" />
            </div>
            {project.sheets.map((s) => (
              <div key={s.id}>
                <div role="row" className={`dv-row ${open === s.id ? 'open' : ''}`} style={{ gridTemplateColumns: COLS }}>
                  <span role="cell" className="key">{s.floorName}</span>
                  <span role="cell" className="muted">{s.fileName}{s.version > 1 ? ` · v${s.version}` : ''}<br /><span className="small">{s.region ? 'Boxed floor area' : 'Whole drawing'}</span></span>
                  <span role="cell" className="small">{summary(s.counts) || <span className="muted">Nothing recognised. Map the layers.</span>}</span>
                  <span role="cell" className="num">
                    <select className="input sm" aria-label="Typical floors" value={s.repeat}
                      onChange={(e) => run(`r${s.id}`, async () => { await api.updateSheet(s.id, { repeat: Number(e.target.value) }); await reload(); })}>
                      {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>× {n}</option>)}
                    </select>
                  </span>
                  <span role="cell" className="row" style={{ justifyContent: 'flex-end' }}>
                    <Link className="link" to={`/projects/${pid}/drawings/${s.id}/area`}>Floor area</Link>
                    <button className="link" onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? 'Close' : 'Layers'}</button>
                    <button className="link quiet" disabled={!!busy} onClick={() => confirm(`Remove ${s.floorName}? Its elements and edits go with it.`) && run(`d${s.id}`, async () => { await api.deleteSheet(s.id); await reload(); })}>Remove</button>
                  </span>
                </div>
                {open === s.id && <Layers sheetId={s.id} onSaved={reload} />}
              </div>
            ))}
            {error && <p className="error" style={{ marginTop: 16 }}>{error}</p>}
            <p className="note" style={{ marginTop: 24 }}>Uploaded {date(project.sheets[project.sheets.length - 1].uploadedAt)}. Next: <Link to={`/projects/${pid}/review`}>review what was found</Link>.</p>
          </div>
        )}
      </main>
    </>
  );
}

function summary(c: Record<string, number>) {
  const order: [string, string][] = [['wall', 'wall'], ['column', 'column'], ['beam', 'beam'], ['footing', 'footing'], ['slab', 'slab'], ['room', 'room'], ['door', 'door'], ['window', 'window']];
  return order.filter(([k]) => c[k]).map(([k, w]) => plural(c[k], w)).join(' · ');
}

function Upload({ pid, first, onDone, onCancel }: { pid: number; first: boolean; onDone: (r: { id: number; span: number }) => void; onCancel?: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [floor, setFloor] = useState(first ? 'GF plan' : '');
  const [height, setHeight] = useState('');
  const [repeat, setRepeat] = useState('1');
  const { busy, error, run } = useAction();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    run('up', async () => { onDone(await api.upload(pid, file, { floor, height, repeat })); });
  };
  return (
    <form className="inset stack-3" onSubmit={submit} style={{ maxWidth: 820 }}>
      <div className="stack-1">
        <h2 className="heading">Upload a floor plan</h2>
        <p className="note">DXF or DWG. If the file holds several floor plans, you box each one after upload. <a href="/api/sample.dxf" download>Try the sample house</a></p>
      </div>
      <div className="form-grid">
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>Drawing</span>
          <input className="input" type="file" accept=".dxf,.dwg" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ paddingTop: 8 }} />
        </label>
        <label className="field"><span>Floor</span><input className="input" required value={floor} onChange={(e) => setFloor(e.target.value)} placeholder="GF plan" /></label>
        <label className="field"><span>Floor-to-floor height (mm)</span><input className="input num" inputMode="numeric" value={height} onChange={(e) => setHeight(e.target.value.replace(/\D/g, ''))} placeholder="Assumed 3000" /></label>
        <label className="field"><span>Typical floors</span>
          <select className="input" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
            {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? 'This floor only' : `× ${n}`}</option>)}
          </select>
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row">
        <button className="btn" type="submit" disabled={!file || !!busy}>{busy ? 'Reading drawing…' : 'Upload'}</button>
        {onCancel && <button type="button" className="link quiet" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

function Layers({ sheetId, onSaved }: { sheetId: number; onSaved: () => Promise<void> }) {
  const { data, setData } = useLoad(() => api.sheet(sheetId), [sheetId]);
  const [map, setMap] = useState<Record<string, LayerTarget> | null>(null);
  const { busy, error, run } = useAction();
  if (!data) return <div className="dv-detail"><Ghost lines={3} heading={false} label="Loading layers" /></div>;
  const current = map ?? data.layerMap;
  const dirty = map && Object.keys(map).some((k) => map[k] !== data.layerMap[k]);
  const counts = Object.fromEntries(data.data.layers.map((l) => [l.name, l.count]));
  return (
    <div className="dv-detail">
      <div className="stack-2" style={{ maxWidth: 560 }}>
        <p className="note">Mappings are saved and reused for every later drawing with the same layer names.</p>
        <div role="table" aria-label="Layer mapping">
          {Object.keys(current).filter((l) => counts[l]).sort().map((layer) => (
            <div key={layer} role="row" className="dv-row" style={{ gridTemplateColumns: '1fr 80px 160px', padding: '6px 0' }}>
              <span role="cell" className="key">{layer}</span>
              <span role="cell" className="num muted">{counts[layer] ?? 0}</span>
              <span role="cell">
                <select className="input sm" aria-label={`${layer} is`} value={current[layer]} onChange={(e) => setMap({ ...current, [layer]: e.target.value as LayerTarget })} style={{ width: '100%' }}>
                  {TARGETS.map((t) => <option key={t} value={t}>{t === 'ignore' ? 'Ignore' : t[0].toUpperCase() + t.slice(1)}</option>)}
                </select>
              </span>
            </div>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <div className="row">
          <button className="btn" disabled={!dirty || !!busy} onClick={() => confirm('Re-read this sheet with the new mapping? Review edits on this sheet are replaced.') &&
            run('save', async () => { const d = await api.setLayers(sheetId, current); setData(d); setMap(null); await onSaved(); })}>
            {busy ? 'Reading again…' : 'Apply mapping'}
          </button>
        </div>
      </div>
    </div>
  );
}
