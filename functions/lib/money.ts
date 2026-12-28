// Money in whole minor units (cents, yen, fils). Records keep major units, as Swell does; every calculation runs here in
// integers, so parts always add up to their total.

// As Stripe counts them: https://docs.stripe.com/currencies. UGX and ISK have no decimals but are sent to Stripe as if
// they had two, so they stay out of ZERO.
const ZERO = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const THREE = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND']);

export const decimalsOf = (currency: string): number => {
  const c = String(currency || 'USD').toUpperCase();
  return ZERO.has(c) ? 0 : THREE.has(c) ? 3 : 2;
};

export function toMinor(amount: unknown, currency: string): number {
  const n = typeof amount === 'number' && Number.isFinite(amount) ? amount : 0;
  // through a fixed string: 1.005 * 100 is 100.49999999999999
  const minor = Math.round(Number(`${n.toFixed(6)}e${decimalsOf(currency)}`));
  return minor === 0 ? 0 : minor; // never -0
}

export const fromMinor = (minor: number, currency: string): number => {
  const d = decimalsOf(currency);
  return Number((minor / 10 ** d).toFixed(d));
};

// Splits a whole amount by weights, by largest remainder: the parts add up to the amount exactly. Without any weight the
// first part takes it all.
export function allocate(total: number, weights: readonly number[]): number[] {
  if (!weights.length) return [];
  const w = weights.map((x) => (Number.isFinite(x) && x > 0 ? x : 0));
  const sum = w.reduce((a, b) => a + b, 0);
  if (total === 0) return w.map(() => 0);
  if (sum === 0) return w.map((_, i) => (i === 0 ? total : 0));
  const sign = total < 0 ? -1 : 1;
  const whole = Math.abs(total);
  const exact = w.map((x) => (whole * x) / sum);
  const parts = exact.map(Math.floor);
  let left = whole - parts.reduce((a, b) => a + b, 0);
  const order = exact.map((x, i) => ({ i, rest: x - Math.floor(x), w: w[i]! })).sort((a, b) => b.rest - a.rest || b.w - a.w || a.i - b.i);
  for (let k = 0; left > 0; k = (k + 1) % order.length) {
    if (w[order[k]!.i]! > 0) {
      parts[order[k]!.i]! += 1;
      left -= 1;
    }
  }
  return parts.map((p) => (p === 0 ? 0 : p * sign));
}

// A share of an amount, rounded half away from zero: percent of 0–100
export const percentOf = (amount: number, percent: number): number => {
  const v = (Math.abs(amount) * percent) / 100;
  const r = Math.round(Number(v.toFixed(6)));
  return r === 0 ? 0 : amount < 0 ? -r : r;
};

// amount × part / whole, rounded, exact at both ends (part 0 → 0, part = whole → amount)
export const portion = (amount: number, part: number, whole: number): number => {
  if (whole === 0 || part <= 0) return 0;
  if (part >= whole) return amount;
  const r = Math.round((Math.abs(amount) * part) / whole);
  return r === 0 ? 0 : amount < 0 ? -r : r;
};

export function formatMoney(amount: number, currency: string, locale = 'en-US'): string {
  const d = decimalsOf(currency);
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(d)}`;
  }
}
