import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncProduct } from '../../functions/lib/listings';
import { awayOf, createSeller, isEmail, nameTaken, openWaiting, profileOf, remakePages, submitApplication, syncListings, syncSeller } from '../../functions/lib/sellers';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import sellerListings from '../../functions/seller-listings';
import sellerReturn from '../../functions/seller-return';
import { fakeSwell, requestFor, type FakeOptions } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const ACC = 'a'.repeat(24);
const APPS = 'apps/seller_desk/applications';
const SELLERS = 'apps/seller_desk/sellers';
const FORM = { shop_name: 'Café Noé', contact_name: 'Noé', email: 'Noe@Example.com', country: 'fr', sells: 'Hand-roasted coffee beans.', website: 'noe.example.com' };

const LOCKS = 'apps/seller_desk/locks';

function setup(db: Obj = {}, settings: Obj = {}, on?: FakeOptions['fail']) {
  const fake = fakeSwell({ db, fail: on });
  const swell = functionsApi(fake.swell);
  return { fake, swell, settings: readSettings(settings), all: (n: string) => fake.db[n] ?? [] };
}

describe('applying', () => {
  it('needs an account, then takes a complete form once', async () => {
    const t = setup();
    expect((await submitApplication(t.swell, t.settings, null, FORM, NOW)).errors).toBeTruthy();
    expect(Object.keys((await submitApplication(t.swell, t.settings, ACC, { shop_name: 'X', website: 'javascript:alert(1)', email: 'no' }, NOW)).errors!).sort()).toEqual(['contact_name', 'country', 'email', 'sells', 'shop_name', 'website']);
    expect(await submitApplication(t.swell, t.settings, ACC, FORM, NOW)).toEqual({ status: 'new' });
    expect(await submitApplication(t.swell, t.settings, ACC, FORM, NOW)).toEqual({ status: 'new' });
    expect(t.all(APPS)).toHaveLength(1);
    expect(t.all(APPS)[0]).toMatchObject({ email: 'noe@example.com', country: 'FR', website: 'https://noe.example.com/', status: 'new' });
  });
  it('is one application when it’s sent twice, at once or before the shop is made', async () => {
    const t = setup();
    await Promise.all([1, 2].map(() => submitApplication(t.swell, t.settings, ACC, FORM, NOW)));
    expect(t.all(APPS)).toHaveLength(1);
    const auto = setup({}, { sellers: { auto_approve: true } });
    for (let i = 0; i < 2; i++) expect(await submitApplication(auto.swell, auto.settings, ACC, FORM, NOW)).toEqual({ status: 'approved' });
    expect(auto.all(APPS)).toHaveLength(1);
  });
  it('takes only an email address Swell can save', () => {
    for (const v of ['noe@example.com', "o'brien+shop@mail.example.co.uk", 'a_b@x-y.io']) expect(isEmail(v), v).toBe(true);
    for (const v of ['noé@example.com', 'noe@café.fr', 'a@b_c.com', 'a[b@example.com', 'a@-b.com', 'a@b..com', 'a@b', 'a b@example.com', '']) expect(isEmail(v), v).toBe(false);
  });
  it('follows the settings: closed, terms, automatic approval', async () => {
    const closed = setup({}, { sellers: { applications: false } });
    expect((await submitApplication(closed.swell, closed.settings, ACC, FORM, NOW)).errors).toBeTruthy();
    const t = setup({}, { sellers: { auto_approve: true, terms_url: '/pages/seller-terms' } });
    expect((await submitApplication(t.swell, t.settings, ACC, FORM, NOW)).errors).toHaveProperty('terms');
    expect(await submitApplication(t.swell, t.settings, ACC, { ...FORM, terms: true }, NOW)).toEqual({ status: 'approved' });
    expect(t.all(APPS)[0]).toMatchObject({ status: 'approved', reviewed_by: 'automatic', terms_accepted: new Date(NOW).toISOString() });
  });
  it('can’t open a second shop of the same name when nobody at the store looks', async () => {
    const shops = { [SELLERS]: [{ id: 'b'.repeat(24), name: 'Cafe-Noé!', status: 'closed' }] };
    const auto = setup(shops, { sellers: { auto_approve: true } });
    expect((await submitApplication(auto.swell, auto.settings, ACC, FORM, NOW)).errors).toEqual({ shop_name: expect.stringMatching(/has this name/) });
    expect(auto.all(APPS)).toHaveLength(0);
    // the store decides on the others, and is told
    const asked = setup(shops);
    expect(await submitApplication(asked.swell, asked.settings, ACC, FORM, NOW)).toEqual({ status: 'new' });
  });
});

describe('a shop’s name', () => {
  const t = () => setup({ [SELLERS]: [{ id: 'b'.repeat(24), name: 'North Pier' }, { id: 'c'.repeat(24), name: '海の店' }, { id: 'd'.repeat(24), name: '⚓' }] });
  it('is another’s also when only its letter case, accents or signs differ', async () => {
    for (const name of ['North Pier', 'NORTH  pier', 'North-Pier', 'Nörth Pier.', '海の店', '⚓']) expect(await nameTaken(t().swell, name), name).toBe(true);
    for (const name of ['North Pier Two', 'North', '海の家', '⚓⚓']) expect(await nameTaken(t().swell, name), name).toBe(false);
  });
  it('is another’s when only what nobody sees differs, and isn’t made of that alone', async () => {
    for (const name of ['North Pier\uFE0F', 'North Pier\u3164', 'North\u200b Pier', '\u2066North Pier\u2069', '⚓\uFE0F']) expect(await nameTaken(t().swell, name), JSON.stringify(name)).toBe(true);
    expect(await nameTaken(setup({ [SELLERS]: [{ id: 'b'.repeat(24), name: '❤️❤️' }] }).swell, '⚓️⚓️')).toBe(false);
    for (const name of ['\u200b\u200b', '\u3164\u3164', '\u2800\u2800']) expect(profileOf({ name }).errors, JSON.stringify(name)).toHaveProperty('name');
    expect(profileOf({ name: '！！！' })).toEqual({ data: { name: '！！！' } });
  });
  it('is the seller’s own to change a little', async () => {
    expect(await nameTaken(t().swell, 'North-Pier', 'b'.repeat(24))).toBe(false);
  });
  it('is looked for among all the shops', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => ({ id: String(i).padStart(24, '0'), name: `Shop ${i}` }));
    expect(await nameTaken(setup({ [SELLERS]: many }).swell, 'shop 1000')).toBe(true);
  });
});

describe('becoming a seller', () => {
  const application = { id: 'c'.repeat(24), account_id: ACC, shop_name: 'Café Noé', email: 'noe@example.com', country: 'FR' };
  it('makes one shop and one page, however often it runs', async () => {
    const t = setup({ [APPS]: [application], categories: [{ id: 'd'.repeat(24), slug: 'cafe-noe', name: 'Coffee' }] });
    const seller = await createSeller(t.swell, application);
    await createSeller(t.swell, application);
    await Promise.all([createSeller(t.swell, application), createSeller(t.swell, application)]);
    expect(t.all(SELLERS)).toHaveLength(1);
    expect(seller).toMatchObject({ name: 'Café Noé', slug: 'cafe-noe-2', sku_prefix: 'CAFENOE2', status: 'setup' });
    const [root, page] = t.all('categories').slice(1);
    expect(root).toMatchObject({ slug: 'sellers', $app: { seller_desk: { sellers_root: true } } });
    expect(page).toMatchObject({ slug: 'cafe-noe-2', parent_id: root!.id, active: false, theme_template: 'seller' });
    expect(t.all('categories')).toHaveLength(3);
    expect(t.all(APPS)[0]).toMatchObject({ seller_id: seller.id });
    expect(t.all('attributes')).toMatchObject([{ id: 'sold_by', visible: true, filterable: true }]);
  });
  const make = (t: ReturnType<typeof setup>, n: string, shop_name: string) => createSeller(t.swell, { id: n.repeat(24), account_id: n.repeat(24), shop_name, email: `${n}@example.com`, country: 'US' });
  const applied = { [APPS]: ['a', 'b', 'c'].map((n) => ({ id: n.repeat(24) })) };
  it('gives every shop its own start of a SKU, which no other shop’s SKU can look like', async () => {
    const t = setup(applied);
    const prefixes = [(await make(t, 'a', 'The Old Lighthouse Trading Company')).sku_prefix, (await make(t, 'b', 'The Old Lighthouse Trading Post')).sku_prefix, (await make(t, 'c', 'North Pier')).sku_prefix];
    expect(prefixes).toEqual(['THEOLDLIGHTHOUSETRADINGC', 'THEOLDLIGHTHOUSETRADINGP', 'NORTHPIER']);
    const same = setup(applied);
    expect([(await make(same, 'a', 'The Old Lighthouse Trading Post One')).sku_prefix, (await make(same, 'b', 'The Old Lighthouse Trading Post Two')).sku_prefix]).toEqual(['THEOLDLIGHTHOUSETRADINGP', 'THEOLDLIGHTHOUSETRADINGP2']);
  });
  it('makes both of two shops with one name approved at the same moment', async () => {
    const t = setup(applied);
    const [one, two] = await Promise.all([make(t, 'a', 'North Pier'), make(t, 'b', 'North Pier')]);
    expect([one.slug, two.slug].sort()).toEqual(['north-pier', 'north-pier-2']);
    // Swell refuses a prefix that was taken since it was looked up
    let refused = 0;
    const late = setup(applied, {}, (method, url) => (method === 'POST' && url.endsWith('/sellers') && !refused++ ? Object.assign(new Error('Invalid'), { status: 400, body: { sku_prefix: { code: 'UNIQUE' } } }) : null));
    expect(await make(late, 'a', 'North Pier')).toMatchObject({ status: 'setup', category_id: expect.any(String) });
    expect(late.all(SELLERS)).toHaveLength(1);
  });
  it('makes one shop and one page of two applications of one person approved at the same moment', async () => {
    const both = ['c', 'd'].map((n) => ({ ...application, shop_name: 'Kelp', id: n.repeat(24) }));
    const t = setup({ [APPS]: both });
    await Promise.all(both.map((a) => createSeller(t.swell, a)));
    expect(t.all(SELLERS)).toHaveLength(1);
    expect(t.all('categories').filter((c) => c.theme_template === 'seller')).toHaveLength(1);
  });
  it('gives shops with no Latin letters in their name an address and a start of a SKU too', async () => {
    const t = setup(applied);
    const made = [await make(t, 'a', '株式会社'), await make(t, 'b', '！！！')];
    expect(made.map((s) => [s.slug, s.sku_prefix])).toEqual([['shop', 'SHOP'], ['shop-2', 'SHOP2']]);
  });
});

describe('the shop’s state', () => {
  const base = { id: 'b'.repeat(24), name: 'North Pier', status: 'setup', category_id: 'e'.repeat(24) };
  const page = { id: 'e'.repeat(24), name: 'North Pier', active: false };
  const p = (id: string, listing_status: string, active: boolean, more: Obj = {}) => ({ id, active, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { seller_id: base.id, listing_status } }, ...more });

  it('opens once Stripe can pay the seller, or right away when the store doesn’t ask for that', async () => {
    const t = setup({ [SELLERS]: [base], categories: [page] });
    await syncSeller(t.swell, t.settings, base.id, NOW);
    expect(t.all(SELLERS)[0]!.status).toBe('setup');
    Object.assign(t.all(SELLERS)[0]!, { stripe: { ready: true } });
    await syncSeller(t.swell, t.settings, base.id, NOW);
    expect(t.all(SELLERS)[0]).toMatchObject({ status: 'active', date_active: new Date(NOW).toISOString(), listings_sync_at: new Date(NOW).toISOString() });
    expect(t.all('categories')[0]!.active).toBe(true);
    const free = setup({ [SELLERS]: [base], categories: [page] }, { stripe: { require_ready: false } });
    await syncSeller(free.swell, free.settings, base.id, NOW);
    expect(free.all(SELLERS)[0]!.status).toBe('active');
  });
  it('opens waiting shops when the store changes what they need', async () => {
    const shops = { [SELLERS]: [{ ...base, id: '1'.repeat(24) }, { ...base, id: '2'.repeat(24), stripe: { ready: true } }, { ...base, id: '3'.repeat(24), status: 'suspended' }], categories: [page] };
    const statuses = async (settings: Obj) => { const t = setup(shops, settings); await openWaiting(t.swell, t.settings, NOW); return t.all(SELLERS).map((s) => s.status); };
    expect(await statuses({})).toEqual(['setup', 'active', 'suspended']);
    expect(await statuses({ stripe: { require_ready: false } })).toEqual(['active', 'active', 'suspended']);
  });
  it('opens the others when one of them can’t be saved', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = setup({ [SELLERS]: [{ ...base, id: '1'.repeat(24) }, { ...base, id: '2'.repeat(24) }], categories: [page] }, { stripe: { require_ready: false } }, (method, url) => (method === 'PUT' && url.endsWith(`/sellers/${'1'.repeat(24)}`) ? new Error('too slow') : null));
    await openWaiting(t.swell, t.settings, NOW);
    expect(t.all(SELLERS).map((s) => s.status)).toEqual(['setup', 'active']);
    expect(log).toHaveBeenCalledOnce();
  });
  it('keeps an away shop’s page up, since it says when they’re back', async () => {
    const t = setup({ [SELLERS]: [{ ...base, status: 'away', away_until: '2027-02-01T05:00:00.000Z' }], categories: [{ ...page, active: true }] });
    await syncSeller(t.swell, t.settings, base.id, NOW);
    expect(t.all('categories')[0]!.active).toBe(true);
  });
  it('opens an away shop on the day they said, unless the store closed it by then', async () => {
    const away = { ...base, status: 'away', away_until: '2020-01-01T05:00:00.000Z', away_message: 'Sailing' };
    const back = async (t: ReturnType<typeof setup>) => { await sellerReturn(requestFor(t.fake, { id: base.id }) as any); return t.all(SELLERS)[0]!; };
    expect(await back(setup({ [SELLERS]: [away] }))).toMatchObject({ status: 'active', away_until: null, away_message: null });
    expect(await back(setup({ [SELLERS]: [{ ...away, away_until: '2999-01-01T05:00:00.000Z' }] }))).toMatchObject({ status: 'away' });
    // the store is closing them at this very moment
    const t = setup({ [SELLERS]: [away], [LOCKS]: [{ id: 'l1', key: `seller:${base.id}`, date_created: new Date().toISOString() }] });
    const seller = back(t);
    await new Promise((r) => setTimeout(r, 20));
    t.all(SELLERS)[0]!.status = 'closed';
    t.all(LOCKS).length = 0;
    expect(await seller).toMatchObject({ status: 'closed' });
    expect(t.fake.writes(`/${SELLERS}`)).toHaveLength(0);
  });
  it('takes listings down and brings back only those that were on sale', async () => {
    const t = setup({ [SELLERS]: [{ ...base, status: 'away' }], products: [p('1', 'live', true), p('2', 'draft', false), p('3', 'live', true), { id: '9', active: true }] });
    const seller = () => t.all(SELLERS)[0]!;
    await syncListings(t.swell, seller());
    expect(t.all('products').map((x) => x.active)).toEqual([false, false, false, true]);
    Object.assign(seller(), { status: 'active', name: 'South Pier' });
    expect(await syncListings(t.swell, seller())).toEqual({ more: false });
    expect(t.all('products').map((x) => [x.active, x.attributes?.sold_by])).toEqual([[true, 'South Pier'], [false, 'South Pier'], [true, 'South Pier'], [true, undefined]]);
    expect(seller().listings_state).toBe('open:South Pier');
  });
  it('works through a large shop in batches', async () => {
    const t = setup({ [SELLERS]: [{ ...base, status: 'suspended' }], products: Array.from({ length: 120 }, (_, i) => p(`p${i}`, 'live', true)) });
    let runs = 0;
    while ((await syncListings(t.swell, t.all(SELLERS)[0]!)).more) runs += 1;
    expect(runs).toBe(2);
    expect(t.all('products').some((x) => x.active)).toBe(false);
  });
});

describe('a shop that changes while its listings are being changed', () => {
  const [A, PAGE] = ['b'.repeat(24), 'e'.repeat(24)];
  const free = { stripe: { require_ready: false } };
  const shop = (n: number, on?: FakeOptions['fail']) => {
    const t = setup({
      [SELLERS]: [{ id: A, name: 'North Pier', slug: 'north-pier', status: 'active', category_id: PAGE, listings_state: 'open:North Pier' }], categories: [{ id: PAGE, name: 'North Pier', active: true }],
      products: Array.from({ length: n }, (_, i) => ({ id: String(i + 1).padStart(24, '0'), name: `Item ${i}`, active: true, attributes: { sold_by: 'North Pier' }, category_index: { id: [PAGE] }, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } })),
    }, free, on);
    const seller = () => t.all(SELLERS)[0]!;
    const run = () => sellerListings(requestFor(t.fake, { id: A }) as any);
    // the seller is changed, and Swell tells the app
    const change = (to: Obj) => { Object.assign(seller(), to); return syncSeller(t.swell, t.settings, A, NOW); };
    // the runs that are queued by now
    const settle = async () => { for (let i = 0; i < 5 && seller().listings_sync_at; i++) { seller().listings_sync_at = null; await run(); } };
    return { ...t, seller, run, change, settle, off: () => t.all('products').filter((p) => p.active !== true).length };
  };
  it('has all its listings on sale when it opens again halfway', async () => {
    const t = shop(60);
    await t.change({ status: 'away', away_until: '2027-02-01T05:00:00.000Z' });
    await t.run();
    expect(t.off()).toBe(50);
    await t.change({ status: 'active' });
    for (const p of t.all('products')) await syncProduct(t.swell, { ...p }); // their own events mustn't read this as the store taking them down
    await t.settle();
    expect(t.off()).toBe(0);
    expect(t.all('products').some((p) => p.$app.seller_desk.hidden_by)).toBe(false);
    expect(t.seller().listings_state).toBe('open:North Pier');
  });
  it('is right in the end when it opens again during a run, and the next run starts before that one is done', async () => {
    let halfway: (() => void) | null = null;
    const t = shop(8, (method, url) => { if (method === 'PUT' && url.startsWith('/products/')) { halfway?.(); halfway = null; } return null; });
    await t.change({ status: 'away' });
    let opened: Promise<unknown> = Promise.resolve();
    halfway = () => { opened = t.change({ status: 'active' }).then(t.run); };
    await t.run();
    await opened;
    expect(t.off()).toBe(0);
    expect(t.seller().listings_state).toBe('open:North Pier');
    await t.change({ status: 'suspended' });
    await t.settle();
    expect(t.off()).toBe(8);
  });
  it('has its own name on every listing when a typo is put right halfway', async () => {
    const t = shop(60);
    await t.change({ name: 'North Peer' });
    await t.run();
    await t.change({ name: 'North Pier' });
    await t.settle();
    expect(new Set(t.all('products').map((p) => p.attributes.sold_by))).toEqual(new Set(['North Pier']));
  });
  it('leaves a listing as the store decides on it meanwhile', async () => {
    // more than are changed at once: the store gets to the last one after it was read, and before its turn
    const meanwhile = (to: Obj) => {
      const t = shop(20, (method, url) => {
        const last = t.all('products')[19]!;
        if (method === 'PUT' && url === `/products/${t.all('products')[0]!.id}`) { last.active = to.active; Object.assign(last.$app.seller_desk, to.app); }
        return null;
      });
      return { t, last: t.all('products')[19]! };
    };
    const taken = meanwhile({ active: false, app: { listing_status: 'hidden', hidden_by: 'store' } });
    for (const p of taken.t.all('products')) p.active = false;
    taken.t.seller().listings_state = 'closed:North Pier';
    await taken.t.run();
    await syncProduct(taken.t.swell, { ...taken.last }); // a listing that is on sale and hidden would be read as shown again
    expect(taken.last).toMatchObject({ active: false, $app: { seller_desk: { listing_status: 'hidden', hidden_by: 'store' } } });
    expect(taken.t.off()).toBe(1);

    const approved = meanwhile({ active: true, app: { listing_status: 'live' } });
    Object.assign(approved.last, { active: false });
    approved.last.$app.seller_desk.listing_status = 'in_review';
    await approved.t.change({ name: 'South Pier' });
    await approved.t.run();
    expect(approved.last).toMatchObject({ active: true, attributes: { sold_by: 'South Pier' }, $app: { seller_desk: { listing_status: 'live' } } });
  });
  it('waits for its turn, and tries again a second later when that takes long', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const t = shop(3);
      t.fake.db[LOCKS] = [{ id: 'l1', key: `listings:${A}`, date_created: new Date(NOW).toISOString() }];
      await t.change({ status: 'away' });
      const run = t.run();
      await vi.advanceTimersByTimeAsync(4000);
      await run;
      expect(t.off()).toBe(0);
      expect(Date.parse(t.seller().listings_sync_at)).toBeGreaterThan(Date.now());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a page the store deleted', () => {
  const [A, GONE] = ['b'.repeat(24), 'e'.repeat(24)];
  const seller = (more: Obj = {}) => ({ id: A, name: 'North Pier', slug: 'north-pier', status: 'active', category_id: GONE, listings_state: 'open:North Pier', ...more });
  const products = ['1', '2'].map((n) => ({ id: n.repeat(24), active: true, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } }));
  it('is made again, with the seller’s listings on it', async () => {
    const t = setup({ [SELLERS]: [seller()], products });
    await syncSeller(t.swell, t.settings, A, NOW);
    const page = t.all('categories').find((c) => c.theme_template === 'seller')!;
    expect(page).toMatchObject({ slug: 'north-pier', active: true, $app: { seller_desk: { seller_id: A } } });
    expect(t.all(SELLERS)[0]).toMatchObject({ category_id: page.id, listings_sync_at: new Date(NOW).toISOString() });
    await sellerListings(requestFor(t.fake, { id: A }) as any);
    expect(t.all('categories:products').map((l) => [l.parent_id, l.product_id])).toEqual(products.map((p) => [page.id, p.id]));
    expect(t.all(SELLERS)[0]!.listings_state).toBe('open:North Pier');
  });
  it('gets another address when the store uses the old one itself', async () => {
    const t = setup({ [SELLERS]: [seller()], categories: [{ id: 'd'.repeat(24), slug: 'north-pier', name: 'The pier' }] });
    await syncSeller(t.swell, t.settings, A, NOW);
    const page = t.all('categories').find((c) => c.theme_template === 'seller')!;
    expect(page.slug).toBe('north-pier-bbbbbb');
    expect(t.all(SELLERS)[0]).toMatchObject({ category_id: page.id, slug: page.slug });
  });
  it('isn’t made for a closed shop, or because it couldn’t be read', async () => {
    const closed = setup({ [SELLERS]: [seller({ status: 'closed' })] });
    await syncSeller(closed.swell, closed.settings, A, NOW);
    expect(closed.all('categories')).toHaveLength(0);
    const down = setup({ [SELLERS]: [seller()] }, {}, (method, url) => (method === 'GET' && url === `/categories/${GONE}` ? new Error('too slow') : null));
    await expect(syncSeller(down.swell, down.settings, A, NOW)).rejects.toThrow('too slow');
    expect(down.all('categories')).toHaveLength(0);
  });
  it('is found by the daily check', async () => {
    const [B, C, PAGE] = ['c'.repeat(24), 'd'.repeat(24), 'f'.repeat(24)];
    const t = setup({ [SELLERS]: [seller(), seller({ id: B, name: 'Bosun', slug: 'bosun', category_id: PAGE }), seller({ id: C, name: 'Kelp', slug: 'kelp', category_id: undefined })], categories: [{ id: PAGE, name: 'Bosun', slug: 'bosun', active: true, $app: { seller_desk: { seller_id: B } } }] });
    await remakePages(t.swell, t.settings, NOW);
    expect(t.all('categories').filter((c) => c.theme_template === 'seller').map((c) => c.name)).toEqual(['North Pier']);
    expect(t.all(SELLERS)[1]!.category_id).toBe(PAGE);
  });
});

describe('profile and away dates', () => {
  it('cleans what it’s given and refuses what it can’t use', () => {
    expect(profileOf({ name: ' North\u0000 Pier ', about: 'Hi\r\n\r\n\r\n\r\nthere', handling_days: '2', logo: null })).toEqual({ data: { name: 'North Pier', about: 'Hi\n\nthere', handling_days: 2, logo: null } });
    expect(['0', ' 60 ', 7].map((handling_days) => profileOf({ handling_days }).data?.handling_days)).toEqual([0, 60, 7]);
    for (const handling_days of ['2-3', '', null, '1.5', -1, 61, '1e1']) expect(Object.keys(profileOf({ handling_days }).errors ?? {}), String(handling_days)).toEqual(['handling_days']);
    expect(profileOf({ name: '', email: 'x', handling_days: 99, logo: { id: '../x' } }).errors).toEqual({ name: expect.any(String), email: expect.any(String), handling_days: expect.any(String), logo: expect.any(String) });
    expect(profileOf({ status: 'active', commission_rate: 0, stripe: { ready: true }, slug: 'x' })).toEqual({ data: {} });
  });
  it('goes away until a day ahead and comes back', () => {
    expect(awayOf({ away: true, until: '2027-01-20T08:00:00.000Z', message: 'Sailing' }, NOW)).toEqual({ data: { status: 'away', away_until: '2027-01-20T08:00:00.000Z', away_message: 'Sailing' } });
    // half past ten in the evening in California: tomorrow is a day they can choose
    expect(awayOf({ away: true, until: '2027-01-10T00:00:00-08:00' }, Date.parse('2027-01-09T22:30:00-08:00')).data).toMatchObject({ away_until: '2027-01-10T08:00:00.000Z' });
    for (const until of ['2027-01-06T08:00:00.000Z', '', 'soon', '2030-01-01T08:00:00.000Z', null]) expect(awayOf({ away: true, until }, NOW).errors).toHaveProperty('until');
    expect(awayOf({ away: false }, NOW)).toEqual({ data: { status: 'active', away_until: null, away_message: null } });
  });
});

it('keeps its listings on sale when the store closes a shop and opens it again before the app hears of it', async () => {
  const A = 'b'.repeat(24), PAGE = 'e'.repeat(24);
  const fake = fakeSwell({ db: {
    'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', status: 'suspended', category_id: PAGE, listings_state: 'open:North Pier' }],
    categories: [{ id: PAGE, name: 'North Pier', active: true, $app: { seller_desk: { seller_id: A } } }], 'categories:products': [{ id: 'l', parent_id: PAGE, product_id: '1' }],
    products: [{ id: '1', name: 'Lamp', active: true, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } }],
  } });
  const swell = functionsApi(fake.swell);
  const [lamp, seller] = [fake.db.products![0]!, fake.db['apps/seller_desk/sellers']![0]!];
  await syncProduct(swell, { ...lamp }); // an earlier change of the listing, handled just now
  seller.status = 'active';
  await syncSeller(swell, readSettings({ stripe: { require_ready: false } }), A, Date.now());
  await syncProduct(swell, { ...lamp }); // and a later one
  expect(seller.listings_sync_at).toBeUndefined(); // no run of the listings is coming: they have to be right as they are
  expect(lamp).toMatchObject({ active: true, $app: { seller_desk: { listing_status: 'live' } } });
  expect(fake.db['apps/seller_desk/listing-reviews'] ?? []).toHaveLength(0);
});
