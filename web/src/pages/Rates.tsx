import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../api.ts';
import { AppNav, Ghost, Title, useAction, useLoad } from '../components/ui.tsx';
import { rupees } from '../format.ts';

export default function Rates() {
  const nav = useNavigate();
  const { data, error } = useLoad(() => api.libraries(), []);
  const [importing, setImporting] = useState(false);
  return (
    <>
      <AppNav right={!importing && <button className="cta" onClick={() => setImporting(true)}>Import CSV</button>} />
      <main className="page">
        <div className="page-head"><Title>Rates</Title></div>
        {importing && <Import onDone={(id) => nav(`/rates/${id}`)} onCancel={() => setImporting(false)} />}
        {error && <p className="error">{error}</p>}
        {!data && !error && <Ghost lines={3} heading={false} label="Loading rate libraries" />}
        {data && (
          <div className="dv section" role="table" aria-label="Rate libraries">
            <div className="dv-row head" role="row" style={{ gridTemplateColumns: '1.4fr 1fr 100px' }}>
              <span role="columnheader">Library</span><span role="columnheader">Edition</span><span role="columnheader" className="num">Items</span>
            </div>
            {data.map((l) => (
              <div key={l.id} role="row" className="dv-row click" style={{ gridTemplateColumns: '1.4fr 1fr 100px' }} onClick={() => nav(`/rates/${l.id}`)}>
                <span role="cell" className="key">{l.name}</span>
                <span role="cell" className="muted">{l.edition}</span>
                <span role="cell" className="num">{l.items}</span>
              </div>
            ))}
          </div>
        )}
      </main>
    </>
  );
}

function Import({ onDone, onCancel }: { onDone: (id: number) => void; onCancel: () => void }) {
  const [name, setName] = useState('CPWD DSR');
  const [edition, setEdition] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run } = useAction();
  return (
    <form className="inset stack-3" style={{ maxWidth: 820 }} onSubmit={(e) => { e.preventDefault(); if (file) run('imp', async () => { const r = await api.importLibrary({ name, edition, csv: await file.text() }); onDone(r.id); }); }}>
      <div className="stack-1">
        <h2 className="heading">Import a rate schedule</h2>
        <p className="note">A CSV with columns code, description, unit and rate. Each edition is kept separately.</p>
      </div>
      <div className="form-grid">
        <label className="field"><span>Library</span><input className="input" required value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span>Edition</span><input className="input" required value={edition} onChange={(e) => setEdition(e.target.value)} placeholder="2023" /></label>
        <label className="field" style={{ gridColumn: '1 / -1' }}><span>CSV file</span><input className="input" type="file" accept=".csv,text/csv" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} style={{ paddingTop: 8 }} /></label>
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row"><button className="btn" disabled={!file || !!busy}>{busy ? 'Importing…' : 'Import'}</button><button type="button" className="link quiet" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

export function LibraryView() {
  const id = Number(useParams().libId);
  const { data, error } = useLoad(() => api.library(id), [id]);
  const [q, setQ] = useState('');
  const items = (data?.items ?? []).filter((i) => !q || `${i.code} ${i.description}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <AppNav />
      <main className="page">
        <div className="page-head"><Title>{data ? data.name : 'Rates'}</Title><Link className="back" to="/rates">All libraries</Link></div>
        {error && <p className="error">{error}</p>}
        {!data && !error && <Ghost lines={5} heading={false} label="Loading rates" />}
        {data && (
          <div className="stack-2">
            <p className="note">{data.edition}{data.note ? `. ${data.note}` : ''}</p>
            <div className="row"><input className="search" aria-label="Search rates" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" /><span className="note">{items.length} items</span></div>
            <div className="dv" role="table" aria-label="Rate items">
              <div className="dv-row head" role="row" style={{ gridTemplateColumns: '80px minmax(0,1fr) 60px 110px' }}>
                <span role="columnheader">Code</span><span role="columnheader">Description</span><span role="columnheader">Unit</span><span role="columnheader" className="num">Rate</span>
              </div>
              {items.map((i) => (
                <div key={i.id} role="row" className="dv-row" style={{ gridTemplateColumns: '80px minmax(0,1fr) 60px 110px' }}>
                  <span role="cell" className="key small">{i.code}</span><span role="cell">{i.description}</span>
                  <span role="cell" className="muted">{i.unit}</span><span role="cell" className="num">{rupees(i.rate)}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
