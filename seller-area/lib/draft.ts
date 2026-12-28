// A listing while it's being edited: what's typed, as typed
import type { Listing, Photo } from '../types';
import { digits, num, plain, plainNumber } from './format';

export interface Shot extends Partial<Photo> { key: string; caption: string; preview?: string; state: 'ready' | 'sending' | 'failed'; problem?: string; source?: File }
export interface Version { id: string | null; price: string; sku: string; stock: string; active: boolean; was: number | null }
export interface Draft {
  name: string; description: string; department_id: string | null; images: Shot[]; options: { key: string; name: string; values: string[] }[];
  weight: string; price: string; sale_price: string; sku: string; stock: string; counted: boolean; was: number | null; versions: Record<string, Version>;
}
let n = 0;
export const newKey = () => `k${++n}`;
// the choices in what's typed or pasted, as the server keeps them
export const choicesIn = (text: string) => text.split(/[,\n;]+/).map((v) => v.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80)).filter(Boolean);
export const versionKey = (values: readonly string[]) => values.map((v) => v.trim().toLowerCase()).join(' / ');
export const MOST = 100;
// how many versions these options make, counted without making them
export const howMany = (options: readonly { values: string[] }[]) => { const used = options.filter((o) => o.values.length); return used.length ? used.reduce((n, o) => n * o.values.length, 1) : 0; };
export const combos = (options: readonly { values: string[] }[]): string[][] => options.filter((o) => o.values.length).reduce<string[][]>((all, o) => all.flatMap((c) => o.values.map((v) => [...c, v])), [[]]).filter((c) => c.length);
export const BLANK: Version = { id: null, price: '', sku: '', stock: '', active: true, was: null };

// `was`: the draft on screen, when the listing is read again. Its fields keep their keys, and with them the focus, and a
// space just typed at the end of a word stays.
export function draftOf(l: Listing | null, was?: Draft): Draft {
  if (!l) return { name: '', description: '', department_id: null, images: [], options: [], weight: '', price: '', sale_price: '', sku: '', stock: '', counted: true, was: null, versions: {} };
  const text = (now: string, old?: string) => (old !== undefined && old.trim() === now ? old : now);
  // a draft with none may be one whose number is still to come
  const stock = (n: number | null, old?: string) => (n === null ? '' : n === 0 && l.status === 'draft' ? old ?? '' : String(n));
  return {
    name: text(l.name ?? '', was?.name), description: text(l.description ?? '', was?.description), department_id: l.department_id,
    images: l.images.map((i) => ({ ...i, key: was?.images.find((x) => x.id === i.id)?.key ?? i.id, state: 'ready' })), options: l.options.map((o, i) => ({ key: was?.options[i]?.key ?? newKey(), name: o.name, values: o.values })),
    weight: plainNumber(l.weight), price: plain(l.price, l.currency), sale_price: plain(l.sale_price, l.currency), sku: l.sku ?? '', stock: stock(l.stock, was?.stock), counted: l.variant_rows.length ? l.variant_rows.some((v) => v.stock !== null) : l.stock !== null, was: l.live?.options.length && !l.options.length ? null : l.stock,
    versions: Object.fromEntries(l.variant_rows.map((v) => [v.key, { id: v.id, price: plain(v.price, l.currency), sku: v.sku, stock: stock(v.stock, was?.versions[v.key]?.stock), active: v.active, was: v.stock }])),
  };
}

// The versions the options make now. One that's new starts from the version it grew out of: adding Color to a Size keeps
// each size's price.
export function versionsOf(d: Draft): { key: string; values: string[]; v: Version }[] {
  if (howMany(d.options) > MOST) return [];
  return combos(d.options).map((values) => {
    const key = versionKey(values);
    const has = d.versions[key];
    if (has) return { key, values, v: has };
    const low = values.map((x) => x.trim().toLowerCase());
    const from = Object.entries(d.versions).filter(([k]) => k.split(' / ').every((x) => low.includes(x))).sort((a, b) => b[0].length - a[0].length)[0];
    return { key, values, v: { ...BLANK, price: from?.[1].price ?? '' } };
  });
}

export function bodyOf(d: Draft, submit: boolean) {
  const versions = versionsOf(d);
  return {
    submit, name: d.name, description: d.description, department_id: d.department_id, images: d.images.filter((i) => i.state === 'ready' && i.id).map((i) => ({ id: i.id, caption: i.caption })),
    options: d.options.map((o) => ({ name: o.name, values: o.values })), weight: digits(d.weight), price: digits(d.price), sale_price: digits(d.sale_price), sku: d.sku, counted: d.counted, stock: d.counted && !howMany(d.options) ? digits(d.stock) : null, was: d.was,
    variants: versions.map(({ key, v }) => ({ id: v.id, key, price: digits(v.price), sku: v.sku, stock: d.counted ? digits(v.stock) : null, was: v.was, active: v.active })),
  };
}
type Body = ReturnType<typeof bodyOf>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
// Of a listing that exists, only what was changed here is sent: the rest may have changed elsewhere since it was read, and
// the server fills it in. (A stock always goes with what it `was`, so it's safe to send.)
const ALWAYS = ['submit', 'stock', 'was', 'variants', 'id', 'key'];
export function changesIn(d: Draft, from: Draft, submit: boolean): Partial<Body> {
  const [now, old] = [bodyOf(d, submit), bodyOf(from, submit)];
  const only = <T extends object>(a: T, b: T | undefined): T => Object.fromEntries(Object.entries(a).filter(([k, v]) => ALWAYS.includes(k) || !b || !same(v, b[k as keyof T]))) as T;
  return { ...only(now, old), variants: now.variants.map((v) => only(v, old.variants.find((x) => x.key === v.key))) };
}
// The listing has changed elsewhere (`now`) while it was typed in: what wasn't touched since `from` is taken over. A stock
// that was touched keeps what it `was`, so that what sold meanwhile isn't put back.
export function catchUp(d: Draft, from: Draft, now: Draft): Draft {
  const take = <T extends { stock: string; was: number | null }>(a: T, b: T, c: T): T => ({
    ...(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, same(v, b[k as keyof T]) ? c[k as keyof T] : v])) as T), was: a.stock === b.stock ? c.was : a.was,
  });
  const versions = Object.fromEntries(Object.entries({ ...now.versions, ...d.versions }).map(([k, v]) => [k, from.versions[k] && now.versions[k] ? take(v, from.versions[k], now.versions[k]) : v]));
  return { ...take(d, from, now), versions };
}
// what the store looks at again when it changes; price, stock and SKU never wait
const words = (d: Draft) => JSON.stringify([d.name.trim(), d.description.trim(), d.department_id, d.images.map((i) => [i.id ?? i.key, i.caption.trim()]), d.options.map((o) => [o.name.trim(), o.values]), d.weight.trim()]);
export const wordsChanged = (a: Draft, b: Draft) => words(a) !== words(b);
export const changed = (a: Draft, b: Draft) => wordsChanged(a, b) || JSON.stringify(bodyOf(a, false)) !== JSON.stringify(bodyOf(b, false));

// The server adds the difference between a stock and what it `was`, so that has to be the last one it knows of.
// `d` once `sent` is saved: from the stock just sent, or the same change would be added twice
export function afterSave(d: Draft, sent: Draft): Draft {
  const body = bodyOf(sent, false);
  const stocks = new Map(body.variants.map((v) => [v.key, num(v.stock ?? '')]));
  return { ...d, was: num(body.stock ?? ''), versions: Object.fromEntries(Object.entries(d.versions).map(([k, v]) => [k, { ...v, was: stocks.get(k) ?? null }])) };
}
// `d` after a save that may have stopped half-way, with the listing as it is now: from the stock there is. What was typed
// (it differs from `from`) stays, and so does the stock of a version that wasn't there yet.
export function afterTrouble(d: Draft, from: Draft, l: Listing): Draft {
  const now = draftOf(l);
  type Count = Pick<Version, 'stock' | 'was'> & { id?: string | null };
  const count = (typed: Count, old?: Count, is?: Count) => ({ stock: is && old && old.id === is.id && old.was !== null && is.was !== null && typed.stock === old.stock ? is.stock : typed.stock, was: is?.was ?? null });
  return { ...d, ...count(d, from, now), versions: Object.fromEntries(Object.entries(d.versions).map(([k, v]) => [k, { ...v, ...count(v, from.versions[k], now.versions[k]) }])) };
}
// `was` after a save of `sent` that may have got through: a field that was sent has the value the listing has now, so a word
// put back as it was is sent too. Of the versions and the price that goes with them, anything may be missing.
export function perhapsSaved(was: Draft, sent: Draft, l: Listing): Draft {
  const now = draftOf(l);
  const fields = Object.fromEntries(Object.entries(was).map(([k, v]) => [k, same(v, sent[k as keyof Draft]) ? v : now[k as keyof Draft]])) as unknown as Draft;
  return { ...fields, price: now.price, stock: now.stock, was: now.was, versions: now.versions };
}
