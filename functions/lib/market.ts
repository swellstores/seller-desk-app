// What the storefront shows about sellers and selling (the data sources in swell.json). Public facts only: no contact
// details, no money, nothing about a shop that isn't open.
import type { AppSettings } from './settings';
import { readAll, sellerPages } from './sellers';
import type { StoreApi } from './store-api';
import { APP_ID, appOf, countOf, HOUR_MS, isObj, isRecordId, resultsOf, SELLER_ORDERS, SELLERS, type Obj } from './util';

const url = (f: unknown) => (isObj(f) && typeof f.url === 'string' ? f.url : null);
const MIN_SHIPPED = 10; // fewer orders say nothing about a seller

// How often a seller ships on time, once there's enough to go by
export async function onTimeOf(swell: StoreApi, sellerId: string): Promise<{ shipped: number; on_time: number | null }> {
  const count = (where: Obj) => swell.get(SELLER_ORDERS, { where: { seller_id: sellerId, ...where }, limit: 1, fields: 'id' }).then(countOf);
  const [on, late] = await Promise.all([count({ on_time: true }), count({ on_time: false })]);
  const shipped = on + late;
  return { shipped, on_time: shipped >= MIN_SHIPPED ? Math.floor((on / shipped) * 100) : null };
}

// The day a seller is back. It's kept as the moment that day starts where they are: a different day by UTC east of London,
// and the server doesn't know where that is. 13 hours on is the same day from Hawaii to New Zealand.
const backOn = (v: unknown): string | null => (typeof v === 'string' ? `${new Date(Date.parse(v) + 13 * HOUR_MS).toISOString().slice(0, 10)}T12:00:00.000Z` : null);

export const publicSeller = (s: Obj, page: Obj | null): Obj => ({
  name: s.name, slug: page?.slug ?? s.slug, logo: url(s.logo), specialty: s.specialty ?? null, ships_from: s.ships_from ?? null, handling_days: s.handling_days ?? null, since: s.date_active ?? null,
  away: s.status === 'away' ? { until: backOn(s.away_until), message: s.away_message ?? null } : null,
});

const showsShop = (s: unknown): s is Obj => isObj(s) && ['active', 'away'].includes(s.status);

export async function sellerOfCategory(swell: StoreApi, settings: AppSettings, categoryId: unknown): Promise<Obj | null> {
  if (!isRecordId(categoryId)) return null;
  const page = await swell.get(`/categories/${categoryId}`, { fields: 'id,slug,$app' });
  const id = appOf(page).seller_id;
  if (!isRecordId(id)) return null;
  const s = await swell.get(`${SELLERS}/${id}`);
  if (!showsShop(s)) return null;
  return { ...publicSeller(s, page), handling_days: s.handling_days ?? settings.sellers.handling_days, banner: url(s.banner), about: s.about ?? null, shipping_policy: s.shipping_policy ?? null, returns_policy: s.returns_policy ?? null, ...(await onTimeOf(swell, String(s.id))) };
}

export async function sellerOfProduct(swell: StoreApi, settings: AppSettings, productId: unknown): Promise<Obj | null> {
  if (!isRecordId(productId)) return null;
  const id = appOf(await swell.get(`/products/${productId}`, { fields: 'id,$app' })).seller_id;
  if (!isRecordId(id)) return null;
  const s = await swell.get(`${SELLERS}/${id}`);
  if (!showsShop(s)) return null;
  const [page, record] = await Promise.all([isRecordId(s.category_id) ? swell.get(`/categories/${s.category_id}`, { fields: 'id,slug' }) : null, onTimeOf(swell, id)]);
  return { ...publicSeller(s, page), category_id: s.category_id ?? null, handling_days: s.handling_days ?? settings.sellers.handling_days, returns_policy: s.returns_policy ?? null, ...record };
}

const MAX_BYTES = 30_000; // a store takes at most 32 KB from a data source: a little over a hundred shops with a logo
const BANNERS = 24; // the newest shops' wide photos: a page shows a few, and every address takes room from the list
const bytesOf = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;

export async function openSellers(swell: StoreApi): Promise<Obj> {
  const [active, pages, listed] = await Promise.all([
    readAll(swell, SELLERS, { where: { status: 'active' }, sort: 'date_active desc', fields: 'id,name,slug,logo,banner,specialty,ships_from,category_id' }),
    sellerPages(swell),
    // only shops with something to buy
    swell.get('/products', { where: { active: true, [`$app.${APP_ID}.seller_id`]: { $ne: null } }, group: { [`$app.${APP_ID}.seller_id`]: true, listings: { $sum: 1 } } }).then(resultsOf).catch(() => null),
  ]);
  const counts = listed && new Map(listed.map((r) => [String(appOf(r).seller_id), Number(r.listings) || 0]));
  const addresses = new Map(pages.map((p) => [String(p.id), p.slug])); // the store can change a page's address
  const open = active.filter((s) => !counts || (counts.get(String(s.id)) ?? 0) > 0)
    .map((s, i) => ({ name: s.name, slug: addresses.get(String(s.category_id)) ?? s.slug, logo: url(s.logo), banner: i < BANNERS ? url(s.banner) : null, specialty: s.specialty ?? null, ships_from: s.ships_from ?? null, listings: counts?.get(String(s.id)) ?? null }));
  let size = 0;
  return { count: open.length, sellers: open.filter((s) => (size += bytesOf(s) + 1) <= MAX_BYTES) };
}

export const sellInfo = (settings: AppSettings, currency: string): Obj => ({
  open: settings.sellers.applications, commission: settings.default_rate, fixed_fee: settings.rules.fixed_fee, currency, pay_when: settings.stripe.pay_when, hold_days: settings.stripe.hold_days,
  review: settings.sellers.listing_review !== 'none', terms_url: settings.sellers.terms_url || null, support_email: settings.sellers.support_email || null,
});

// The items of an order that can't be sold right now: their seller is away, suspended or gone, or the listing came down
export async function unavailable(swell: StoreApi, productIds: readonly string[]): Promise<string[]> {
  const ids = [...new Set(productIds.filter(isRecordId))];
  if (!ids.length) return [];
  const products = resultsOf(await swell.get('/products', { where: { id: { $in: ids }, [`$app.${APP_ID}.seller_id`]: { $ne: null } }, limit: 1000, fields: 'id,name,active,$app' })).filter((p) => appOf(p).seller_id);
  if (!products.length) return [];
  const sellers = new Map(resultsOf(await swell.get(SELLERS, { where: { id: { $in: [...new Set(products.map((p) => String(appOf(p).seller_id)))] } }, limit: 1000, fields: 'id,status' })).map((s) => [String(s.id), s.status]));
  return products.filter((p) => p.active !== true || appOf(p).listing_status !== 'live' || sellers.get(String(appOf(p).seller_id)) !== 'active').map((p) => String(p.name));
}
