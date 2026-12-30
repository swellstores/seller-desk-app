import { afterEach, describe, expect, it, vi } from 'vitest';
import { onTimeOf, openSellers, sellerOfCategory, sellerOfProduct, sellInfo, unavailable } from '../../functions/lib/market';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import guard from '../../functions/order-guard';
import { fakeSwell, newId, requestFor, type FakeOptions } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const id = (c: string) => c.repeat(24);
const [A, B, C, LAMP, ROPE, WRAP, PAGE, DEPT] = [id('a'), id('b'), id('c'), id('1'), id('2'), id('3'), id('e'), id('d')];
const SELLERS = 'apps/seller_desk/sellers';
const pier: Obj = {
  id: A, name: 'North Pier', slug: 'north-pier', status: 'active', category_id: PAGE, date_active: '2026-10-01T00:00:00.000Z', specialty: 'Lamps and rope', ships_from: 'Rockland, Maine', about: 'Brass lamps.', shipping_policy: 'Tracked.', returns_policy: 'Thirty days.',
  logo: { id: 'f1', url: 'https://cdn/logo.png' }, banner: { id: 'f2', url: 'https://cdn/banner.jpg' },
};
const listing = (pid: string, name: string, seller_id: string | null, more: Obj = {}, app: Obj = {}) => ({ id: pid, name, active: true, ...more, $app: { seller_desk: { seller_id, listing_status: 'live', ...app } } });

function setup(over: Obj = {}, db: Obj = {}, options: Partial<FakeOptions> = {}) {
  const fake = fakeSwell({ ...options, db: {
    [SELLERS]: [{ ...pier, ...over }], categories: [{ id: PAGE, slug: 'the-pier', $app: { seller_desk: { seller_id: A } } }, { id: DEPT, slug: 'lighting' }],
    products: [listing(LAMP, 'Lamp', A), listing(ROPE, 'Rope', B), { id: WRAP, name: 'Gift wrap', active: true }], ...db,
  } });
  return { fake, swell: functionsApi(fake.swell) };
}
const store = (settings: Obj = {}) => readSettings(settings);
const shipped = (n: number, on_time: boolean | null, seller_id = A) => Array.from({ length: n }, () => ({ id: newId(), seller_id, on_time }));

describe('how reliably a seller ships', () => {
  const rate = (...orders: Obj[]) => onTimeOf(setup({}, { 'apps/seller_desk/seller-orders': orders }).swell, A);
  it('says nothing until ten orders have shipped', async () => {
    expect(await rate()).toEqual({ shipped: 0, on_time: null });
    expect(await rate(...shipped(9, false))).toEqual({ shipped: 9, on_time: null });
    expect(await rate(...shipped(9, true), ...shipped(1, false))).toEqual({ shipped: 10, on_time: 90 });
  });
  it('never rounds a late order away', async () => {
    expect((await rate(...shipped(999, true), ...shipped(1, false))).on_time).toBe(99);
    expect((await rate(...shipped(10, true))).on_time).toBe(100);
  });
  it('leaves out other sellers, downloads and orders still to ship', async () => {
    expect(await rate(...shipped(10, true), ...shipped(20, false, B), ...shipped(20, null))).toEqual({ shipped: 10, on_time: 100 });
  });
});

describe('a shop on its own page', () => {
  it('tells its story, and how long it takes to ship', async () => {
    expect(await sellerOfCategory(setup().swell, store(), PAGE)).toEqual({
      name: 'North Pier', slug: 'the-pier', logo: 'https://cdn/logo.png', banner: 'https://cdn/banner.jpg', specialty: 'Lamps and rope', ships_from: 'Rockland, Maine', handling_days: 3, since: '2026-10-01T00:00:00.000Z', away: null,
      about: 'Brass lamps.', shipping_policy: 'Tracked.', returns_policy: 'Thirty days.', shipped: 0, on_time: null,
    });
    expect(await sellerOfCategory(setup({ handling_days: 0 }).swell, store(), PAGE)).toMatchObject({ handling_days: 0 });
    expect(await sellerOfCategory(setup().swell, store({ sellers: { handling_days: 5 } }), PAGE)).toMatchObject({ handling_days: 5 });
  });
  it('leaves out what the seller hasn’t written yet', async () => {
    const bare = setup({ logo: null, banner: undefined, specialty: undefined, about: undefined, ships_from: undefined, shipping_policy: undefined, returns_policy: null });
    expect(await sellerOfCategory(bare.swell, store(), PAGE)).toMatchObject({ logo: null, banner: null, specialty: null, about: null, ships_from: null, shipping_policy: null, returns_policy: null });
  });
  it('says when an away shop is back, in its own words', async () => {
    const away = { status: 'away', away_until: '2027-02-01T06:00:00.000Z', away_message: 'Gone sailing' };
    expect(await sellerOfCategory(setup(away).swell, store(), PAGE)).toMatchObject({ away: { until: '2027-02-01T12:00:00.000Z', message: 'Gone sailing' } });
  });
  it('names the day an away shop is back as the seller chose it, wherever they are', async () => {
    // midnight on February 1 in Honolulu, London, Berlin, Tokyo and Auckland
    for (const away_until of ['2027-02-01T10:00:00.000Z', '2027-02-01T00:00:00.000Z', '2027-01-31T23:00:00.000Z', '2027-01-31T15:00:00.000Z', '2027-01-31T11:00:00.000Z']) {
      expect((await sellerOfCategory(setup({ status: 'away', away_until }).swell, store(), PAGE))!.away.until, away_until).toBe('2027-02-01T12:00:00.000Z');
    }
    expect((await sellerOfCategory(setup({ status: 'away' }).swell, store(), PAGE))!.away).toEqual({ until: null, message: null });
  });
  it('shows nothing for a shop that isn’t open, a department, or an address that isn’t one', async () => {
    for (const status of ['setup', 'suspended', 'closed']) expect(await sellerOfCategory(setup({ status }).swell, store(), PAGE)).toBeNull();
    for (const page of [DEPT, id('9'), '../sellers', null, 7]) expect(await sellerOfCategory(setup().swell, store(), page)).toBeNull();
  });
});

describe('who sells a product', () => {
  it('names the seller, with the way to their page', async () => {
    expect(await sellerOfProduct(setup().swell, store(), LAMP)).toMatchObject({ name: 'North Pier', slug: 'the-pier', category_id: PAGE, handling_days: 3, returns_policy: 'Thirty days.', away: null });
    // approved a moment ago: the page is still being made
    expect(await sellerOfProduct(setup({ category_id: null }).swell, store(), LAMP)).toMatchObject({ slug: 'north-pier', category_id: null });
  });
  it('is nobody for the store’s own products, unknown ones, and those of a deleted seller', async () => {
    for (const product of [WRAP, ROPE, id('9'), 'lamp', undefined]) expect(await sellerOfProduct(setup().swell, store(), product)).toBeNull();
  });
  it('shows nothing about a shop that isn’t open', async () => {
    for (const status of ['setup', 'suspended', 'closed']) expect(await sellerOfProduct(setup({ status }).swell, store(), LAMP)).toBeNull();
  });
});

describe('the open shops', () => {
  const shop = (sid: string, name: string, more: Obj = {}) => ({ id: sid, name, slug: name.toLowerCase(), status: 'active', email: `${name}@example.com`, ...more });
  const shops = [shop(A, 'Pier', { date_active: '2026-10-01T00:00:00.000Z', ships_from: 'Maine' }), shop(B, 'Bosun', { date_active: '2026-12-01T00:00:00.000Z', logo: { url: 'https://cdn/b.png' }, banner: { url: 'https://cdn/wide.jpg' }, specialty: 'Deck hardware' }), shop(C, 'Kelp', { date_active: '2026-11-01T00:00:00.000Z' })];
  it('come newest first, with how much each has on sale', async () => {
    const t = setup({}, { [SELLERS]: shops, products: [listing(LAMP, 'Lamp', A), listing(WRAP, 'Lantern', A), listing(ROPE, 'Rope', B), listing(id('4'), 'Net', C), listing(id('5'), 'Draft', B, { active: false }), { id: id('6'), active: true }] });
    expect(await openSellers(t.swell)).toEqual({ count: 3, sellers: [
      { name: 'Bosun', slug: 'bosun', logo: 'https://cdn/b.png', banner: 'https://cdn/wide.jpg', specialty: 'Deck hardware', ships_from: null, listings: 1 }, { name: 'Kelp', slug: 'kelp', logo: null, banner: null, specialty: null, ships_from: null, listings: 1 }, { name: 'Pier', slug: 'pier', logo: null, banner: null, specialty: null, ships_from: 'Maine', listings: 2 },
    ] });
  });
  it('link to their page where it is by now, also when the store changed its address', async () => {
    expect((await openSellers(setup().swell)).sellers).toMatchObject([{ name: 'North Pier', slug: 'the-pier' }]);
  });
  it('leave out shops with nothing to buy, and those that are away or closed', async () => {
    const t = setup({}, { [SELLERS]: [shops[0], { ...shops[1], status: 'away' }, shops[2]], products: [listing(LAMP, 'Lamp', A), listing(ROPE, 'Rope', B), listing(id('4'), 'Net', C, { active: false })] });
    expect(await openSellers(t.swell)).toMatchObject({ count: 1, sellers: [{ name: 'Pier' }] });
  });
  it('are still shown when their listings can’t be counted', async () => {
    const t = setup({}, { [SELLERS]: shops }, { fail: (_, url) => (url === '/products' ? new Error('too slow') : null) });
    expect(await openSellers(t.swell)).toMatchObject({ count: 3, sellers: [{ listings: null }, { listings: null }, { listings: null }] });
  });
  it('are all counted, however many there are, and as many shown as a store takes', async () => {
    const many = (more: Obj = {}) => Array.from({ length: 1100 }, (_, i) => shop(newId(), `Shop${i}`, { date_active: new Date(Date.UTC(2020, 0, 1 + i)).toISOString(), ...more }));
    const open = async (shops: Obj[]) => openSellers(setup({}, { [SELLERS]: shops, products: shops.map((s) => listing(newId(), 'Lamp', s.id)) }).swell);
    const few = await open(many().slice(0, 130));
    expect([few.count, few.sellers.length]).toEqual([130, 130]);
    const all = await open(many({ logo: { url: `https://cdn/${'x'.repeat(150)}.png` }, banner: { url: `https://cdn/${'y'.repeat(150)}.jpg` }, ships_from: 'Åland' }));
    expect(all.count).toBe(1100);
    expect(all.sellers[0].name).toBe('Shop1099');
    expect(all.sellers.length).toBeGreaterThan(75);
    expect(all.sellers.filter((s: Obj) => s.banner).length).toBe(24);
    expect(new TextEncoder().encode(JSON.stringify(all)).length).toBeLessThan(32 * 1024);
  });
});

describe('what selling costs', () => {
  it('is what the store set, and its defaults before that', () => {
    expect(sellInfo(store(), 'USD')).toEqual({ open: true, commission: 10, fixed_fee: 0, currency: 'USD', pay_when: 'shipped', hold_days: 7, review: true, terms_url: null, support_email: null });
    expect(sellInfo(store({ commission: { default_rate: 0, fixed_fee: 0.3 }, stripe: { stripe_key: 'sk_test_12345678', pay_when: 'paid', hold_days: 0 }, sellers: { applications: false, listing_review: 'none', terms_url: '/pages/terms', support_email: 'sellers@example.com' } }), 'EUR'))
      .toEqual({ open: false, commission: 0, fixed_fee: 0.3, currency: 'EUR', pay_when: 'paid', hold_days: 0, review: false, terms_url: '/pages/terms', support_email: 'sellers@example.com' });
  });
});

describe('checking out', () => {
  const names = (over: Obj, products: Obj[], asked = products.map((p) => p.id)) => unavailable(setup(over, { products }).swell, asked);
  it('stops for whatever can’t be sold this moment, and says what it is', async () => {
    expect(await names({}, [listing(LAMP, 'Lamp', A)])).toEqual([]);
    expect(await names({}, [listing(LAMP, 'Off sale', A, { active: false })])).toEqual(['Off sale']);
    for (const listing_status of ['draft', 'in_review', 'changes_requested', 'hidden']) expect(await names({}, [listing(LAMP, 'Taken down', A, {}, { listing_status })])).toEqual(['Taken down']);
    for (const status of ['setup', 'away', 'suspended', 'closed']) expect(await names({ status }, [listing(LAMP, 'Lamp', A), { id: WRAP, name: 'Gift wrap', active: true }])).toEqual(['Lamp']);
    expect(await names({}, [listing(ROPE, 'Nobody’s', B)])).toEqual(['Nobody’s']);
  });
  it('names an item once however many versions of it are in the cart', async () => {
    expect(await names({ status: 'away' }, [listing(LAMP, 'Lamp', A)], [LAMP, LAMP, LAMP])).toEqual(['Lamp']);
  });
  const buy = (t: ReturnType<typeof setup>, ids: string[]) => guard(requestFor(t.fake, { cart_id: 'k', items: ids.map((product_id) => ({ product_id })) }) as any);
  it('lists a few of many', async () => {
    const products = ['1', '2', '3', '4', '5'].map((n) => listing(id(n), `Item ${n}`, A));
    await expect(buy(setup({ status: 'away' }, { products }), products.map((p) => p.id))).rejects.toMatchObject({ status: 422, message: '“Item 1”, “Item 2”, “Item 3” and 2 more can’t be bought right now. Remove them from your cart to check out.' });
  });
  it('goes on when the check itself breaks', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(buy(setup({ status: 'away' }, {}, { fail: () => new Error('down') }), [LAMP])).resolves.toBeUndefined();
  });
});
