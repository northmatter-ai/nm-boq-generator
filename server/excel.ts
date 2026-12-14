// Excel output with live formulas, so a QS can audit every cell:
// quantity = N × L × B × D (negated for deductions), BOQ qty = SUMIF of its rows, amount = qty × rate.
import { createRequire } from 'node:module';
import type { compute } from './services.ts';

const ExcelJS = createRequire(import.meta.url)('exceljs') as typeof import('exceljs');
type Computed = Awaited<ReturnType<typeof compute>>;

const INK = 'FF182653', MUTED = 'FF465175', LINE = 'FFE3E7EF';
const head = { font: { name: 'Calibri', bold: true, size: 10, color: { argb: MUTED } } };

export async function workbook(c: Computed): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'NorthMatter BOQ';
  wb.created = new Date();
  const p = c.project;

  // ---- Abstract
  const ab = wb.addWorksheet('Abstract', { views: [{ showGridLines: false }] });
  ab.columns = [{ width: 30 }, { width: 22 }, { width: 50 }];
  ab.getCell('A1').value = p.name;
  ab.getCell('A1').font = { size: 18, color: { argb: INK } };
  const info: [string, string | number][] = [
    ['Location', p.location || '—'],
    ['Rate source', p.library ? `${p.library.name}, ${p.library.edition}` : 'None selected'],
    ['Cost index', p.costIndex],
    ['Location factor', p.locationFactor],
    ['Measurement rules', p.rulesVersion],
    ['Verified by', p.verifiedBy ? `${p.verifiedBy}, ${new Date(p.verifiedAt!).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Not verified'],
  ];
  info.forEach(([k, v], i) => { ab.getCell(`A${3 + i}`).value = k; ab.getCell(`A${3 + i}`).font = head.font; ab.getCell(`B${3 + i}`).value = v; });
  const factorRow = 3 + info.length;
  ab.getCell(`A${factorRow}`).value = 'Rate factor (index × location)';
  ab.getCell(`A${factorRow}`).font = head.font;
  ab.getCell(`B${factorRow}`).value = { formula: 'B5/100*B6', result: (p.costIndex / 100) * p.locationFactor };
  if (p.library?.isSample) {
    ab.getCell(`C4`).value = 'Sample rates for testing, not a published schedule';
    ab.getCell(`C4`).font = { italic: true, color: { argb: 'FFB8541A' } };
  }

  const t0 = factorRow + 2;
  ab.getCell(`A${t0}`).value = 'TRADE';
  ab.getCell(`B${t0}`).value = 'AMOUNT (₹)';
  [ab.getCell(`A${t0}`), ab.getCell(`B${t0}`)].forEach((cell) => { cell.font = head.font; cell.border = { bottom: { style: 'thin', color: { argb: INK } } }; });
  c.totals.byTrade.forEach((t, i) => {
    const r = t0 + 1 + i;
    ab.getCell(`A${r}`).value = t.trade;
    ab.getCell(`B${r}`).value = { formula: `SUMIF(BOQ!B:B,A${r},BOQ!I:I)`, result: t.amount };
    ab.getCell(`B${r}`).numFmt = '#,##,##0';
  });
  const sRow = t0 + 1 + c.totals.byTrade.length;
  const set = (r: number, label: string, formula: string, result: number, bold = false) => {
    ab.getCell(`A${r}`).value = label;
    ab.getCell(`B${r}`).value = { formula, result };
    ab.getCell(`B${r}`).numFmt = '#,##,##0';
    if (bold) { ab.getCell(`A${r}`).font = { bold: true }; ab.getCell(`B${r}`).font = { bold: true }; }
  };
  ab.getCell(`A${sRow}`).border = { top: { style: 'thin', color: { argb: LINE } } };
  set(sRow, 'Subtotal', `SUM(B${t0 + 1}:B${sRow - 1})`, c.totals.subtotal);
  ab.getCell(`A${sRow + 1}`).value = 'GST %';
  ab.getCell(`B${sRow + 1}`).value = c.totals.gstPct;
  set(sRow + 2, 'GST', `ROUND(B${sRow}*B${sRow + 1}/100,0)`, c.totals.gst);
  set(sRow + 3, 'Total', `B${sRow}+B${sRow + 2}`, c.totals.total, true);

  // ---- BOQ
  const bq = wb.addWorksheet('BOQ', { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
  bq.columns = [
    { header: 'ITEM', key: 'key', width: 10 }, { header: 'TRADE', key: 'trade', width: 16 }, { header: 'CODE', key: 'code', width: 12 },
    { header: 'DESCRIPTION', key: 'desc', width: 70 }, { header: 'UNIT', key: 'unit', width: 7 }, { header: 'QTY', key: 'qty', width: 12 },
    { header: 'BASE RATE (₹)', key: 'base', width: 14 }, { header: 'RATE (₹)', key: 'rate', width: 12 }, { header: 'AMOUNT (₹)', key: 'amount', width: 16 },
  ];
  styleHeader(bq);
  c.lines.forEach((l, i) => {
    const r = i + 2;
    const code = l.manualRate !== null ? 'Market rate' : l.rateItem?.code ?? '—';
    bq.addRow({ key: l.key, trade: l.trade, code, desc: l.description + (l.confirmed ? '' : ' [rate not confirmed]'), unit: l.unit });
    bq.getCell(`F${r}`).value = { formula: `ROUND(SUMIF(Measurement!A:A,A${r},Measurement!I:I),3)`, result: l.qty };
    bq.getCell(`G${r}`).value = l.baseRate ?? 0;
    bq.getCell(`H${r}`).value = l.manualRate !== null
      ? { formula: `G${r}`, result: l.rate ?? 0 }
      : { formula: `ROUND(G${r}*Abstract!$B$${factorRow},2)`, result: l.rate ?? 0 };
    bq.getCell(`I${r}`).value = { formula: `ROUND(F${r}*H${r},0)`, result: l.amount };
    bq.getCell(`D${r}`).alignment = { wrapText: true, vertical: 'top' };
    for (const col of ['F']) bq.getCell(`${col}${r}`).numFmt = '#,##0.000';
    for (const col of ['G', 'H']) bq.getCell(`${col}${r}`).numFmt = '#,##,##0.00';
    bq.getCell(`I${r}`).numFmt = '#,##,##0';
    rowLine(bq, r, 9);
  });

  // ---- Measurement
  const ms = wb.addWorksheet('Measurement', { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
  ms.columns = [
    { header: 'ITEM', key: 'item', width: 10 }, { header: 'DRAWING REF', key: 'ref', width: 22 }, { header: 'DESCRIPTION', key: 'desc', width: 52 },
    { header: 'N', key: 'n', width: 6 }, { header: 'L (m)', key: 'l', width: 10 }, { header: 'B (m)', key: 'b', width: 10 },
    { header: 'D (m)', key: 'd', width: 10 }, { header: 'DEDUCT', key: 'ded', width: 9 }, { header: 'QTY', key: 'qty', width: 12 },
  ];
  styleHeader(ms);
  c.rows.forEach((row, i) => {
    const r = i + 2;
    ms.addRow({ item: row.item, ref: row.ref, desc: row.description, n: row.n, l: row.l ?? undefined, b: row.b ?? undefined, d: row.d ?? undefined, ded: row.deduction ? 'Yes' : '' });
    ms.getCell(`I${r}`).value = { formula: `IF(H${r}="Yes",-1,1)*PRODUCT(D${r}:G${r})`, result: row.qty };
    for (const col of ['E', 'F', 'G', 'I']) ms.getCell(`${col}${r}`).numFmt = '0.000';
    if (row.deduction) ms.getRow(r).font = { color: { argb: MUTED } };
    rowLine(ms, r, 9);
  });

  // ---- Assumptions
  const as = wb.addWorksheet('Assumptions', { views: [{ showGridLines: false }] });
  as.columns = [{ header: 'ASSUMPTION', key: 'label', width: 40 }, { header: 'VALUE', key: 'value', width: 12 }, { header: 'UNIT', key: 'unit', width: 8 }, { header: 'WHY', key: 'reason', width: 40 }, { header: 'STATUS', key: 'status', width: 30 }];
  styleHeader(as);
  c.assumptions.forEach((a, i) => {
    as.addRow({ label: a.label, value: a.value, unit: a.unit, reason: a.reason, status: a.resolvedBy ? `Confirmed by ${a.resolvedBy}` : 'Assumed, not confirmed' });
    rowLine(as, i + 2, 5);
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

function styleHeader(ws: import('exceljs').Worksheet) {
  const r = ws.getRow(1);
  r.font = head.font;
  r.eachCell((cell) => { cell.border = { bottom: { style: 'thin', color: { argb: INK } } }; });
}
function rowLine(ws: import('exceljs').Worksheet, r: number, cols: number) {
  for (let c = 1; c <= cols; c++) ws.getRow(r).getCell(c).border = { bottom: { style: 'hair', color: { argb: LINE } } };
}

export function boqCsv(c: Computed): string {
  const esc = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [['item', 'trade', 'code', 'description', 'unit', 'quantity', 'rate', 'amount', 'rate_confirmed'].join(',')];
  for (const l of c.lines) lines.push([l.key, l.trade, l.manualRate !== null ? 'MARKET' : l.rateItem?.code ?? '', l.description, l.unit, l.qty, l.rate ?? '', l.amount, l.confirmed ? 'yes' : 'no'].map(esc).join(','));
  return lines.join('\n') + '\n';
}
