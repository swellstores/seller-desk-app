// A seller's listings: Swell products of theirs, with where each stands in review ($app.seller_desk.listing_status).
//
// Words and pictures of a listing on sale wait for the store when it reviews changes; price and stock never wait. While
// they wait, shoppers keep seeing the last approved version, and the edits sit in `pending_changes`.
import { fileOf, usableFiles, uploadFrom } from './files';
import { Busy, withLock } from './lock';
import { fromMinor, toMinor } from './money';
import { htmlToText, textToHtml } from './richtext';
import type { AppSettings } from './settings';
import { FORM, isOpen, listingsState, slugify, type Answer } from './sellers';
import type { StoreApi } from './store-api';
import { APP_ID, appOf, countOf, isDuplicate, isObj, isRecordId, LISTING_REVIEWS, mapLimit, multiLine, noTags, num, oneLine, resultsOf, type Obj } from './util';

export type ListingStatus = 'draft' | 'in_review' | 'live' | 'changes_requested' | 'hidden';
export const STATUSES: ListingStatus[] = ['draft', 'in_review', 'live', 'changes_requested', 'hidden'];
const at = `$app.${APP_ID}`;
export const MAX_IMAGES = 12;
const MAX_OPTIONS = 3;
const MAX_VARIANTS = 100;

export interface VariantInput { key: string; price: number | null; sku: string; stock: number | null; was: number | null; active: boolean }
export interface ListingInput {
  name: string;
  description: string; // as the seller typed it
  department_id: string | null;
  images: { id: string; caption: string }[]; // file ids
  options: { name: string; values: string[] }[];
  weight: number | null;
  price: number | null;
  sale_price: number | null;
  sku: string;
  stock: number | null; // null: not counted
  counted: boolean; // the seller wants their stock counted, so a number left out is asked for
  was: number | null; // the stock the seller saw, so what sold meanwhile isn't put back
  variants: VariantInput[];
}

// ---- reading what was sent ----

// Plain digits: whether a comma parts thousands or cents, the seller area works out where it's typed
const amount = (v: unknown): number | null | undefined => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'string' ? (/^(\d+\.?\d*|\.\d+)$/.test(v.trim()) ? Number(v) : undefined) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 10_000_000 ? n : undefined;
};
const whole = (v: unknown): number | null | undefined => {
  const n = amount(v);
  return n === null || n === undefined ? n : Number.isInteger(n) && n <= 1_000_000 ? n : undefined;
};
// the stock a seller was shown: below zero when more were sold than there were
const shown = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : null);
// a name or a choice: Swell's own emails print them as they are
const plainLine = (v: unknown, max: number) => (typeof v === 'string' ? oneLine(noTags(v), max) : '');
const low = (v: unknown) => String(v).trim().toLowerCase();
export const variantKey = (values: readonly string[]) => values.map(low).join(' / ');
export const combinations = (options: readonly { values: string[] }[]): string[][] => options.reduce<string[][]>((all, o) => all.flatMap((c) => o.values.map((v) => [...c, v])), [[]]).filter((c) => c.length);

// The first of each, whatever its capitals. With a Set: a hostile list can be thousands long.
const distinct = (all: readonly string[]) => {
  const had = new Set(['']);
  return all.filter((v) => !had.has(low(v)) && had.add(low(v)));
};

// `room`: how many pictures it may have, more than usual when the store added some itself
export function readListing(body: Obj, currency: string, room = MAX_IMAGES): { input: ListingInput; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const number = (v: unknown, field: string) => {
    const n = amount(v);
    if (n === undefined) errors[field] = 'Enter an amount, like 25 or 25.50.';
    return n ?? null;
  };
  const money = (v: unknown, field: string) => {
    const n = number(v, field);
    return n ? fromMinor(toMinor(n, currency), currency) : n;
  };
  const count = (v: unknown, was: number | null, field: string) => {
    const n = was !== null && String(v) === String(was) ? was : whole(v);
    if (n === undefined) errors[field] = 'Enter a whole number.';
    return n ?? null;
  };
  const options = (Array.isArray(body.options) ? body.options : []).filter(isObj).map((o) => ({
    name: plainLine(o.name, 60), values: distinct((Array.isArray(o.values) ? o.values : []).map((v: unknown) => plainLine(v, 80))),
  })).filter((o) => o.name || o.values.length);
  if (options.length > MAX_OPTIONS) errors.options = `Use up to ${MAX_OPTIONS} options.`;
  else if (options.some((o) => !o.name)) errors.options = 'Name every option, like Size.';
  else if (options.some((o) => !o.values.length)) errors.options = 'Add at least one choice to every option.';
  else if (new Set(options.map((o) => o.name.toLowerCase())).size < options.length) errors.options = 'Two options have the same name.';
  // counted before they're made: three options of 200 choices would be 8 million
  else if (options.reduce((n, o) => n * o.values.length, 1) > MAX_VARIANTS) errors.options = `That makes more than ${MAX_VARIANTS} versions. Split it into two listings.`;
  const known = new Set(errors.options ? [] : combinations(options).map(variantKey));
  const sent: VariantInput[] = (Array.isArray(body.variants) ? body.variants : []).filter(isObj).map((v) => ({
    key: plainLine(v.key, 300).toLowerCase(), price: money(v.price, `variant:${plainLine(v.key, 300)}:price`), sku: oneLine(v.sku, 60), stock: count(v.stock, shown(v.was), `variant:${plainLine(v.key, 300)}:stock`), was: shown(v.was), active: v.active !== false,
  }));
  const variants = [...known].map((key) => sent.find((v) => v.key === key) ?? { key, price: null, sku: '', stock: null, was: null, active: true });
  const input: ListingInput = {
    // the description as it will be read back: "* " for "- " isn't a change the store has to look at
    name: plainLine(body.name, 200), description: htmlToText(textToHtml(multiLine(body.description, 10_000))), department_id: isRecordId(body.department_id) ? body.department_id : null,
    images: (Array.isArray(body.images) ? body.images : []).filter((i): i is Obj => isObj(i) && isRecordId(i.id)).slice(0, room).map((i) => ({ id: i.id, caption: oneLine(i.caption, 200) })),
    options, weight: number(body.weight, 'weight'), price: money(body.price, 'price'), sale_price: money(body.sale_price, 'sale_price'), sku: oneLine(body.sku, 60), stock: count(body.stock, shown(body.was), 'stock'), counted: body.counted === true, was: shown(body.was), variants,
  };
  if (!input.name) errors.name = 'Name the listing.';
  const prices = new Set(variants.length ? variants.map((v) => v.price ?? input.price) : [input.price]);
  if (input.sale_price !== null && [...prices].some((p) => p !== null && input.sale_price! >= p)) errors.sale_price = 'The sale price must be lower than the price.';
  // Swell charges the listing's sale price for every version, whatever its own price
  if (input.sale_price !== null && prices.size > 1) errors.sale_price = 'A sale price works when every version has the same price.';
  return { input, errors };
}

// What a listing needs before shoppers or the store see it
export function missingFor(input: Pick<ListingInput, 'name' | 'description' | 'department_id' | 'images' | 'price'> & { counted?: boolean; stock?: number | null; variants: Pick<VariantInput, 'key' | 'price' | 'stock' | 'active'>[] }): Record<string, string> {
  const errors: Record<string, string> = {};
  const howMany = 'Enter how many you have, or 0.';
  if (!input.name) errors.name = 'Name the listing.';
  const selling = input.variants.filter((v) => v.active);
  if (!input.price && !selling.some((v) => v.price)) errors.price = 'Set a price.';
  else if (!input.price) for (const v of selling) if (!v.price) errors[`variant:${v.key}:price`] = 'Set a price.';
  if (input.variants.length && !selling.length) errors.options = 'Keep at least one version on sale.';
  if (input.counted || selling.some((v) => v.stock !== null)) for (const v of selling) if (v.stock === null) errors[`variant:${v.key}:stock`] = howMany;
  if (input.counted && !input.variants.length && input.stock === null) errors.stock = howMany;
  if (!input.images.length) errors.images = 'Add at least one photo.';
  if (input.description.length < 20) errors.description = 'Describe the item in a sentence or two.';
  if (!input.department_id) errors.department_id = 'Choose a department.';
  return errors;
}

// ---- departments ----

// `rate`: the commission there, when the department or the closest one above it has its own. One that's switched off isn't
// offered, but its rate still counts for those below it, as it does when an order is split.
export async function departments(swell: StoreApi): Promise<{ id: string; name: string; path: string; rate: number | null }[]> {
  const all: Obj[] = [];
  for (let page = 1, more = true; more; page++) {
    const found = resultsOf(await swell.get('/categories', { where: { [`${at}.seller_id`]: { $exists: false } }, limit: 1000, page, sort: 'id asc', fields: 'id,name,active,parent_id,$app' }));
    all.push(...found);
    more = found.length === 1000;
  }
  const rows = all.filter((c) => c.active === true && !appOf(c).seller_id && !appOf(c).sellers_root);
  const by = new Map(rows.map((c) => [String(c.id), c]));
  const every = new Map(all.map((c) => [String(c.id), c]));
  const path = (c: Obj, depth = 0): string => (c.parent_id && by.has(String(c.parent_id)) && depth < 8 ? `${path(by.get(String(c.parent_id))!, depth + 1)} › ${c.name}` : String(c.name));
  const rate = (c: Obj | undefined, depth = 0): number | null => (!c || depth > 8 ? null : typeof appOf(c).commission_rate === 'number' ? appOf(c).commission_rate : rate(every.get(String(c.parent_id)), depth + 1));
  return rows.map((c) => ({ id: String(c.id), name: String(c.name), path: path(c), rate: rate(c) })).sort((a, b) => a.path.localeCompare(b.path));
}

// ---- showing one ----

// SKUs are unique in a Swell store, and two sellers may well use the same one: the store's has the seller's prefix
export const storeSku = (seller: Obj, sku: string) => (sku ? `${seller.sku_prefix}-${sku}` : null);
// one the store gave it itself stays until the seller changes it
const keptSku = (seller: Obj, was: unknown, sku: string) => (was && ownSku(seller, was) === sku ? was : storeSku(seller, sku));
export const ownSku = (seller: Obj, sku: unknown) => (typeof sku === 'string' ? (seller.sku_prefix && sku.startsWith(`${seller.sku_prefix}-`) ? sku.slice(String(seller.sku_prefix).length + 1) : sku) : '');

const imagesOf = (p: Obj) => (Array.isArray(p.images) ? p.images : []).map((i: Obj) => ({ ...fileOf(i), caption: String(i?.caption ?? '') })).filter((i: Obj) => i.id);
const optionsOf = (p: Obj) => (Array.isArray(p.options) ? p.options : []).filter((o: Obj) => o?.variant === true && o.active !== false && Array.isArray(o.values)).map((o: Obj) => ({ name: plainLine(String(o.name), 60), values: o.values.map((v: Obj) => plainLine(String(v.name), 80)) }));
const variantsOf = (p: Obj) => (isObj(p.variants) ? resultsOf(p.variants) : []).filter((v) => v.archived !== true);

// Which of the product's options each of these is: the one it shares the most choices with, then the one of the same name,
// then of the same place. So one that's renamed, moved, or both stays the same option, also when two have swapped names.
type Options = readonly { name: string; values: readonly string[] }[];
function sameOptions(p: Obj | null, options: Options): (Obj | undefined)[] {
  const old: Obj[] = (p && Array.isArray(p.options) ? p.options : []).filter((o: Obj) => o?.variant === true && Array.isArray(o.values));
  const pairs = options.flatMap((o, i) => old.map((x, at) => {
    const shared = x.active === false ? 0 : x.values.filter((v: Obj) => o.values.some((name) => low(name) === low(v.name))).length;
    const named = low(x.name) === low(o.name) ? 1 : 0;
    return { i, x, alike: shared ? shared * 4 + named * 2 + (at === i ? 1 : 0) : named };
  })).filter((m) => m.alike).sort((a, b) => b.alike - a.alike);
  const found = options.map((): Obj | undefined => undefined);
  for (const { i, x } of pairs) if (!found.includes(x)) found[i] ??= x;
  return found;
}

// The key of a product's version among these options: the same version has the same key whatever order its options are in
// now, on the product or in the seller's edits
function keysOf(p: Obj, options: Options): (v: Obj) => string {
  const own: Obj[] = (Array.isArray(p.options) ? p.options : []).filter((o: Obj) => o?.variant === true && o.active !== false && Array.isArray(o.values));
  const same = sameOptions(p, options);
  const order = same.length === own.length && own.every((o) => same.includes(o)) ? (same as Obj[]) : own;
  return (v) => {
    const ids = new Set((Array.isArray(v.option_value_ids) ? v.option_value_ids : []).map(String));
    return variantKey(order.flatMap((o) => o.values.filter((x: Obj) => ids.has(String(x.id))).map((x: Obj) => plainLine(String(x.name), 80))));
  };
}

export function listingRow(seller: Obj, p: Obj): Obj {
  const app = appOf(p);
  const variants = variantsOf(p);
  const selling = variants.filter((v) => v.active !== false);
  const prices = selling.map((v) => (typeof v.price === 'number' ? v.price : num(p.price)));
  return {
    id: String(p.id), name: p.name, slug: p.slug, image: imagesOf(p)[0]?.url ?? null, price: prices.length ? Math.min(...prices) : num(p.price), price_to: prices.length && Math.max(...prices) > Math.min(...prices) ? Math.max(...prices) : null, sale_price: p.sale === true && typeof p.sale_price === 'number' ? p.sale_price : null, currency: p.currency ?? null,
    // a product's own level is its fullest version's
    sku: ownSku(seller, p.sku), stock: p.stock_tracking !== true ? null : variants.length ? selling.reduce((n, v) => n + num(v.stock_level), 0) : num(p.stock_level), variants: variants.length, status: app.listing_status ?? 'draft', pending: isObj(app.pending_changes), sent_back: app.changes_status === 'sent_back', hidden_by: app.hidden_by ?? null, note: app.review_note ?? null,
    on_sale: p.active === true, date_updated: p.date_updated ?? p.date_created ?? null,
  };
}

// The words and pictures a seller changed that wait for the store. The rest is what the product has now: the store may have
// changed that itself since.
const CONTENT = ['name', 'description', 'department_id', 'images', 'options', 'weight'] as const;
function editsOf(p: Obj): Obj {
  const pending = appOf(p).pending_changes;
  return isObj(pending) ? Object.fromEntries((Array.isArray(pending.changed) ? pending.changed : CONTENT.filter((k) => k in pending)).map((k: string) => [k, pending[k] ?? null])) : {};
}

export function listingDetail(seller: Obj, p: Obj, pendingImages: Obj[] = []): Obj {
  const app = appOf(p);
  const pending: Obj | null = isObj(app.pending_changes) ? app.pending_changes : null;
  const edits = editsOf(p);
  const live = {
    name: p.name, description: htmlToText(p.description), department_id: p.category_id && p.category_id !== seller.category_id ? String(p.category_id) : null,
    images: imagesOf(p), options: optionsOf(p), weight: p.shipment_weight ?? null,
  };
  // the versions of what the seller is editing: those on sale as they are, the ones still to come as typed
  const typed: Obj[] = Array.isArray(pending?.versions) ? pending.versions : [];
  const options: { name: string; values: string[] }[] = edits.options ?? live.options;
  const keyOf = keysOf(p, options);
  const rows = new Map(variantsOf(p).map((v) => [keyOf(v), { id: String(v.id), key: keyOf(v), price: typeof v.price === 'number' ? v.price : null, sku: ownSku(seller, v.sku), stock: p.stock_tracking === true ? num(v.stock_level) : null, active: v.active !== false }]));
  const variant_rows = combinations(options).map((values) => {
    const key = variantKey(values);
    const t = typed.find((x) => x.key === key);
    return { ...(rows.get(key) ?? { id: null, key, price: t?.price ?? null, sku: t?.sku ?? '', stock: t?.stock ?? null, active: t?.active !== false }), values };
  });
  const row = listingRow(seller, p);
  return {
    ...row,
    // what versions without a price of their own cost: empty when each has one
    price: variant_rows.length && variant_rows.every((v) => v.price !== null) ? null : num(pending?.lowest ?? p.price) || null,
    stock: variant_rows.length ? null : pending && live.options.length ? pending.stock ?? null : p.stock_tracking === true ? num(p.stock_level) : null,
    // the seller edits their latest version, not the one shoppers see
    ...live, ...edits, images: edits.images && pendingImages.length ? pendingImages : live.images,
    live: pending ? live : null,
    variant_rows,
  };
}

export const LISTINGS_PAGE = 25;
export const LISTING_TABS: Record<string, Obj> = {
  all: {},
  live: { [`${at}.listing_status`]: 'live' },
  attention: { $or: [{ [`${at}.listing_status`]: 'changes_requested' }, { [`${at}.changes_status`]: 'sent_back' }] },
  review: { $or: [{ [`${at}.listing_status`]: 'in_review' }, { [`${at}.changes_status`]: 'in_review' }] },
  draft: { [`${at}.listing_status`]: 'draft' },
  hidden: { [`${at}.listing_status`]: 'hidden' },
  // one that never had any has no level at all
  sold_out: { [`${at}.listing_status`]: 'live', stock_tracking: true, $or: [{ stock_level: { $lte: 0 } }, { stock_level: { $exists: false } }] },
};
export const listingTab = (tab: unknown) => (typeof tab === 'string' && LISTING_TABS[tab] ? tab : 'all');

export async function listListings(swell: StoreApi, seller: Obj, q: { tab?: string | null; search?: string | null; page?: number }): Promise<Obj> {
  const tab = listingTab(q.tab);
  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const text = oneLine(q.search, 80);
  const plain = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const like = ($regex: string) => ({ $regex, $options: 'i' });
  // the store's SKUs begin with the seller's prefix, which they never see: a word of their shop's name isn't a match
  const prefix = plain(`${seller.sku_prefix}-`);
  const versions = text ? resultsOf(await swell.get('/products:variants', { where: { sku: like(`^${prefix}.*${plain(text)}`) }, limit: 1000, fields: 'parent_id' })) : [];
  const parents = [...new Set(versions.map((v) => String(v.parent_id)))].slice(0, 100); // they go in the address
  const found = await swell.get('/products', {
    where: { $and: [
      { [`${at}.seller_id`]: seller.id, archived: { $ne: true } }, LISTING_TABS[tab]!,
      text ? { $or: [{ name: like(plain(text)) }, { sku: like(`^(${prefix}|(?!${prefix})).*${plain(text)}`) }, ...(parents.length ? [{ id: { $in: parents } }] : [])] } : {},
    ] },
    sort: 'date_updated desc', limit: LISTINGS_PAGE, page, expand: 'variants:100',
  });
  return { tab, page, count: countOf(found), pages: Math.max(1, Math.ceil(countOf(found) / LISTINGS_PAGE)), results: resultsOf(found).map((p) => listingRow(seller, p)) };
}

// A listing as its seller edits it. Pictures waiting for review aren't on the product yet, so they're read by id.
export async function editDetail(swell: StoreApi, seller: Obj, id: unknown): Promise<Obj | null> {
  const p = await readOwn(swell, seller, id);
  return p && detailOf(swell, seller, p);
}
async function detailOf(swell: StoreApi, seller: Obj, p: Obj): Promise<Obj> {
  const waiting: Obj[] = Array.isArray(appOf(p).pending_changes?.images) ? appOf(p).pending_changes.images : [];
  const files = waiting.length ? new Map(resultsOf(await swell.get('/:files', { where: { id: { $in: waiting.map((i) => i.id) } }, limit: waiting.length })).map((f) => [String(f.id), f])) : new Map<string, Obj>();
  return listingDetail(seller, p, waiting.flatMap((i) => (files.has(String(i.id)) ? [{ ...fileOf(files.get(String(i.id))), caption: i.caption ?? '' }] : [])));
}

export async function readOwn(swell: StoreApi, seller: Obj, id: unknown): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const p = await swell.get(`/products/${id}`, { expand: 'variants:1000' });
  return isObj(p) && p.id && p.archived !== true && String(appOf(p).seller_id) === String(seller.id) ? p : null;
}

// ---- review ----

export async function needsReview(swell: StoreApi, settings: AppSettings, seller: Obj): Promise<boolean> {
  if (seller.listing_review === 'always') return true;
  if (seller.listing_review === 'never') return false;
  if (settings.sellers.listing_review === 'none') return false;
  if (settings.sellers.listing_review === 'all') return true;
  return countOf(await swell.get('/products', { where: { [`${at}.seller_id`]: seller.id, [`${at}.listing_status`]: 'live' }, limit: 1, fields: 'id' })) < settings.sellers.trusted_after;
}

// ---- saving ----

type Content = Pick<ListingInput, (typeof CONTENT)[number]>;
const contentOf = (i: ListingInput): Content => ({ name: i.name, description: i.description, department_id: i.department_id, images: i.images, options: i.options, weight: i.weight });

// What a product shows, or with the edits that wait over it, read the way a save is, so they can be compared
function contentNow(seller: Obj, p: Obj, edits = true): Content {
  const { live, ...detail } = listingDetail(seller, p);
  const now: Obj = { ...detail, ...live, ...(edits ? editsOf(p) : {}) };
  return contentOf(readListing(now, '', now.images.length).input);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const changedIn = (seller: Obj, p: Obj, c: Content) => { const now = contentNow(seller, p, false); return CONTENT.filter((k) => !same(now[k], c[k])); };

// The product fields a listing's words and pictures become. Of a product that exists only what the seller changed: the
// store may have added what they don't see, like a formatted description. Existing option and value ids are kept, so
// variants keep their stock, prices and order history.
function contentFields(seller: Obj, p: Obj | null, c: Content, files: ReadonlySet<string>): Obj {
  const oldOptions: Obj[] = p && Array.isArray(p.options) ? p.options : [];
  const oldImages: Obj[] = p && Array.isArray(p.images) ? p.images : [];
  const kept = sameOptions(p, c.options);
  const options = c.options.map((o, i) => {
    // renamed, it is another attribute of the store's: with the old one's id Swell would rename that for every product
    const { attribute_id, ...was }: Obj = kept[i] ?? {};
    return {
      input_type: 'select', ...was, ...(attribute_id && low(was.name) === low(o.name) ? { attribute_id } : {}), name: o.name, variant: true, required: true, active: true,
      values: o.values.map((v) => ({ ...(was.values ?? []).find((x: Obj) => low(x.name) === low(v)), name: v })),
    };
  });
  // options the seller isn't shown (an engraving, a gift note) stay
  const others = oldOptions.filter((o) => !kept.includes(o) && (o?.variant !== true || o.active === false));
  const images = c.images.filter((i) => files.has(i.id)).map((i) => {
    const was = oldImages.find((x) => String(x?.file?.id) === i.id);
    return { ...(was?.id ? { id: was.id } : {}), caption: i.caption || null, file: { id: i.id } };
  });
  const list = (v: Obj[]) => (p ? { $set: v } : v);
  const fields: Record<keyof Content, Obj> = {
    name: { name: c.name }, description: { description: textToHtml(c.description) }, images: { images: list(images) }, options: { options: list([...options, ...others]), variable: options.length > 0 },
    weight: { shipment_weight: c.weight }, department_id: { category_id: c.department_id ?? seller.category_id ?? null },
  };
  return Object.assign({}, ...(p ? changedIn(seller, p, c) : CONTENT).map((k) => fields[k]));
}

// Price, stock and SKU of the versions, once the options are saved: of those in `input`; the rest stay. `before`: the product
// before that. The stock a seller saw counts only if it was there then: of a version still to come, it's what they typed.
type Versions = Pick<ListingInput, 'stock' | 'was'> & { counted?: boolean; options: Options; variants: readonly VariantInput[] };
// (a draft whose numbers are still to come is counted too: it has none, not endless)
const tracks = (i: Versions) => i.counted === true || (i.options.length ? i.variants.some((v) => v.stock !== null) : i.stock !== null);

async function saveVersions(swell: StoreApi, seller: Obj, id: string, before: Obj | null, input: Versions, tracked = tracks(input)): Promise<void> {
  const there: (string | null)[] = before?.stock_tracking !== true ? [] : optionsOf(before).length ? variantsOf(before).map((v) => String(v.id)) : [null];
  // read again: Swell makes the versions, and moves the stock, after its answer to the save
  const p = await swell.get(`/products/${id}`, { expand: 'variants:1000' });
  if ((p.stock_tracking === true) !== tracked) await swell.put(`/products/${id}`, { stock_tracking: tracked });
  const adjust = async (variantId: string | null, wanted: number | null, was: number | null, level: number) => {
    if (wanted === null) return;
    const change = wanted - (was !== null && there.includes(variantId) ? was : level);
    if (change !== 0) await swell.post('/products:stock', { parent_id: id, ...(variantId ? { variant_id: variantId } : {}), quantity: change, reason_message: 'Changed by the seller' });
  };
  if (!input.options.length) return adjust(null, input.stock, input.was, num(p.stock_level));
  const keyOf = keysOf(p, input.options);
  await mapLimit(variantsOf(p), 5, async (v) => {
    const row = input.variants.find((x) => x.key === keyOf(v));
    if (!row) return;
    const next = { price: row.price, sku: keptSku(seller, v.sku, row.sku), active: row.active };
    if (next.price !== (v.price ?? null) || next.sku !== (v.sku ?? null) || next.active !== (v.active !== false)) await swell.put(`/products:variants/${v.id}`, next);
    await adjust(String(v.id), row.stock, row.was, num(v.stock_level));
  });
}

// What a listing itself costs: when every version has a price of its own, or it has none, the lowest of those on sale
const priceOf = (price: number | null, variants: readonly VariantInput[]): number | null => {
  const own = variants.filter((v) => v.active && v.price).map((v) => v.price!);
  return own.length && (price === null || variants.every((v) => v.price)) ? Math.min(...own) : price;
};

// Swell links a product to its new primary category and leaves the old link
async function leaveDepartment(swell: StoreApi, seller: Obj, product: Obj, next: unknown): Promise<void> {
  const was = product.category_id;
  if (next === undefined || !was || String(was) === String(next) || String(was) === String(seller.category_id)) return;
  for (const l of resultsOf(await swell.get('/categories:products', { where: { product_id: product.id, parent_id: was }, limit: 10 }))) await swell.delete(`/categories:products/${l.id}`);
}

async function createProduct(swell: StoreApi, seller: Obj, data: Obj): Promise<Obj> {
  // two sellers may name an item the same: the second address gets the shop's name, a third a few letters
  const base = slugify(data.name) || 'item';
  for (const slug of [base, `${base}-${seller.slug}`, `${base}-${seller.slug}-${Math.random().toString(36).slice(2, 6)}`]) {
    try {
      return await swell.post('/products', { ...data, slug });
    } catch (err) {
      if (!isDuplicate(err, 'slug')) throw err;
    }
  }
  throw new Error('No free address for this listing');
}

type Saved = Answer<{ id: string; status: ListingStatus; pending: boolean }>;

// One change at a time to a listing: the store's decision (admin.ts decideListing) takes the same lock
async function locked<T extends Obj>(swell: StoreApi, key: string, work: () => Promise<Answer<T>>): Promise<Answer<T>> {
  try {
    return await withLock(swell, `listing:${key}`, work);
  } catch (err) {
    if (err instanceof Busy) return { errors: { [FORM]: 'Another change to this listing is being saved. Try again in a moment.' } } as unknown as Answer<T>;
    throw err;
  }
}

// The listing a form, or a row of an import, has already made
const formKey = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9-]{8,60}$/.test(v) ? v : null);
const madeWith = async (swell: StoreApi, seller: Obj, key: string): Promise<Obj | undefined> =>
  resultsOf(await swell.get('/products', { where: { [`${at}.form_key`]: key, [`${at}.seller_id`]: seller.id, archived: { $ne: true } }, limit: 1, fields: 'id' }))[0];

export async function saveListing(swell: StoreApi, settings: AppSettings, seller: Obj, id: string | null, body: Obj, currency: string, now: number): Promise<Saved> {
  if (seller.status === 'suspended' || seller.status === 'closed') return { errors: { [FORM]: 'Your shop is paused, so listings can’t be changed.' } };
  // read, compared and written while nobody else can: neither another tab nor the store's decision gets in between
  const saved = (of: string | null) => (of ? locked(swell, of, () => save(swell, settings, seller, of, body, currency, now)) : save(swell, settings, seller, null, body, currency, now));
  const key = formKey(body.key);
  if (id || !key) return saved(id);
  // a new listing sent again, because the first time failed half-way or its answer got lost, goes on with the one it made
  return locked(swell, `${seller.id}:${key}`, async () => saved((await madeWith(swell, seller, key))?.id ?? null));
}

// A form leaves out what wasn't changed in it. That's what the listing has now, maybe since another tab or the store saved it.
const FILLED = [...CONTENT, 'price', 'sale_price', 'sku', 'stock'];
function filled(now: Obj, body: Obj): Obj {
  const sent: Obj[] = (Array.isArray(body.variants) ? body.variants : []).filter(isObj);
  const rows: Obj[] = now.variant_rows;
  const counted = body.counted ?? (rows.length ? rows.some((v) => v.stock !== null) : now.stock !== null);
  // one that was read before its stock was counted says nothing about it
  const typed = ({ stock, was, ...v }: Obj): Obj => (stock == null && was == null ? v : { ...v, stock, was });
  // the store may have renamed or moved the options these versions were typed for
  const row = (v: Obj) => sent.find((x) => x.id && x.id === v.id) ?? sent.find((x) => x.key === v.key) ?? {};
  return {
    ...Object.fromEntries(FILLED.map((k) => [k, now[k]])), was: now.stock, ...typed(body), counted, ...(counted ? {} : { stock: null }),
    variants: [...rows.map((v) => ({ ...v, was: v.stock, ...typed(row(v)), ...(body.options ? {} : { key: v.key }) })), ...sent].map((v) => (counted ? v : { ...v, stock: null })),
  };
}

async function save(swell: StoreApi, settings: AppSettings, seller: Obj, id: string | null, sent: Obj, currency: string, now: number): Promise<Saved> {
  const product = id ? await readOwn(swell, seller, id) : null;
  if (id && !product) return { errors: { [FORM]: 'This listing no longer exists.' } };
  const body = product ? filled(await detailOf(swell, seller, product), sent) : sent;
  const already = imagesOf(product ?? {}).map((i: Obj) => i.id as string);
  const { input, errors } = readListing(body, currency, Math.max(MAX_IMAGES, already.length));
  const app = appOf(product);
  const status = (app.listing_status ?? 'draft') as ListingStatus;
  const submit = body.submit === true;
  // a listing on sale stays complete; a draft may be saved half done
  if (submit || ['live', 'hidden', 'in_review'].includes(status)) Object.assign(errors, { ...missingFor(input), ...errors });
  if (Object.keys(errors).length) return { errors };

  const files = await usableFiles(swell, String(seller.id), input.images.map((i) => i.id), already);
  if (input.images.some((i) => !files.has(i.id))) return { errors: { images: 'Some photos didn’t upload. Add them again.' } };
  // the one it's in stays, also after the store switched that off
  if (input.department_id && input.department_id !== String(product?.category_id) && !(await departments(swell)).some((d) => d.id === input.department_id)) return { errors: { department_id: 'Choose a department.' } };

  const selling: Obj = { price: priceOf(input.price, input.variants) ?? 0, sale: input.sale_price !== null, sale_price: input.sale_price, sku: keptSku(seller, product?.sku, input.sku) };
  const content = contentOf(input);
  const review = await needsReview(swell, settings, seller);
  const settled = status === 'live' || status === 'hidden';

  const mine: Obj = { sku: input.sku || null };
  let next: ListingStatus = status;
  let pending = false;
  let fields: Obj;
  let versions: Versions | null = input; // price and stock to write now
  const changed = product ? changedIn(seller, product, content) : [];

  // approved before: price and stock now, the rest once approved again. (One the store took down while it was still
  // looking at it was never approved, and isn't on sale: its changes don't wait.)
  const waits = product && settled && review && changed.length > 0 && ['live', 'hidden'].includes(app.status_before ?? status);
  if (waits) {
    // versions that aren't on sale yet wait with the options that make them. When the change turns one product into
    // versions, or versions into one, all of its stock waits.
    const onSale = new Set(variantsOf(product).map(keysOf(product, input.options)));
    const coming = input.variants.filter((v) => !onSale.has(v.key));
    const turns = optionsOf(product).length > 0 !== input.options.length > 0;
    versions = turns ? null : { ...input, counted: tracks(input), variants: input.variants.filter((v) => onSale.has(v.key)) };
    const before: Obj | null = isObj(app.pending_changes) ? app.pending_changes : null;
    fields = { ...selling, price: priceOf(input.price, versions?.variants ?? []) ?? product.price };
    mine.pending_changes = { ...content, changed, lowest: selling.price === fields.price ? null : selling.price, versions: coming, ...(turns ? { stock: input.stock, counted: tracks(input) } : {}) };
    // what the store has already been asked, or has sent back, isn't asked again by a new price or stock
    const asked = (v: Obj) => [v.key, v.price ?? null, v.active !== false];
    if (!before || !same(contentNow(seller, product), content) || !same((before.versions ?? []).map(asked), coming.map(asked))) {
      mine.changes_status = 'in_review';
      mine.date_submitted = new Date(now).toISOString();
      pending = true;
    }
  } else {
    Object.assign(mine, { pending_changes: null, changes_status: null });
    fields = { ...selling, ...contentFields(seller, product, content, files) };
    if (submit && !settled) {
      next = review ? 'in_review' : 'live';
      mine.date_submitted = new Date(now).toISOString();
      mine.review_note = null;
    }
  }
  if (!settled) mine.listing_status = next;
  const record: Obj = {
    // whether an approved listing is on sale isn't for a save to say: the store may have just switched it off in the
    // product editor. The others are always written, so words nobody approved never go on sale.
    ...fields, ...(settled ? {} : { active: next === 'live' && isOpen(seller) }),
    // Swell merges objects: edits still waiting from before would mix with these, so they're replaced. A write that names
    // `$app` both ways keeps only the `$set`, so all of it goes one way or the other.
    ...(waits ? { $set: Object.fromEntries(Object.entries(mine).map(([k, v]) => [`${at}.${k}`, v])) } : { $app: { [APP_ID]: product ? mine : { ...mine, seller_id: seller.id, form_key: formKey(body.key) } } }),
  };
  let saved: Obj;
  try {
    saved = product
      ? await swell.put(`/products/${product.id}`, record)
      : await createProduct(swell, seller, {
          ...record, type: 'standard', delivery: 'shipment', currency, attributes: { sold_by: seller.name }, stock_tracking: tracks(input),
          // functions/product-sync.ts puts it on the seller's page a moment later: Swell refuses `categories` on a new product
        });
  } catch (err) {
    if (isDuplicate(err, 'sku')) return { errors: { sku: 'This SKU is already used in this store. Try another.' } };
    throw err;
  }
  if (product) await leaveDepartment(swell, seller, product, fields.category_id);
  if (versions) await saveVersions(swell, seller, String(saved.id), product, versions);
  return { id: String(saved.id), status: next, pending };
}

// Price and stock from the list, without opening the listing
export async function quickEdit(swell: StoreApi, seller: Obj, id: string, body: Obj, currency: string): Promise<Answer<{ row: Obj }>> {
  if (seller.status === 'suspended' || seller.status === 'closed') return { errors: { [FORM]: 'Your shop is paused, so listings can’t be changed.' } };
  return locked(swell, id, () => quick(swell, seller, id, body, currency));
}

async function quick(swell: StoreApi, seller: Obj, id: string, body: Obj, currency: string): Promise<Answer<{ row: Obj }>> {
  const p = await readOwn(swell, seller, id);
  if (!p) return { errors: { [FORM]: 'This listing no longer exists.' } };
  if (body.price !== undefined) {
    if (variantsOf(p).some((v) => typeof v.price === 'number')) return { errors: { price: 'Open the listing to change the price of each version.' } };
    const n = amount(body.price);
    if (!n) return { errors: { price: 'Enter a price, like 25 or 25.50.' } };
    const price = fromMinor(toMinor(n, currency), currency);
    if (!price) return { errors: { price: 'Enter a price, like 25 or 25.50.' } };
    const sale = p.sale === true && num(p.sale_price) < price;
    await swell.put(`/products/${p.id}`, { price, ...(p.sale === true && !sale ? { sale: false, sale_price: null } : {}) });
  }
  if (body.stock !== undefined) {
    if (variantsOf(p).length) return { errors: { stock: 'Open the listing to change the stock of each version.' } };
    const n = whole(body.stock);
    if (n === undefined || n === null) return { errors: { stock: 'Enter a whole number.' } };
    const was = shown(body.was);
    const change = n - (was !== null && p.stock_tracking === true ? was : num(p.stock_level));
    if (p.stock_tracking !== true) await swell.put(`/products/${p.id}`, { stock_tracking: true });
    if (change !== 0) await swell.post('/products:stock', { parent_id: p.id, quantity: change, reason_message: 'Changed by the seller' });
  }
  return { row: listingRow(seller, (await readOwn(swell, seller, id)) ?? p) };
}

export async function listingAction(swell: StoreApi, settings: AppSettings, seller: Obj, id: string, action: string, now: number): Promise<Answer<{ status: string }>> {
  if (seller.status === 'suspended' || seller.status === 'closed') return { errors: { [FORM]: 'Your shop is paused, so listings can’t be changed.' } };
  return isRecordId(id) ? locked(swell, id, () => act(swell, settings, seller, id, action, now)) : { errors: { [FORM]: 'This listing no longer exists.' } };
}

async function act(swell: StoreApi, settings: AppSettings, seller: Obj, id: string, action: string, now: number): Promise<Answer<{ status: string }>> {
  const p = await readOwn(swell, seller, id);
  if (!p) return { errors: { [FORM]: 'This listing no longer exists.' } };
  const app = appOf(p);
  const status = app.listing_status ?? 'draft';
  const write = async (listing_status: string, more: Obj = {}, fields: Obj = {}) => {
    await swell.put(`/products/${p.id}`, { active: listing_status === 'live' && isOpen(seller), ...fields, $app: { [APP_ID]: { listing_status, ...more } } });
    return { status: listing_status };
  };
  if (action === 'hide' && status === 'live') return write('hidden');
  // it was approved before it was hidden
  if (action === 'show' && status === 'hidden') return app.hidden_by === 'store' ? { errors: { [FORM]: 'The store took this listing down. Contact them to put it back.' } } : write('live');
  if (action === 'withdraw' && status === 'in_review') return write('draft');
  if (action === 'discard' && isObj(app.pending_changes)) {
    await swell.put(`/products/${p.id}`, { $app: { [APP_ID]: { pending_changes: null, changes_status: null, ...(app.hidden_by ? {} : { review_note: null }) } } });
    return { status };
  }
  if (action === 'submit' && ['draft', 'changes_requested'].includes(status)) {
    const d = listingDetail(seller, p);
    const errors = missingFor({ name: d.name, description: d.description, department_id: d.department_id, images: d.images, price: d.price, variants: d.variant_rows });
    if (Object.keys(errors).length) return { errors };
    return write((await needsReview(swell, settings, seller)) ? 'in_review' : 'live', { date_submitted: new Date(now).toISOString(), review_note: null });
  }
  // kept for past orders, gone from everywhere else; its SKU and address are free again
  if (action === 'delete') return write('hidden', { sku: null }, { archived: true, sku: null, slug: `${p.slug}-deleted-${String(p.id).slice(-6)}` });
  return { errors: { [FORM]: 'That can’t be done with this listing any more. Reload to see where it stands.' } };
}

// ---- the store's review ----

// Kept as a history, and what tells the seller by email
const recordReview = (swell: StoreApi, seller: Obj, p: Obj, decision: string, more: Obj = {}) =>
  swell.post(LISTING_REVIEWS, { product_id: p.id, product_name: p.name, seller_id: seller.id, seller_email: seller.email ?? null, decision, ...more });

// Whoever asks holds the listing's lock
export async function reviewListing(swell: StoreApi, id: string, decision: 'approve' | 'changes' | 'hide' | 'show', note: string, now: number, userId: string | null = null): Promise<Answer<{ status: string }>> {
  if (!isRecordId(id)) return { errors: { [FORM]: 'Unknown listing' } };
  const p = await swell.get(`/products/${id}`, { expand: 'variants:1000' });
  const app = appOf(p);
  if (!isObj(p) || !app.seller_id) return { errors: { [FORM]: 'Unknown listing' } };
  const seller = await swell.get(`/apps/${APP_ID}/sellers/${app.seller_id}`);
  if (!isObj(seller) || !seller.id) return { errors: { [FORM]: 'This listing’s seller no longer exists.' } };
  const reviewed = { date_reviewed: new Date(now).toISOString() };
  const pending: Obj | null = isObj(app.pending_changes) ? app.pending_changes : null;
  const done = async (status: ListingStatus) => {
    await recordReview(swell, seller, { ...p, name: decision === 'approve' ? editsOf(p).name ?? p.name : p.name }, decision, { on_sale: status === 'live', note: note || null, user_id: userId });
    return { status };
  };
  if (decision === 'approve') {
    // edits to a listing its seller has hidden don't bring it back, also when the store took it down after that
    const status = pending && (app.hidden_by ? app.status_before : app.listing_status) === 'hidden' ? 'hidden' : 'live';
    let fields: Obj = {};
    const c = contentNow(seller, p);
    if (pending) {
      const files = await usableFiles(swell, String(seller.id), c.images.map((i) => i.id), imagesOf(p).map((i: Obj) => i.id));
      fields = { ...contentFields(seller, p, c, files), ...(typeof pending.lowest === 'number' ? { price: pending.lowest } : {}) };
      // Swell refuses a department that was deleted since: it stays in the one it's in
      if (fields.category_id && !(await swell.get(`/categories/${fields.category_id}`))?.id) delete fields.category_id;
    }
    const { category_id } = fields;
    const turns = typeof pending?.counted === 'boolean';
    if (pending && (turns || pending.versions?.length)) {
      // the edits wait until their versions have a price and stock too: if this stops half-way, the store can approve again
      await swell.put(`/products/${id}`, { ...fields, $app: { [APP_ID]: reviewed } });
      await saveVersions(swell, seller, id, null, { options: c.options, variants: pending.versions, stock: pending.stock ?? null, was: null }, turns ? pending.counted : p.stock_tracking === true);
      fields = {};
    }
    await swell.put(`/products/${id}`, { ...fields, active: status === 'live' && isOpen(seller), $app: { [APP_ID]: { pending_changes: null, listing_status: status, changes_status: null, review_note: null, hidden_by: null, status_before: null, ...reviewed } } });
    await leaveDepartment(swell, seller, p, category_id);
    if (!seller.date_first_live) await swell.put(`/apps/${APP_ID}/sellers/${seller.id}`, { date_first_live: reviewed.date_reviewed });
    return done(status);
  }
  if (decision === 'changes') {
    if (!note) return { errors: { note: 'Tell the seller what to change.' } };
    // a listing that was approved stays as it was: only its changes are sent back
    const status = pending ? (app.listing_status as ListingStatus) : 'changes_requested';
    await swell.put(`/products/${id}`, { ...(pending ? {} : { active: false }), $app: { [APP_ID]: { listing_status: status, ...(pending ? { changes_status: 'sent_back' } : {}), review_note: note, ...reviewed } } });
    return done(status);
  }
  if (decision === 'hide') {
    await swell.put(`/products/${id}`, { active: false, $app: { [APP_ID]: { listing_status: 'hidden', hidden_by: 'store', status_before: app.hidden_by === 'store' ? app.status_before ?? null : app.listing_status ?? null, review_note: note || null, ...reviewed } } });
    return done('hidden');
  }
  // back to where it was: what nobody had approved, or its seller had taken off sale, doesn't go on sale
  const status = (app.status_before ?? 'live') as ListingStatus;
  await swell.put(`/products/${id}`, { active: status === 'live' && isOpen(seller), $app: { [APP_ID]: { listing_status: status, hidden_by: null, status_before: null, review_note: null, ...reviewed } } });
  return done(status);
}

// ---- a product the store edits itself ----

const sellerPages = async (swell: StoreApi, links: Obj[]) =>
  links.length ? resultsOf(await swell.get('/categories', { where: { id: { $in: links.map((l) => l.parent_id) }, [`${at}.seller_id`]: { $ne: null } }, limit: 100, fields: 'id,$app' })).filter((c) => appOf(c).seller_id) : [];

// The store took the seller off a product: it's the store's own now, without a seller's name and off their page
async function release(swell: StoreApi, product: Obj): Promise<boolean> {
  const links = resultsOf(await swell.get('/categories:products', { where: { product_id: product.id }, limit: 100 }));
  const pages = await sellerPages(swell, links);
  for (const l of links) if (pages.some((c) => String(c.id) === String(l.parent_id))) await swell.delete(`/categories:products/${l.id}`);
  await swell.put(`/products/${product.id}`, { attributes: { sold_by: null }, $app: { [APP_ID]: { listing_status: null, status_before: null, hidden_by: null, pending_changes: null, changes_status: null, review_note: null } } });
  return true;
}

// Keeps a product of a seller in line with its seller after any change in the dashboard: the seller's name on it, its
// place on their page, and on sale only when both say so.
export async function syncProduct(swell: StoreApi, product: Obj): Promise<boolean> {
  const app = appOf(product);
  if (!isRecordId(app.seller_id)) return app.listing_status ? release(swell, product) : false;
  const seller = await swell.get(`/apps/${APP_ID}/sellers/${app.seller_id}`);
  if (!isObj(seller) || !seller.id) return false;
  let status = app.listing_status as ListingStatus | undefined;
  const mine: Obj = {};
  // The store switched it off or on in the product editor. The app always writes a product's `active` together with where
  // the listing stands, so a product that disagrees was changed by the store, unless the shop has just opened and its
  // listings are still being switched on. (What the event says changed can be old news by the time it's delivered.)
  if (!status) status = product.active === true ? 'live' : 'draft';
  else if (product.active !== true && product.archived !== true && status === 'live' && isOpen(seller) && seller.listings_state === listingsState(seller)) Object.assign(mine, { hidden_by: 'store', status_before: 'live' }), (status = 'hidden');
  else if (product.active === true && status !== 'live') Object.assign(mine, { hidden_by: null, status_before: null, review_note: null }), (status = 'live');
  if (status !== app.listing_status) mine.listing_status = status;
  const active = status === 'live' && isOpen(seller) && product.archived !== true;
  const change: Obj = {};
  let linked = false;
  if (Object.keys(mine).length) change.$app = { [APP_ID]: mine };
  // While the shop's own run is still to come, that one puts its listings on and off sale
  if (seller.listings_state === listingsState(seller) && (product.active === true) !== active) change.active = active;
  if (product.attributes?.sold_by !== seller.name) change.attributes = { sold_by: seller.name };
  if (seller.category_id) {
    const links = resultsOf(await swell.get('/categories:products', { where: { product_id: product.id }, limit: 100 }));
    if (!links.some((l) => String(l.parent_id) === String(seller.category_id))) {
      await swell.post('/categories:products', { parent_id: seller.category_id, product_id: product.id });
      linked = true;
    }
    // moved from another seller: off their page
    const pages = await sellerPages(swell, links);
    for (const l of links) if (pages.some((c) => String(c.id) === String(l.parent_id) && String(appOf(c).seller_id) !== String(seller.id))) await swell.delete(`/categories:products/${l.id}`);
  }
  if (Object.keys(change).length) await swell.put(`/products/${product.id}`, change);
  if ('hidden_by' in mine) await recordReview(swell, seller, product, mine.hidden_by ? 'hide' : 'show', { on_sale: !mine.hidden_by });
  return linked || Object.keys(change).length > 0;
}

// ---- import ----

// One row of a seller's CSV: updates the listing with that SKU, or makes a draft. Nothing goes on sale by itself. `row.key`
// is this row of this import: sent again after an error, it finds what it made the first time, also without a SKU.
export async function importRow(swell: StoreApi, settings: AppSettings, seller: Obj, row: Obj, currency: string, all: { id: string; name: string; path: string }[], now: number): Promise<Answer<{ id: string; made: boolean; notes: string[] }>> {
  const sku = oneLine(row.sku, 60);
  const notes: string[] = [];
  const key = formKey(row.key);
  const existing = (sku ? resultsOf(await swell.get('/products', { where: { sku: { $in: [storeSku(seller, sku), sku] }, [`${at}.seller_id`]: seller.id }, limit: 1, fields: 'id' }))[0] : undefined) ?? (key ? await madeWith(swell, seller, key) : undefined);
  const parents = sku && !existing ? resultsOf(await swell.get('/products:variants', { where: { sku: storeSku(seller, sku), archived: { $ne: true } }, limit: 100, fields: 'parent_id' })).map((v) => v.parent_id) : [];
  const parent = parents.length ? resultsOf(await swell.get('/products', { where: { id: { $in: parents }, [`${at}.seller_id`]: seller.id, archived: { $ne: true } }, limit: 1, fields: 'name' }))[0] : undefined;
  if (parent) return { errors: { sku: `This SKU is a version of “${parent.name}”. Change it on that listing.` } };
  const p = existing ? await readOwn(swell, seller, existing.id) : null;
  const was: Obj | null = p ? listingDetail(seller, p) : null;
  const versions: Obj[] = was?.variant_rows ?? [];
  const text = (k: string) => (typeof row[k] === 'string' || typeof row[k] === 'number' ? String(row[k]).trim() : '');
  const department = text('department') ? all.find((d) => d.path.toLowerCase() === text('department').toLowerCase().replace(/\s*[>/›]\s*/g, ' › ')) ?? all.find((d) => d.name.toLowerCase() === text('department').toLowerCase()) : undefined;
  if (text('department') && !department) notes.push(`No department called “${oneLine(text('department'), 60)}”.`);
  const addresses = was?.images.length ? [] : text('images').split(/[\s|]+/).filter(Boolean).slice(0, 6);
  const images = (await mapLimit(addresses, 3, (a) => uploadFrom(swell, String(seller.id), a).catch((e: Error) => { notes.push(e.message); return null; }))).filter((x) => x !== null);
  if (text('price') && versions.some((v) => v.price !== null)) notes.push('Some versions of this listing have a price of their own, and keep it. Change those on the listing.');
  if (text('stock') && versions.length) notes.push('This listing has versions, so its stock wasn’t changed. Change it on the listing.');
  // exported from another store it's often HTML
  const words = /<\/?[a-z][^>]*>/i.test(text('description')) ? htmlToText(text('description')) : text('description');
  // what the row leaves empty stays as it is
  const answer = await saveListing(swell, settings, seller, p ? String(p.id) : null, {
    ...Object.fromEntries(['name', 'weight', 'price', 'sale_price'].filter(text).map((k) => [k, text(k)])), ...(words ? { description: words } : {}), ...(department ? { department_id: department.id } : {}), ...(images.length ? { images } : {}),
    ...(text('stock') && !versions.length ? { stock: text('stock'), counted: true } : {}), sku, submit: false, key,
  }, currency, now);
  return answer.errors ? answer : { id: answer.id, made: !p || (key !== null && appOf(p).form_key === key), notes };
}
