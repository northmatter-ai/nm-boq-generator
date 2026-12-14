import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useProject } from '../App.tsx';
import { api } from '../api.ts';
import { AppNav, Status, Title, useAction, useLoad } from '../components/ui.tsx';

export default function Setup() {
  const { project, reload } = useProject();
  const nav = useNavigate();
  const p = project.project;
  const libs = useLoad(() => api.libraries(), []);
  const [f, setF] = useState({
    name: p.name, location: p.location, type: p.type, rateLibraryId: String(p.rateLibraryId ?? ''),
    costIndex: String(p.costIndex), locationFactor: String(p.locationFactor), gstPct: String(p.gstPct),
  });
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setSaved(false); setF({ ...f, [k]: e.target.value }); };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    run('save', async () => {
      await api.updateProject(p.id, { ...f, rateLibraryId: Number(f.rateLibraryId), costIndex: Number(f.costIndex), locationFactor: Number(f.locationFactor), gstPct: Number(f.gstPct) });
      await reload();
      setSaved(true);
    });
  };

  return (
    <>
      <AppNav right={<button className="cta" form="setup" type="submit" disabled={!!busy}>{busy ? 'Saving…' : saved ? '✓ Saved' : 'Save'}</button>} />
      <main className="page">
        <div className="page-head"><Title>Setup</Title></div>
        <form id="setup" onSubmit={submit} className="stack-3">
          <div className="form-grid">
            <label className="field"><span>Name</span><input className="input" required value={f.name} onChange={set('name')} /></label>
            <label className="field"><span>Location</span><input className="input" value={f.location} onChange={set('location')} /></label>
            <div className="field"><span>Type</span>
              <div className="pills" role="group" aria-label="Project type">
                {['residential', 'commercial'].map((t) => <button key={t} type="button" className="pill" aria-pressed={f.type === t} onClick={() => { setSaved(false); setF({ ...f, type: t }); }}>{t[0].toUpperCase() + t.slice(1)}</button>)}
              </div>
            </div>
          </div>
          <div className="form-grid">
            <label className="field" style={{ gridColumn: '1 / -1' }}><span>Rate library</span>
              <select className="input" value={f.rateLibraryId} onChange={set('rateLibraryId')}>
                {(libs.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}, {l.edition}</option>)}
              </select>
            </label>
            <label className="field"><span>Cost index</span><input className="input num" value={f.costIndex} onChange={set('costIndex')} inputMode="decimal" /></label>
            <label className="field"><span>Location factor</span><input className="input num" value={f.locationFactor} onChange={set('locationFactor')} inputMode="decimal" /></label>
            <label className="field"><span>GST %</span><input className="input num" value={f.gstPct} onChange={set('gstPct')} inputMode="decimal" /></label>
          </div>
          {error && <p className="error">{error}</p>}
        </form>

        <section className="section stack-2">
          <h2 className="heading">Assumptions</h2>
          <div className="dv" role="table" aria-label="Assumptions" style={{ maxWidth: 820 }}>
            {project.assumptions.map((a) => (
              <div key={a.key} role="row" className="dv-row" style={{ gridTemplateColumns: '1.4fr 110px 1.2fr' }}>
                <span role="cell" style={{ color: 'var(--ink)' }}>{a.label}</span>
                <span role="cell" className="num">{a.value} {a.unit}</span>
                <span role="cell">{a.resolvedBy ? <Status ok>Confirmed by {a.resolvedBy}</Status> : <Status ok={false}>Assumed: {a.reason.toLowerCase()}</Status>}</span>
              </div>
            ))}
            {!project.assumptions.length && <p className="note">None yet. They appear once a drawing is read.</p>}
          </div>
          <p className="note">Confirm or change these in Review. Measured with rules {p.rulesVersion}.</p>
        </section>

        <section className="section">
          <button className="link danger" onClick={() => confirm(`Delete ${p.name}, its drawings and its BOQ?`) && run('del', async () => { await api.deleteProject(p.id); nav('/'); })}>Delete project</button>
        </section>
      </main>
    </>
  );
}
