import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.ts';
import { AppNav, Ghost, Status, Title, useAction, useLoad } from '../components/ui.tsx';
import { inr, shortDate, plural } from '../format.ts';

const COLS = '1.6fr 1fr 120px 200px 90px';

export default function Projects() {
  const nav = useNavigate();
  const { data, error } = useLoad(() => api.projects(), []);
  return (
    <>
      <AppNav right={<button className="cta" onClick={() => nav('/new')}>New project</button>} />
      <main className="page">
        <div className="page-head"><Title>Projects</Title></div>
        {error && <p className="error">{error}</p>}
        {!data && !error && <Ghost lines={4} heading={false} label="Loading projects" />}
        {data && data.length === 0 && (
          <div className="stack-2">
            <p className="body">Upload a DXF and get an IS 1200 measured BOQ with a measurement sheet behind every line.</p>
          </div>
        )}
        {data && data.length > 0 && (
          <div className="dv" role="table" aria-label="Projects">
            <div className="dv-row head" role="row" style={{ gridTemplateColumns: COLS }}>
              <span role="columnheader">Project</span><span role="columnheader">Location</span>
              <span role="columnheader" className="num">Total</span><span role="columnheader">Status</span>
              <span role="columnheader" className="num">Updated</span>
            </div>
            {data.map((p) => (
              <div key={p.id} role="row" className="dv-row click" style={{ gridTemplateColumns: COLS }} onClick={() => nav(`/projects/${p.id}`)}>
                <span role="cell"><Link className="key" to={`/projects/${p.id}`} onClick={(e) => e.stopPropagation()} style={{ color: 'var(--ink)' }}>{p.name}</Link></span>
                <span role="cell" className="muted">{p.location || '—'}</span>
                <span role="cell" className={`num ${p.sheets ? '' : 'faded'}`}>{p.sheets ? inr(p.total) : '₹0'}</span>
                <span role="cell">
                  {p.verifiedBy ? <Status ok>Verified by {p.verifiedBy}</Status>
                    : !p.sheets ? <span className="muted">No drawings</span>
                    : <Status ok={false}>{plural(p.open, 'item')} to review</Status>}
                </span>
                <span role="cell" className="num muted">{shortDate(p.updatedAt)}</span>
              </div>
            ))}
          </div>
        )}
      </main>
    </>
  );
}

export function NewProject() {
  const nav = useNavigate();
  const libs = useLoad(() => api.libraries(), []);
  const [f, setF] = useState({ name: '', location: '', type: 'residential', rateLibraryId: '' });
  const { busy, error, run } = useAction();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    let id = 0;
    const ok = await run('create', async () => {
      id = (await api.createProject({ ...f, rateLibraryId: f.rateLibraryId ? Number(f.rateLibraryId) : undefined })).id;
    });
    if (ok) nav(`/projects/${id}/drawings`);
  };
  return (
    <>
      <AppNav right={<button className="cta" form="new-project" type="submit" disabled={!!busy}>{busy ? 'Creating…' : 'Create project'}</button>} />
      <main className="page">
        <div className="page-head"><Title>New project</Title><Link className="back" to="/">Cancel</Link></div>
        <form id="new-project" onSubmit={submit} className="form-grid">
          <label className="field"><span>Name</span><input className="input" autoFocus required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>Location</span><input className="input" value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></label>
          <div className="field"><span>Type</span>
            <div className="pills" role="group" aria-label="Project type">
              {['residential', 'commercial'].map((t) => (
                <button key={t} type="button" className="pill" aria-pressed={f.type === t} onClick={() => setF({ ...f, type: t })}>{t[0].toUpperCase() + t.slice(1)}</button>
              ))}
            </div>
          </div>
          <label className="field"><span>Rate library</span>
            <select className="input" value={f.rateLibraryId} onChange={(e) => setF({ ...f, rateLibraryId: e.target.value })}>
              {(libs.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}, {l.edition}</option>)}
            </select>
          </label>
        </form>
        {error && <p className="error" style={{ marginTop: 16 }}>{error}</p>}
      </main>
    </>
  );
}
