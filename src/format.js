// Shared display formatting. Kept in one place so the calculator and the
// action-plan text can never disagree about how a number is written.
//
// Every formatter guards against non-finite input. Divisions by an income of
// zero, an FI date that never arrives and a corrupted share link all produce
// Infinity or NaN legitimately, and a page reading "DSTI NaN%" is worse than
// one reading "—". The guard lives here rather than at each call site because
// there are dozens of call sites and only one of these.

const GUARD = '—';

// Above 2^46 euros adjacent floating-point values are more than a cent apart.
export const MAX_AMOUNT = 2 ** 46 - 1;

// For text inserted into HTML/SVG markup or quoted HTML attributes only.
// Keep stored data unescaped; never use this for JavaScript, CSS, or URLs.
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

export const eur = (n) => (Number.isFinite(n)
  ? '€' + Math.round(n).toLocaleString('en-IE')
  : GUARD);

export const pct = (n) => (Number.isFinite(n) ? (n * 100).toFixed(0) + '%' : GUARD);

export const pct1 = (n) => (Number.isFinite(n) ? +(n * 100).toFixed(2) + '%' : GUARD);

// A small breach can round to the limit itself. Keep the comparison visible.
export const mortgageRatio = (ratio, limit, withinLimit) =>
  !withinLimit && pct1(ratio) === pct1(limit) ? 'Over ' + pct1(limit) : pct1(ratio);

export const fundingGap = amount => {
  if (!Number.isFinite(amount) || amount >= 1) return eur(amount);
  return amount < .005 ? 'less than €0.01' : '€' + amount.toFixed(2);
};
