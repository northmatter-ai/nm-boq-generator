import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useProject } from '../App.tsx';
import { api, type Region } from '../api.ts';
import Viewer, { type Overlay } from '../components/Viewer.tsx';
import { AppNav, Ghost, Title, Toast, useAction, useLoad } from '../components/ui.tsx';
import { plural } from '../format.ts';

type Pt = { x: number; y: number };
const box = (a: Pt, b: Pt): Region => ({ min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) } });
const metres = (mm: number) => `${(mm / 1000).toFixed(1)} m`;
const same = (a: Region | null, b: Region | null) => JSON.stringify(a) === JSON.stringify(b);
const tooSmall = (r: Region) => r.max.x - r.min.x < 1000 || r.max.y - r.min.y < 1000;

/** Draw a box around one floor plan on a drawing that holds several; only what is inside is measured. */
export default function Area() {
  const { project, reload } = useProject();
  const sheetId = Number(useParams().sheetId);
  const navigate = useNavigate();
  const fresh = useSearchParams()[0].get('new') === '1';
  const sheet = useLoad(() => api.sheet(sheetId, true), [sheetId]);
  const [from, setFrom] = useState<Pt | null>(null);
  const [drawn, setDrawn] = useState<Region | null | undefined>(undefined); // undefined: nothing drawn yet, show the saved area
  const [floor, setFloor] = useState('');
  const [repeat, setRepeat] = useState('1');
  const [toast, setToast] = useState<string | null>(null);
  const { busy, error, run, setError } = useAction();
  const pid = project.project.id;
  const s = sheet.data;
  const meta = project.sheets.find((x) => x.id === sheetId);

  if (!meta) return <><AppNav /><main className="page"><p className="body">This sheet is gone. <Link to={`/projects/${pid}/drawings`}>Back to drawings</Link>.</p></main></>;

  const current = drawn === undefined ? s?.region ?? null : drawn;
  const siblings = project.sheets.filter((x) => x.id !== sheetId && x.fileName === meta.fileName && x.region);
  const overlays: Overlay[] = [
    ...siblings.map((x) => ({ region: x.region!, label: x.floorName })),
    ...(current && !from ? [{ region: current, label: meta.floorName, current: true }] : []),
  ];
  const small = !!current && tooSmall(current);

  const onPoint = (p: Pt) => {
    setError(null);
    if (!from) { setFrom(p); setDrawn(null); return; }
    setDrawn(box(from, p));
    setFrom(null);
  };

  const after = async (msg: string) => {
    await Promise.all([reload(), sheet.reload()]);
    setDrawn(undefined);
    setToast(msg);
  };

  const apply = (region: Region | null) => {
    const edits = meta.counts && Object.keys(meta.counts).length > 0;
    if (edits && !confirm(region ? `Measure only this area on ${meta.floorName}? Review edits on this floor are replaced.` : `Measure the whole drawing on ${meta.floorName}? Review edits on this floor are replaced.`)) return;
    run('apply', async () => {
      await api.setRegion(sheetId, region);
      const d = await api.sheet(sheetId);
      await after(`${meta.floorName}: ${plural(d.elements.length, 'element')} found${region ? ' in this area' : ''}.`);
    });
  };

  const saveFloor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) return;
    run('floor', async () => {
      const name = floor.trim();
      await api.addFloor(sheetId, { region: current, floorName: name, repeat: Number(repeat) });
      setFloor(''); setRepeat('1');
      await after(`Saved ${name}. Draw the next floor, or go to review.`);
    });
  };

  return (
    <>
      <AppNav />
      <div className="review">
        {s ? (
          <Viewer sheet={{ ...s, elements: [] }} selected={null} focus={null} threshold={0.8} onSelect={() => {}} trace={null} onTracePoint={() => {}}
            pick={{ from, onPoint }} overlays={overlays} legend={false} />
        ) : <div className="viewer" style={{ padding: 32 }}><Ghost lines={3} label="Loading drawing" /></div>}

        <aside className="panel">
          <div className="stack-3">
            <Link className="link back" to={`/projects/${pid}/drawings`}>← Drawings</Link>
            <div className="stack-1">
              <Title>Floor area</Title>
              <p className="note">{meta.floorName} · {meta.fileName}{s ? ` · ${metres(s.span)} across` : ''}</p>
            </div>

            {fresh && !s?.region && s && (
              <p className="body">This drawing is {metres(s.span)} across, so it probably holds several plans. Box the {meta.floorName} first; the rest of the sheet is left out.</p>
            )}

            <p className="body">
              {from ? 'Now click the opposite corner.' : 'Click two opposite corners around one floor plan. Only what is inside the box is measured.'}
              <br /><span className="muted small">Scroll to zoom, drag to move.</span>
            </p>

            <div className="kv">
              <span>Area</span>
              <span className="tnum">{current ? `${metres(current.max.x - current.min.x)} × ${metres(current.max.y - current.min.y)}` : 'Whole drawing'}</span>
            </div>
            {small && <p className="error">That box is too small. Draw it around a whole floor plan.</p>}

            <div className="stack-2">
              <div className="label">This floor</div>
              <div className="row wrap">
                <button className="btn" disabled={!current || small || same(current, s?.region ?? null) || !!busy} onClick={() => apply(current)}>
                  {busy === 'apply' ? 'Reading area…' : `Use this area for ${meta.floorName}`}
                </button>
                {s?.region && <button className="link quiet" disabled={!!busy} onClick={() => apply(null)}>Measure the whole drawing</button>}
              </div>
            </div>

            <form className="stack-2" onSubmit={saveFloor}>
              <div className="label">Or save it as another floor</div>
              <p className="note">Same file, its own box. Draw a box around the next plan first.</p>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 120px' }}>
                <label className="field"><span>Floor</span><input className="input" required value={floor} onChange={(e) => setFloor(e.target.value)} placeholder="1st floor plan" /></label>
                <label className="field"><span>Typical floors</span>
                  <select className="input" value={repeat} onChange={(e) => setRepeat(e.target.value)}>
                    {Array.from({ length: 20 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? 'Only this' : `× ${n}`}</option>)}
                  </select>
                </label>
              </div>
              <div className="row">
                <button className="btn" type="submit" disabled={!current || small || !floor.trim() || !!busy}>{busy === 'floor' ? 'Saving…' : 'Save as another floor'}</button>
              </div>
            </form>

            {error && <p className="error">{error}</p>}

            {siblings.length > 0 && (
              <div className="stack-1">
                <div className="label">Floors from this file</div>
                {siblings.map((x) => (
                  <div key={x.id} className="dv-row" style={{ gridTemplateColumns: '1fr auto', padding: '8px 0' }}>
                    <span className="key">{x.floorName}{x.repeat > 1 ? ` × ${x.repeat}` : ''}</span>
                    <button className="link" onClick={() => { setDrawn(undefined); setFrom(null); navigate(`/projects/${pid}/drawings/${x.id}/area`); }}>Edit area</button>
                  </div>
                ))}
              </div>
            )}

            <p className="note">Done? <Link to={`/projects/${pid}/review`}>Review what was found</Link>.</p>
          </div>
        </aside>
      </div>
      <Toast text={toast} onDone={() => setToast(null)} />
    </>
  );
}
