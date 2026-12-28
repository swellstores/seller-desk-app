// Money, dates and counts, in the store's locale
let locale = 'en-US';
let currency = 'USD';
const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();
const keep = <T extends Intl.NumberFormat | Intl.DateTimeFormat>(key: string, make: () => T): T => {
  const has = cache.get(key) as T | undefined;
  if (has) return has;
  const made = make();
  cache.set(key, made);
  return made;
};

export function useLocale(l: string | undefined, c: string) {
  try {
    if (l) new Intl.NumberFormat(l);
    locale = l || locale;
  } catch { /* the store's locale isn't one the browser knows */ }
  currency = c || currency;
  cache.clear();
}

export const money = (n: number, c: string | null = currency) => keep(`m${c}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency: c || currency })).format(n || 0).replace('-', '−');
// for an axis or a tight place: $1.2K
export const shortMoney = (n: number, c: string | null = currency) => keep(`s${c}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency: c || currency, notation: 'compact', maximumFractionDigits: 1 })).format(n || 0);
export const count = (n: number) => keep('n', () => new Intl.NumberFormat(locale)).format(n);
export const symbol = (c: string | null = currency) => keep(`m${c}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency: c || currency })).formatToParts(0).find((p) => p.type === 'currency')?.value ?? '';
export const decimals = (c: string | null = currency) => keep(`m${c}`, () => new Intl.NumberFormat(locale, { style: 'currency', currency: c || currency })).resolvedOptions().maximumFractionDigits ?? 2;
// The mark before the cents where the store is: 25.50 or 25,50
export const point = () => (keep('p', () => new Intl.NumberFormat(locale)).formatToParts(1.5).find((p) => p.type === 'decimal')?.value === ',' ? ',' : '.');
// as a form shows it: 25.50, 1200
export const plain = (n: number | null | undefined, c: string | null = currency) => (typeof n === 'number' ? (Number.isInteger(n) ? String(n) : n.toFixed(decimals(c)).replace('.', point())) : '');
export const plainNumber = (n: number | null | undefined) => (typeof n === 'number' ? String(Number(n.toFixed(4))).replace('.', point()) : '');

// A number as people type it, the way a computer writes it: 1,234.50 and 1.234,50 are both 1234.5. A lone mark is the
// one before the cents, unless it isn't the store's own (`mark`) and three digits follow. What isn't a number stays as
// it is, for the server to refuse.
export function digits(v: string, mark = point()): string {
  const t = v.replace(/[\s'’]/g, '');
  const marks = t.replace(/\d/g, '');
  const last = marks.at(-1);
  if (!/^(?=.*\d)[\d.,]+$/.test(t)) return v.trim();
  const thousands = !last || (marks.length > 1 ? marks === last.repeat(marks.length) : last !== mark && /^[1-9]\d{0,2}.\d{3}$/.test(t));
  const at = thousands ? t.length : t.lastIndexOf(last);
  const whole = t.slice(0, at);
  if (/[.,]/.test(whole) && !/^\d{1,3}([.,])\d{2,3}(\1\d{2,3})*$/.test(whole)) return v.trim();
  return String(Number(`${whole.replace(/[.,]/g, '')}.${t.slice(at + 1)}0`));
}
export const num = (v: string): number | null => { const n = digits(v); return /^\d+(\.\d+)?$/.test(n) ? Number(n) : null; };

export const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

// A day that is a day everywhere (ship by, back on) is read in UTC, as the server wrote it; a moment in the seller's own time
export function day(v: string | null | undefined, opts: { utc?: boolean; weekday?: boolean; long?: boolean } = {}): string {
  const d = v ? new Date(v) : null;
  if (!d || Number.isNaN(+d)) return '';
  const timeZone = opts.utc ? 'UTC' : undefined;
  const year = (x: Date) => keep(`y${timeZone}`, () => new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone })).format(x);
  const withYear = year(d) !== year(new Date());
  return keep(`d${timeZone}${opts.weekday}${opts.long}${withYear}`, () => new Intl.DateTimeFormat(locale, { month: opts.long ? 'long' : 'short', day: 'numeric', ...(opts.weekday ? { weekday: 'long' as const } : {}), ...(withYear ? { year: 'numeric' as const } : {}), timeZone })).format(d);
}
// a payment's day: today, tomorrow, Monday, January 4
export function soon(v: string): string {
  const d = new Date(v);
  const now = new Date();
  const n = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
  return n <= 0 ? 'today' : n === 1 ? 'tomorrow' : day(v, { weekday: true });
}
export const time = (v: string) => keep('t', () => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })).format(new Date(v));

// Days from the seller's today to a calendar day
export function daysUntil(v: string, now = new Date()): number {
  const d = new Date(v);
  return Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}
export function shipBy(v: string | null, late: boolean): string {
  if (!v) return '';
  const n = daysUntil(v);
  if (late) return n === 0 ? 'Was due today' : n === -1 ? 'Was due yesterday' : `Was due ${day(v, { utc: true })}`;
  // it isn't late until the day has ended everywhere, which can be tomorrow for the seller
  return n <= 0 ? 'Ship today' : n === 1 ? 'Ship by tomorrow' : `Ship by ${day(v, { utc: true })}`;
}
// "5 minutes ago", "yesterday", then the date
export function ago(v: string): string {
  const s = (Date.now() - Date.parse(v)) / 1000;
  const rel = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (s < 60) return 'just now';
  if (s < 3600) return rel.format(-Math.floor(s / 60), 'minute');
  if (s < 86_400) return rel.format(-Math.floor(s / 3600), 'hour');
  if (s < 6 * 86_400) return rel.format(-Math.floor(s / 86_400), 'day');
  return day(v);
}
export const countryName = (code: string | undefined) => {
  if (!code || !/^[A-Z]{2}$/.test(code)) return code ?? '';
  try { return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code; } catch { return code; }
};
export const percent = (n: number) => `${Number(n.toFixed(2))}%`;

// The store by its name. A store that hasn't saved one yet is "the store".
export const theStore = (me: { store: { name: string } }) => me.store.name || 'the store';
export const TheStore = (me: { store: { name: string } }) => me.store.name || 'The store';
export const sellOn = (me?: { store: { name: string } }) => (me?.store.name ? `Sell on ${me.store.name}` : 'Sell with us');
