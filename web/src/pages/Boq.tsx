import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useProject } from '../App.tsx';
import { api, type BoqLine, type MeasurementRow } from '../api.ts';
import { AppNav, Icon, Title, useAction } from '../components/ui.tsx';
import { inr, m3, qty, rupees, UNIT } from '../format.ts';

const COLS = '72px minmax(0,1fr) 48px 100px 100px 120px 28px';

export default function Boq() {
  const { project, reload } = useProject();
  const [params] = useSearchParams();
  const [open, setOpen] = useState<string | null>(params.get('item'));
  const p = project.project;
  const t = project.totals;

  useEffect(() => {
    const k = params.get('item');
    if (k) document.getElementById(`line-${k}`)?.scrollIntoView({ block: 'center' });
  }, [params]);

  if (!project.lines.length) {
    return (
      <>
        <AppNav />
        <main className="page"><div className="page-head"><Title>BOQ</Title></div><p className="body">No quantities yet. <Link to={`/projects/${p.id}/drawings`}>Upload a drawing</Link>.</p></main>
      </>
    );
  }

  const trades = [...new Set(project.lines.map((l) => l.trade))];
  return (
    <>
      <AppNav right={<a className="cta" href={`/api/projects/${p.id}/boq.xlsx`} style={{ textDecoration: 'none' }}>Export Excel</a>} />
      <main className="page">
        <div className="page-head"><Title>BOQ</Title><a className="back" href={`/api/projects/${p.id}/boq.csv`}>CSV</a></div>

        <section className="stack-1 section">
          <div className="figure tnum">{inr(t.total)}</div>
          <p className="note tnum">{rupees(t.subtotal)} plus GST {t.gstPct}% {rupees(t.gst)}</p>
          <p className="note">
            {p.library ? `${p.library.name}, ${p.library.edition}` : 'No rate library'} · cost index {p.costIndex}{p.locationFactor !== 1 ? ` · location ×${p.locationFactor}` : ''} · {p.rulesVersion}
            {' · '}{p.verifiedBy ? `verified by ${p.verifiedBy}` : 'not verified'}
          </p>
          {p.library?.isSample && <p className="note" style={{ color: 'var(--signal)' }}>Sample rates, not a published schedule. <Link to={`/projects/${p.id}/setup`}>Choose your DSR or SOR</Link>.</p>}
        </section>

        <div className="dv section" role="table" aria-label="Bill of quantities">
          <div className="dv-row head" role="row" style={{ gridTemplateColumns: COLS }}>
            <span role="columnheader">Code</span><span role="columnheader">Description</span><span role="columnheader">Unit</span>
            <span role="columnheader" className="num">Qty</span><span role="columnheader" className="num">Rate ₹</span>
            <span role="columnheader" className="num">Amount ₹</span><span role="columnheader"><span className="sr-only">Rate confirmed</span></span>
          </div>
          {trades.map((trade) => (
            <div key={trade} role="rowgroup">
              <div className="dv-group">
                <span className="label" style={{ color: 'var(--ink)' }}>{trade}</span>
                <span className="spacer" />
                <span className="tnum muted">{rupees(t.byTrade.find((x) => x.trade === trade)?.amount ?? 0)}</span>
              </div>
              {project.lines.filter((l) => l.trade === trade).map((l) => (
                <div key={l.key} id={`line-${l.key}`}>
                  <div role="row" className={`dv-row click ${open === l.key ? 'open' : ''}`} style={{ gridTemplateColumns: COLS }} onClick={() => setOpen(open === l.key ? null : l.key)}
                    tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') setOpen(open === l.key ? null : l.key); }} aria-expanded={open === l.key}>
                    <span role="cell" className="key small">{l.manualRate !== null ? 'Market' : l.rateItem?.code ?? '—'}</span>
                    <span role="cell" className="clamp">{l.description}{l.estimated && <span className="muted"> (estimated)</span>}</span>
                    <span role="cell" className="muted">{UNIT[l.unit]}</span>
                    <span role="cell" className="num">{qty(l.qty)}</span>
                    <span role="cell" className="num">{l.rate === null ? '—' : rupees(l.rate)}</span>
                    <span role="cell" className="num" style={{ color: 'var(--ink)' }}>{rupees(l.amount)}</span>
                    <span role="cell" title={l.confirmed ? `Rate confirmed by ${l.confirmedBy}` : 'Rate not confirmed'}>
                      {l.confirmed ? <Icon name="tick" size={14} color="var(--status-good)" stroke={2.2} /> : <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 9999, border: '1.5px solid var(--text-faint)' }} />}
                    </span>
                  </div>
                  {open === l.key && <LineDetail line={l} rows={project.rows.filter((r) => r.item === l.key)} pid={p.id} onChanged={reload} />}
                </div>
              ))}
            </div>
          ))}
        </div>
      </main>
    </>
  );
}

function LineDetail({ line, rows, pid, onChanged }: { line: BoqLine; rows: MeasurementRow[]; pid: number; onChanged: () => Promise<void> }) {
  const [market, setMarket] = useState('');
  const { busy, error, run } = useAction();
  const choose = (b: object, key: string) => run(key, async () => { await api.chooseRate(pid, line.key, b); await onChanged(); });
  const unconfirmedTop = !line.confirmed && line.rateItem;
  return (
    <div className="dv-detail stack-3">
      <div>
        <div className="label" style={{ marginBottom: 8 }}>Rate</div>
        {line.candidates.length === 0 && <p className="note">Nothing in this library matches. Enter a market rate.</p>}
        {line.candidates.map((c) => {
          const chosen = line.confirmed && line.rateItem?.id === c.id;
          return (
            <div key={c.id} className="dv-row" style={{ gridTemplateColumns: '72px minmax(0,1fr) 48px 100px 110px', padding: '8px 0' }}>
              <span className="key small">{c.code}</span>
              <span className="small">{c.description}<span className="muted"> · {Math.round(c.score * 100)}% match{c.learned ? ', chosen before' : ''}</span></span>
              <span className="muted small">{c.unit}</span>
              <span className="num small">{rupees(c.rate)}</span>
              <span style={{ textAlign: 'right' }}>
                {chosen ? <span className="status small"><Icon name="tick" size={14} color="var(--status-good)" stroke={2.2} />In use</span>
                  : <button className="btn sm" disabled={!!busy} onClick={() => choose({ rateItemId: c.id }, `c${c.id}`)}>{busy === `c${c.id}` ? 'Saving…' : unconfirmedTop && line.rateItem?.id === c.id ? 'Confirm' : 'Use'}</button>}
              </span>
            </div>
          );
        })}
        <form className="row" style={{ marginTop: 12 }} onSubmit={(e) => { e.preventDefault(); choose({ manualRate: Number(market), note: 'Market rate' }, 'm'); }}>
          <label className="row small" style={{ gap: 8 }}>
            <span className="muted">Market rate ₹ per {UNIT[line.unit]}</span>
            <input className="input sm num" style={{ width: 110 }} value={market} placeholder={line.manualRate ? String(line.manualRate) : ''} onChange={(e) => setMarket(e.target.value.replace(/[^\d.]/g, ''))} />
          </label>
          <button className="btn sm" disabled={!market || !!busy}>{busy === 'm' ? 'Saving…' : 'Use market rate'}</button>
        </form>
        {line.manualRate !== null && <p className="note" style={{ marginTop: 8 }}>Using a market rate of {rupees(line.manualRate)}, entered by {line.confirmedBy}. Market rates skip the cost index.</p>}
        {error && <p className="error">{error}</p>}
      </div>
      <div>
        <div className="label" style={{ marginBottom: 8 }}>Measurement</div>
        <div role="table" aria-label="Measurement rows">
          <div className="dv-row head" style={{ gridTemplateColumns: '150px minmax(0,1fr) 40px 70px 70px 70px 90px' }}>
            <span>Drawing ref</span><span>Description</span><span className="num">N</span><span className="num">L</span><span className="num">B</span><span className="num">D</span><span className="num">Qty</span>
          </div>
          {rows.map((r, i) => (
            <div key={i} className="dv-row small" style={{ gridTemplateColumns: '150px minmax(0,1fr) 40px 70px 70px 70px 90px', padding: '6px 0', color: r.deduction ? 'var(--text-muted)' : undefined }}>
              <span>{r.elementId ? <Link to={`/projects/${pid}/review?el=${encodeURIComponent(r.elementId)}`}>{r.ref}</Link> : r.ref}</span>
              <span>{r.description}</span>
              <span className="num">{r.n}</span><span className="num">{m3(r.l)}</span><span className="num">{m3(r.b)}</span><span className="num">{m3(r.d)}</span>
              <span className="num">{r.deduction ? '−' : ''}{qty(Math.abs(r.qty))}</span>
            </div>
          ))}
          <div className="dv-row small" style={{ gridTemplateColumns: 'minmax(0,1fr) 90px', borderBottom: 0 }}>
            <span className="muted">Total, {rows.length} rows</span><span className="num" style={{ color: 'var(--ink)' }}>{qty(line.qty)} {UNIT[line.unit]}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
