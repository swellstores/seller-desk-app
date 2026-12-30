// Sellers: applying, becoming one, their shop page, and keeping their listings in line with the shop's state.
import { Busy, withLock } from './lock';
import type { AppSettings } from './settings';
import type { StoreApi } from './store-api';
import { APP_ID, appOf, APPLICATIONS, errorText, isDuplicate, isObj, isRecordId, mapLimit, multiLine, oneLine, resultsOf, SELLERS, type Obj } from './util';

// What an action answers: its result, or what's wrong by field
export type Answer<T extends Obj = Obj> = ({ errors?: undefined } & T) | ({ errors: Record<string, string> } & { [K in keyof T]?: undefined });
export const FORM = '_form'; // an error of the whole form

// As strict as Swell, which refuses to save any other address: no é in it, for one
export const isEmail = (v: string) => /^[\w.!#$%&'*+/=?^`{|}~-]+@([a-z\d](-*[a-z\d])*\.)+[a-z\d](-*[a-z\d])+$/i.test(v) && v.length <= 254;
export const webAddress = (v: unknown): string => {
  const t = oneLine(v, 300);
  if (!t) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(t) ? t : `https://${t}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : '';
  } catch {
    return '';
  }
};
export const slugify = (v: string) => v.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');

export async function sellerOfAccount(swell: StoreApi, accountId: string | null | undefined): Promise<Obj | null> {
  if (!isRecordId(accountId)) return null;
  return resultsOf(await swell.get(SELLERS, { where: { account_id: accountId }, limit: 1 }))[0] ?? null;
}

// Every record that matches, however many there are
export async function readAll(swell: StoreApi, path: string, query: Obj): Promise<Obj[]> {
  const all: Obj[] = [];
  for (let page = 1; ; page++) {
    const rows = resultsOf(await swell.get(path, { ...query, limit: 1000, page }));
    all.push(...rows);
    if (rows.length < 1000) return all;
  }
}

// A name without the characters nobody sees, like a zero-width space or a blank in braille
const visible = (v: unknown) => String(v).replace(/[\p{DI}\u2800]/gu, '').trim();

// What two names are compared by: “North-Pier” and “north pier” are one shop to a shopper
const bareName = (v: unknown) => {
  const name = visible(v).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return name.replace(/[^\p{L}\p{M}\p{N}]+/gu, '') || name;
};

// Whether another shop goes by this name. Closed ones count: their orders still show it.
export async function nameTaken(swell: StoreApi, name: string, sellerId?: string): Promise<boolean> {
  const bare = bareName(name);
  return (await readAll(swell, SELLERS, { sort: 'id asc', fields: 'id,name' })).some((s) => String(s.id) !== sellerId && bareName(s.name) === bare);
}
export const NAME_TAKEN = 'Another shop here has this name. Choose a different one.';

// ---- applying ----

export async function submitApplication(swell: StoreApi, settings: AppSettings, accountId: string | null | undefined, input: Obj, now: number, site: string | null = null): Promise<Answer<{ status: string }>> {
  if (!isRecordId(accountId)) return { errors: { [FORM]: 'Sign in first, so we know who’s applying.' } };
  if (!settings.sellers.applications) return { errors: { [FORM]: 'Applications are closed for now.' } };
  try {
    return await withLock(swell, `apply:${accountId}`, () => apply(swell, settings, accountId, input, now, site));
  } catch (err) {
    if (err instanceof Busy) return { errors: { [FORM]: 'Your application is being sent. Try again in a moment.' } };
    throw err;
  }
}

async function apply(swell: StoreApi, settings: AppSettings, accountId: string, input: Obj, now: number, site: string | null): Promise<Answer<{ status: string }>> {
  const [seller, [open]] = await Promise.all([
    sellerOfAccount(swell, accountId),
    swell.get(APPLICATIONS, { where: { account_id: accountId, status: { $in: ['new', 'approved'] } }, limit: 1, fields: 'id,status' }).then(resultsOf),
  ]);
  if (seller) return { errors: { [FORM]: 'You already have a shop here.' } };
  if (open) return { status: open.status }; // sent twice

  const data = {
    shop_name: oneLine(input.shop_name, 80), contact_name: oneLine(input.contact_name, 120), email: oneLine(input.email, 254).toLowerCase(), phone: oneLine(input.phone, 40),
    website: webAddress(input.website), country: oneLine(input.country, 2).toUpperCase(), ships_from: oneLine(input.ships_from, 120), sells: multiLine(input.sells, 2000),
  };
  const errors: Record<string, string> = {};
  if (visible(data.shop_name).length < 2) errors.shop_name = 'Enter your shop’s name.';
  if (!data.contact_name) errors.contact_name = 'Enter your name.';
  if (!isEmail(data.email)) errors.email = 'Enter an email address we can reply to.';
  if (oneLine(input.website, 300) && !data.website) errors.website = 'Enter a web address, like example.com.';
  if (!/^[A-Z]{2}$/.test(data.country)) errors.country = 'Choose the country you’re paid in.';
  if (data.sells.length < 10) errors.sells = 'Tell us what you sell, in a sentence or two.';
  if (settings.sellers.terms_url && input.terms !== true) errors.terms = 'Agree to the seller terms to apply.';
  // nobody at the store sees an automatic approval; on the others they're told about the shop with the same name
  if (settings.sellers.auto_approve && !errors.shop_name && await nameTaken(swell, data.shop_name)) errors.shop_name = NAME_TAKEN;
  if (Object.keys(errors).length) return { errors };

  const status = settings.sellers.auto_approve ? 'approved' : 'new';
  const made = await swell.post(APPLICATIONS, {
    account_id: accountId, ...data, storefront_url: site, status: 'new', ...(settings.sellers.terms_url ? { terms_accepted: new Date(now).toISOString() } : {}),
  });
  // in a second write, so the approval is its own event whoever approves
  if (status === 'approved') await swell.put(`${APPLICATIONS}/${made.id}`, { status, reviewed_by: 'automatic', date_reviewed: new Date(now).toISOString() });
  return { status };
}

// ---- becoming a seller ----

// A free slug: the name, then with 2, 3… Sellers' slugs are unique, and a page's is unique among categories.
async function freeSlug(swell: StoreApi, name: string): Promise<string> {
  const base = slugify(name) || 'shop';
  const options = [base, ...Array.from({ length: 30 }, (_, i) => `${base}-${i + 2}`)];
  const [sellers, categories] = await Promise.all([
    swell.get(SELLERS, { where: { slug: { $in: options } }, limit: 100, fields: 'slug' }),
    swell.get('/categories', { where: { slug: { $in: options } }, limit: 100, fields: 'slug' }),
  ]);
  const taken = new Set([...resultsOf(sellers), ...resultsOf(categories)].map((r) => r.slug));
  return options.find((o) => !taken.has(o)) ?? `${base}-${Date.now().toString(36)}`;
}

// A free start for the seller's SKUs. It has no hyphen, so a SKU in the store can be read one way only: NORTH-PIER-1 could
// be PIER-1 of a shop called North.
async function freePrefix(swell: StoreApi, slug: string): Promise<string> {
  const base = slug.replace(/-/g, '').toUpperCase().slice(0, 24);
  const options = [base, ...Array.from({ length: 30 }, (_, i) => `${base}${i + 2}`)];
  const taken = new Set(resultsOf(await swell.get(SELLERS, { where: { sku_prefix: { $in: options } }, limit: 100, fields: 'sku_prefix' })).map((r) => r.sku_prefix));
  return options.find((o) => !taken.has(o)) ?? `${base}${Date.now().toString(36).toUpperCase()}`;
}

async function sellersRoot(swell: StoreApi): Promise<string> {
  const find = () => swell.get('/categories', { where: { [`$app.${APP_ID}.sellers_root`]: true }, sort: 'date_created asc', limit: 1, fields: 'id' }).then((r) => resultsOf(r)[0]);
  // off the store's menus: the theme shows sellers its own way
  const make = (slug: string) => swell.post('/categories', { name: 'Sellers', slug, active: true, navigation: false, theme_template: 'sellers', $app: { [APP_ID]: { sellers_root: true } } });
  const found = await find();
  if (found) return String(found.id);
  try {
    return String((await make('sellers')).id);
  } catch (err) {
    if (!isDuplicate(err, 'slug')) throw err;
    // another seller approved in the same second made it, or the store has a page of its own there
    return String((await find() ?? await make('marketplace-sellers')).id);
  }
}

// The attribute that puts "Sold by" on cards, carts, orders and filters
export async function ensureSoldBy(swell: StoreApi): Promise<void> {
  const found = await swell.get('/attributes/sold_by').catch(() => null);
  if (isObj(found) && found.id) {
    if (found.visible !== true || found.filterable !== true) await swell.put('/attributes/sold_by', { visible: true, filterable: true });
    return;
  }
  try {
    await swell.post('/attributes', { id: 'sold_by', name: 'Sold by', type: 'short_text', visible: true, filterable: true, searchable: true });
  } catch (err) {
    if (!isDuplicate(err, 'id')) throw err;
  }
}

// Makes the seller of an approved application, once however often it runs: the account and the application are unique
export async function createSeller(swell: StoreApi, application: Obj): Promise<Obj> {
  let seller = await sellerOfAccount(swell, application.account_id);
  for (let tries = 0; !seller && tries < 3; tries++) {
    const slug = await freeSlug(swell, String(application.shop_name));
    try {
      seller = await swell.post(SELLERS, {
        name: application.shop_name, slug, sku_prefix: await freePrefix(swell, slug), status: 'setup', account_id: application.account_id, application_id: application.id,
        email: application.email, contact_name: application.contact_name, phone: application.phone, country: application.country, ships_from: application.ships_from ?? null,
        terms_accepted: application.terms_accepted ?? null, storefront_url: application.storefront_url ?? null,
      });
    } catch (err) {
      // approved twice at once, or another shop took the address or the prefix a moment ago: the next ones are free
      if (!['account_id', 'application_id', 'slug', 'sku_prefix'].some((f) => isDuplicate(err, f))) throw err;
      seller = await sellerOfAccount(swell, application.account_id);
    }
  }
  if (!seller) throw new Error('The seller could not be created');
  const [done] = await Promise.all([withSeller(swell, String(seller.id), (s) => ensurePage(swell, s!)), application.seller_id ? null : swell.put(`${APPLICATIONS}/${application.id}`, { seller_id: seller.id })]);
  return done;
}

// Away sellers keep their page: it says when they're back
const showsPage = (status: unknown) => status === 'active' || status === 'away';

// The seller's page: a category under Sellers with the theme's seller template
export async function ensurePage(swell: StoreApi, seller: Obj): Promise<Obj> {
  const [, mine, root] = await Promise.all([
    ensureSoldBy(swell),
    seller.category_id ? null : swell.get('/categories', { where: { [`$app.${APP_ID}.seller_id`]: seller.id }, limit: 1, fields: 'id,slug' }).then((r) => resultsOf(r)[0]),
    seller.category_id ? '' : sellersRoot(swell),
  ]);
  if (seller.category_id) return seller;
  const make = (slug: string) => swell.post('/categories', {
    name: seller.name, slug, parent_id: root, active: showsPage(seller.status), navigation: false, theme_template: 'seller', $app: { [APP_ID]: { seller_id: seller.id } },
  });
  const page = mine ?? await make(seller.slug).catch((err) => {
    if (!isDuplicate(err, 'slug')) throw err;
    return make(`${seller.slug}-${String(seller.id).slice(-6)}`); // the store has a page of its own there by now
  });
  return swell.put(`${SELLERS}/${seller.id}`, { category_id: page.id, slug: page.slug });
}

// ---- the shop's state ----

export const canSell = (seller: Obj, settings: AppSettings) => !settings.stripe.require_ready || seller.stripe?.ready === true;
export const isOpen = (seller: Obj) => seller.status === 'active';
// What a seller's listings depend on. When it changes, every listing is looked at again.
export const listingsState = (seller: Obj) => `${isOpen(seller) ? 'open' : 'closed'}:${seller.name}`;

// One change at a time to whether a shop is open, each from how the shop stands by then: a seller coming back mustn't undo
// the store closing them. Throws Busy (./lock) when another change takes too long.
export const withSeller = <T>(swell: StoreApi, id: string, work: (seller: Obj | null) => Promise<T>): Promise<T> => withLock(swell, `seller:${id}`, async () => {
  const seller = await swell.get(`${SELLERS}/${id}`);
  return work(isObj(seller) && seller.id ? seller : null);
});

const CLOSED = ['suspended', 'closed'];

// Run on every change of a seller: opens a shop that has all it needs, keeps its page in line, queues its listings
export const syncSeller = (swell: StoreApi, settings: AppSettings, id: string, now: number): Promise<void> => withSeller(swell, id, async (seller) => {
  if (!seller) return;
  const change: Obj = {};
  if (seller.status === 'setup' && canSell(seller, settings)) Object.assign(change, { status: 'active', date_active: seller.date_active ?? new Date(now).toISOString() });
  const next = { ...seller, ...change };
  if (next.status !== 'away' && (seller.away_until || seller.away_message)) Object.assign(change, { away_until: null, away_message: null });
  if (listingsState(next) !== seller.listings_state) change.listings_sync_at = new Date(now).toISOString();
  if (seller.category_id) {
    const page = await swell.get(`/categories/${seller.category_id}`);
    const active = showsPage(next.status);
    if (isObj(page)) {
      if (page.name !== next.name || page.active !== active) await swell.put(`/categories/${seller.category_id}`, { name: next.name, active });
    } else if (!CLOSED.includes(next.status)) {
      // the store deleted it: a new one, with all the seller's listings
      await ensurePage(swell, { ...next, category_id: null });
      Object.assign(change, { listings_state: null, listings_sync_at: new Date(now).toISOString() });
    }
  }
  if (Object.keys(change).length) await swell.put(`${SELLERS}/${id}`, change);
});

// The pages of all sellers
export const sellerPages = (swell: StoreApi) => readAll(swell, '/categories', { where: { [`$app.${APP_ID}.seller_id`]: { $exists: true } }, sort: 'id asc', fields: 'id,slug' });

const syncSome = (swell: StoreApi, settings: AppSettings, sellers: readonly Obj[], now: number) =>
  mapLimit(sellers, 10, (s) => syncSeller(swell, settings, String(s.id), now).catch((err) => console.error(`seller desk: seller ${s.id}: ${errorText(err)}`)));

// Once a day: opens approved shops that can sell by now. Nothing tells the app when the store changes a setting.
export async function openWaiting(swell: StoreApi, settings: AppSettings, now: number): Promise<void> {
  const where = { status: 'setup', ...(settings.stripe.require_ready ? { 'stripe.ready': true } : {}) };
  await syncSome(swell, settings, resultsOf(await swell.get(SELLERS, { where, sort: 'date_created asc', limit: 100, fields: 'id' })), now);
}

// Once a day: a new page for shops whose page the store deleted. The app doesn't hear of that either.
export async function remakePages(swell: StoreApi, settings: AppSettings, now: number): Promise<void> {
  const [sellers, pages] = await Promise.all([
    readAll(swell, SELLERS, { where: { status: { $nin: CLOSED } }, sort: 'id asc', fields: 'id,category_id' }),
    sellerPages(swell),
  ]);
  const there = new Set(pages.map((p) => String(p.id)));
  await syncSome(swell, settings, sellers.filter((s) => s.category_id && !there.has(String(s.category_id))).slice(0, 100), now);
}

const LISTINGS_BATCH = 50;

// Brings a seller's listings in line with the shop: on sale only while it's open, under its current name, on its page.
// Works a batch at a time from what is still wrong, so it can stop anywhere and go on later. One run at a time: two of
// them, for a shop that closed and opened again, would each undo the other's work.
export async function syncListings(swell: StoreApi, { id }: Obj): Promise<{ more: boolean }> {
  try {
    return await withLock(swell, `listings:${id}`, async () => {
      // Until the last batch the listings are in no one state, so whatever changes the shop from here on queues another run.
      // The write answers with the shop as it is at that moment.
      const seller = await swell.put(`${SELLERS}/${id}`, { listings_state: null });
      const open = isOpen(seller);
      const page = open && seller.category_id ? String(seller.category_id) : '';
      const at = `$app.${APP_ID}`;
      const wrong = resultsOf(await swell.get('/products', {
        where: {
          [`${at}.seller_id`]: id,
          $or: [
            { 'attributes.sold_by': { $ne: seller.name } },
            ...(open ? [{ [`${at}.listing_status`]: 'live', active: { $ne: true } }] : [{ active: true }]),
            ...(page ? [{ 'category_index.id': { $ne: page } }] : []), // the page is a new one
          ],
        },
        limit: LISTINGS_BATCH + 1, fields: 'id,active,attributes,category_index,$app',
      }));
      await mapLimit(wrong.slice(0, LISTINGS_BATCH), 10, async (p) => {
        if (page && !(p.category_index?.id ?? []).some((c: unknown) => String(c) === page)) {
          await swell.post('/categories:products', { parent_id: page, product_id: p.id }).catch((err) => { if (!isDuplicate(err, 'product_id')) throw err; });
        }
        const put = (more: Obj) => swell.put(`/products/${p.id}`, { ...more, attributes: { sold_by: seller.name } });
        if (!open) return put({ active: false });
        // whether it's on sale is written only when that's what is wrong, and as it stands by then: the store may have approved
        // it or taken it down since the batch was read
        if (p.active === true || appOf(p).listing_status !== 'live') return put({});
        await withLock(swell, `listing:${p.id}`, async () => put(appOf(await swell.get(`/products/${p.id}`, { fields: 'id,$app' })).listing_status === 'live' ? { active: true } : {}));
      });
      if (wrong.length > LISTINGS_BATCH) return { more: true };
      await swell.put(`${SELLERS}/${id}`, { listings_state: listingsState(seller) });
      return { more: false };
    });
  } catch (err) {
    if (err instanceof Busy) return { more: true };
    throw err;
  }
}

// ---- the shop page's words ----

export function profileOf(input: Obj): Answer<{ data: Obj }> {
  const errors: Record<string, string> = {};
  const data: Obj = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  if (has('name')) {
    data.name = oneLine(input.name, 80);
    if (visible(data.name).length < 2) errors.name = 'Enter your shop’s name.';
  }
  if (has('email')) {
    data.email = oneLine(input.email, 254).toLowerCase();
    if (!isEmail(data.email)) errors.email = 'Enter an email address.';
  }
  for (const [k, max] of [['contact_name', 120], ['phone', 40], ['ships_from', 120], ['specialty', 60]] as const) if (has(k)) data[k] = oneLine(input[k], max) || null;
  for (const [k, max] of [['about', 4000], ['shipping_policy', 3000], ['returns_policy', 3000]] as const) if (has(k)) data[k] = multiLine(input[k], max) || null;
  if (has('handling_days')) {
    const days = oneLine(String(input.handling_days ?? ''), 10);
    if (!/^\d+$/.test(days) || Number(days) > 60) errors.handling_days = 'Enter a number of days from 0 to 60.';
    else data.handling_days = Number(days);
  }
  for (const k of ['logo', 'banner'] as const) {
    if (!has(k)) continue;
    if (input[k] === null) data[k] = null;
    else if (isObj(input[k]) && isRecordId(input[k].id)) data[k] = { id: input[k].id };
    else errors[k] = 'Add the picture again.';
  }
  return Object.keys(errors).length ? { errors } : { data };
}

// Going away until a day, or coming back. The seller area sends the moment that day starts for the seller.
export function awayOf(input: Obj, now: number): Answer<{ data: Obj }> {
  if (input.away !== true) return { data: { status: 'active', away_until: null, away_message: null } };
  const until = Date.parse(oneLine(input.until, 30));
  if (!Number.isFinite(until) || until <= now) return { errors: { until: 'Choose the day you’re back, from tomorrow on.' } };
  if (until > now + 366 * 24 * 60 * 60 * 1000) return { errors: { until: 'Choose a day within a year.' } };
  return { data: { status: 'away', away_until: new Date(until).toISOString(), away_message: oneLine(input.message, 300) || null } };
}
