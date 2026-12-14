// Indian formats: ₹0.8 Cr, ₹42 L; dates as Tuesday, 1 December 2026; times as 18:00.
const inrFull = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const qtyFmt = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function inr(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${trim(n / 1e7)} Cr`;
  if (a >= 1e5) return `₹${trim(n / 1e5)} L`;
  return `₹${inrFull.format(n)}`;
}
const trim = (x: number) => (Math.round(x * 100) / 100).toString();
export const rupees = (n: number) => `₹${inrFull.format(n)}`;
export const num = (n: number) => inrFull.format(n);
export const qty = (n: number) => qtyFmt.format(n);
export const m3 = (n: number | null) => (n === null ? '' : n.toFixed(3));

export function date(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
export function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
export const UNIT: Record<string, string> = { cum: 'm³', sqm: 'm²', rm: 'm', kg: 'kg', each: 'no.' };
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
