import { afterEach, describe, expect, it, vi } from 'vitest';
import { departments, editDetail, listingAction, listingRow, listListings, reviewListing, saveListing } from '../../functions/lib/listings';
import { syncOrder } from '../../functions/lib/orders';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const id = (c: string) => c.repeat(24);
const [A, B, PAGE, DEPT, DEPT2, ROOT] = [id('a'), id('b'), id('e'), id('d'), id('c'), id('f')];
const SELLERS = 'apps/seller_desk/sellers';
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
let n = 0;
const nextId = () => (++n).toString(16).padStart(24, '0');
// a listing as Swell keeps it
const listing = (name: string, app: Obj = {}, more: Obj = {}) => ({ id: nextId(), name, slug: name.toLowerCase(), price: 20, currency: 'USD', active: app.listing_status === 'live', date_updated: day(-n), $app: { seller_desk: { seller_id: A, ...app } }, ...more });

function setup(products: Obj[] = [], db: Obj = {}) {
  const fake = fakeSwell({ db: {
    [SELLERS]: [{ id: A, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active', category_id: PAGE, listings_state: 'open:North Pier' }, { id: B, name: 'Bosun', slug: 'bosun', sku_prefix: 'BOSUN', status: 'active' }],
    categories: [{ id: DEPT, name: 'Lighting', active: true }, { id: DEPT2, name: 'Lamps', parent_id: DEPT, active: true }, { id: PAGE, name: 'North Pier', active: true, $app: { seller_desk: { seller_id: A } } }],
    ':files': ['1', '2'].map((f) => ({ id: id(f), url: `https://cdn/${f}.jpg`, width: 800, height: 600, seller_desk_seller_id: A })), products, ...db,
  } });
  const swell = functionsApi(fake.swell);
  const me = () => fake.find(SELLERS, A)!;
  return {
    fake, swell, me,
    list: (q: Obj = {}) => listListings(swell, me(), q),
    names: async (q: Obj = {}): Promise<string[]> => (await listListings(swell, me(), q)).results.map((r: Obj) => r.name),
    save: async (pid: string | null, body: Obj) => { const r = await saveListing(swell, readSettings({}), me(), pid, body, 'USD', NOW); expect(r.errors).toBeUndefined(); return r.id!; },
    act: (pid: string, action: string) => listingAction(swell, readSettings({}), me(), pid, action, NOW),
    review: (pid: string, d: 'approve' | 'changes' | 'hide', note = '') => reviewListing(swell, pid, d, note, NOW),
    edit: (pid: unknown, seller = me()) => editDetail(swell, seller, pid) as Promise<Obj>,
  };
}
const LAMP = { name: 'Ship’s lamp', description: 'Solid brass, made by hand.', department_id: DEPT, images: [{ id: id('1'), caption: 'Front' }], price: 50, sku: 'L1', stock: 5, weight: 2, submit: true };

describe('the listings page', () => {
  const shelf = () => [
    listing('Draft', { listing_status: 'draft' }), listing('Waiting', { listing_status: 'in_review' }), listing('Live', { listing_status: 'live' }),
    listing('Edited', { listing_status: 'live', changes_status: 'in_review', pending_changes: { name: 'Better' } }), listing('Sent back', { listing_status: 'live', changes_status: 'sent_back', pending_changes: { name: 'Worse' } }),
    listing('Fix me', { listing_status: 'changes_requested', review_note: 'Blurry photo' }), listing('Hidden', { listing_status: 'hidden' }), listing('Taken down', { listing_status: 'hidden', hidden_by: 'store' }),
    listing('None left', { listing_status: 'live' }, { stock_tracking: true, stock_level: 0 }), listing('Oversold', { listing_status: 'live' }, { stock_tracking: true, stock_level: -2 }), listing('Some left', { listing_status: 'live' }, { stock_tracking: true, stock_level: 3 }), listing('Not counted', { listing_status: 'live' }, { stock_tracking: false, stock_level: 0 }),
    listing('None left, hidden', { listing_status: 'hidden' }, { stock_tracking: true, stock_level: 0 }),
    listing('Deleted', { listing_status: 'hidden' }, { archived: true }), listing('Someone else’s', { listing_status: 'live', seller_id: B }), { ...listing('The store’s'), $app: undefined },
  ];
  it('puts each listing under the tabs it belongs to', async () => {
    const t = setup(shelf());
    const live = ['Live', 'Edited', 'Sent back', 'None left', 'Oversold', 'Some left', 'Not counted'];
    for (const [tab, names] of Object.entries({
      all: ['Draft', 'Waiting', 'Live', 'Edited', 'Sent back', 'Fix me', 'Hidden', 'Taken down', 'None left', 'Oversold', 'Some left', 'Not counted', 'None left, hidden'],
      live, draft: ['Draft'], review: ['Waiting', 'Edited'], attention: ['Sent back', 'Fix me'], hidden: ['Hidden', 'Taken down', 'None left, hidden'], sold_out: ['None left', 'Oversold'],
    })) expect(await t.list({ tab }), tab).toMatchObject({ tab, count: names.length, results: names.map((name) => ({ name })) });
  });
  it('shows everything for a tab it doesn’t know, and nothing for a seller without listings', async () => {
    const t = setup(shelf());
    for (const tab of ['nonsense', '', null, undefined]) expect(await t.list({ tab })).toMatchObject({ tab: 'all', count: 13 });
    expect(await listListings(t.swell, { id: id('9') }, {})).toEqual({ tab: 'all', page: 1, count: 0, pages: 1, results: [] });
  });
  // Swell has no `stock_level` for it
  it('counts a listing as sold out when it never had any', async () => {
    const t = setup();
    const p = await t.save(null, { ...LAMP, stock: 0 });
    await t.review(p, 'approve');
    expect((await t.list()).results).toMatchObject([{ stock: 0, on_sale: true }]);
    expect(await t.names({ tab: 'sold_out' })).toEqual(['Ship’s lamp']);
  });
  it('starts with what changed last, 25 to a page', async () => {
    const t = setup(Array.from({ length: 30 }, (_, i) => listing(`Item ${i + 1}`, { listing_status: 'live' }, { date_updated: day(-i) })));
    const first = await t.list();
    expect(first).toMatchObject({ page: 1, pages: 2, count: 30 });
    expect(first.results.map((r: Obj) => r.name)).toEqual(Array.from({ length: 25 }, (_, i) => `Item ${i + 1}`));
    expect(await t.names({ page: 2 })).toEqual(['Item 26', 'Item 27', 'Item 28', 'Item 29', 'Item 30']);
    expect(await t.list({ page: 9 })).toMatchObject({ page: 9, pages: 2, results: [] });
    for (const page of [0, -3, NaN, 1.7]) expect(await t.list({ page })).toMatchObject({ page: 1, results: { length: 25 } });
  });
});

describe('searching listings', () => {
  const shelf = () => [
    listing('Brass lamp', { listing_status: 'live' }, { sku: 'NORTH-PIER-BL-1' }), listing('Lamp oil (1 l)', { listing_status: 'draft' }, { sku: 'NORTH-PIER-OIL' }), listing('Rope', { listing_status: 'live' }, { sku: 'NORTH-PIER-RP-1' }),
    listing('Lamp', { listing_status: 'live', seller_id: B }), listing('Old lamp', { listing_status: 'hidden' }, { archived: true }),
  ];
  it('finds part of a name or an SKU, in any case, among the seller’s own', async () => {
    const t = setup(shelf());
    expect(await t.names({ search: 'LAMP' })).toEqual(['Brass lamp', 'Lamp oil (1 l)']);
    expect(await t.names({ search: ' bl-1 ' })).toEqual(['Brass lamp']);
    expect(await t.names({ search: 'lamp', tab: 'live' })).toEqual(['Brass lamp']);
    expect(await t.list({ search: 'anchor' })).toMatchObject({ count: 0, pages: 1, results: [] });
    expect(await t.names({ search: '   ' })).toHaveLength(3);
  });
  it('takes what’s typed as it is', async () => {
    const t = setup(shelf());
    expect(await t.names({ search: '(1 l)' })).toEqual(['Lamp oil (1 l)']);
    for (const search of ['.*', '^', 'a|b', '[', '\\']) expect(await t.names({ search }), search).toEqual([]);
  });
  // a stored SKU starts with the seller's prefix, which is made of the shop's name
  it('doesn’t find everything when the shop is named after what it sells', async () => {
    const t = setup([listing('Pier lamp', { listing_status: 'live' }, { sku: 'NORTH-PIER-BL-1' }), listing('Rope', { listing_status: 'live' }, { sku: 'NORTH-PIER-RP-1' }), listing('Buoy', { listing_status: 'live' }, { sku: 'NORTH-PIER-PIER-9' }), listing('Cleat', { listing_status: 'live' }, { sku: 'the-store-gave-it-pier' })]);
    expect(await t.names({ search: 'pier' })).toEqual(['Pier lamp', 'Buoy', 'Cleat']);
    expect(await t.names({ search: 'rp-1' })).toEqual(['Rope']);
  });
  it('finds a listing by the SKU of one of its versions', async () => {
    const t = setup();
    await t.save(null, { ...LAMP, sku: '', stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', sku: 'LAMP-S', stock: 1 }, { key: 'm', sku: 'LAMP-M', stock: 1 }] });
    expect(await t.names({ search: 'lamp-m' })).toEqual(['Ship’s lamp']);
    expect(await t.names({ search: 'lamp-xl' })).toEqual([]);
  });
});

describe('a listing in the list', () => {
  const row = (app: Obj, more: Obj = {}) => listingRow({ sku_prefix: 'NORTH-PIER' }, listing('Lamp', app, more));
  const version = (more: Obj) => ({ id: nextId(), active: true, stock_level: 0, ...more });
  it('shows its price, stock, picture and own SKU', () => {
    expect(row({ listing_status: 'live' }, { slug: 'lamp', sku: 'NORTH-PIER-L1', stock_tracking: true, stock_level: 4, sale: true, sale_price: 15, images: [{ id: 'i', file: { id: 'f', url: 'https://cdn/lamp.jpg' } }], date_updated: day(-1) })).toEqual({
      id: expect.any(String), name: 'Lamp', slug: 'lamp', image: 'https://cdn/lamp.jpg', price: 20, price_to: null, sale_price: 15, currency: 'USD', sku: 'L1', stock: 4, variants: 0, status: 'live', pending: false, sent_back: false, hidden_by: null, note: null, on_sale: true, date_updated: day(-1),
    });
  });
  it('is calm about what isn’t there yet', () => {
    expect(row({}, { price: null, slug: null, date_updated: undefined, date_created: day(-3) })).toMatchObject({ status: 'draft', price: 0, sale_price: null, image: null, sku: '', stock: null, on_sale: false, date_updated: day(-3) });
    // the store's own SKU, from before it gave the seller this product
    expect(row({}, { sku: 'SHELF-9' }).sku).toBe('SHELF-9');
    // a sale that's over keeps its price in Swell
    expect(row({}, { sale: false, sale_price: 15 }).sale_price).toBeNull();
  });
  it('goes from the cheapest version on sale to the dearest, with the stock of both', () => {
    const versions = { variants: { results: [version({ price: 30, stock_level: 2 }), version({ stock_level: 1 }), version({ price: 5, stock_level: 50, active: false }), version({ price: 90, stock_level: 9, archived: true })] } };
    expect(row({}, { ...versions, stock_tracking: true, stock_level: 50 })).toMatchObject({ price: 20, price_to: 30, stock: 3, variants: 3 });
    expect(row({}, versions).stock).toBeNull();
    expect(row({}, { variants: { results: [version({ price: 30 }), version({ price: 30 })] } })).toMatchObject({ price: 30, price_to: null });
    expect(row({}, { stock_tracking: true, variants: { results: [version({ price: 30, stock_level: 4, active: false })] } })).toMatchObject({ price: 20, stock: 0, variants: 1 });
  });
  it('says where it stands with the store', () => {
    expect(row({ listing_status: 'live', pending_changes: { name: 'x' }, changes_status: 'in_review' })).toMatchObject({ status: 'live', pending: true, sent_back: false });
    expect(row({ listing_status: 'live', pending_changes: { name: 'x' }, changes_status: 'sent_back', review_note: 'Too dark' })).toMatchObject({ pending: true, sent_back: true, note: 'Too dark' });
    expect(row({ listing_status: 'hidden', hidden_by: 'store', review_note: 'Recalled' })).toMatchObject({ status: 'hidden', hidden_by: 'store', note: 'Recalled', on_sale: false });
    // approved, in a shop that's away
    expect(row({ listing_status: 'live' }, { active: false })).toMatchObject({ status: 'live', on_sale: false });
  });
});

describe('opening a listing to edit it', () => {
  const typed = { name: 'Ship’s lamp', description: LAMP.description, department_id: DEPT, images: [{ id: id('1'), url: 'https://cdn/1.jpg', width: 800, height: 600, caption: 'Front' }], price: 50, sku: 'L1', stock: 5, weight: 2, options: [], variant_rows: [], live: null };
  const live = async (t: ReturnType<typeof setup>) => { const p = await t.save(null, LAMP); await t.review(p, 'approve'); return p; };

  it('a draft, one in review and one sent back show what the seller typed', async () => {
    const t = setup();
    const p = await t.save(null, { ...LAMP, submit: false });
    expect(await t.edit(p)).toMatchObject({ ...typed, status: 'draft', on_sale: false });
    await t.act(p, 'submit');
    expect(await t.edit(p)).toMatchObject({ ...typed, status: 'in_review' });
    await t.review(p, 'changes', 'A sharper photo, please.');
    expect(await t.edit(p)).toMatchObject({ ...typed, status: 'changes_requested', note: 'A sharper photo, please.', on_sale: false });
    await t.save(p, LAMP);
    expect(await t.edit(p)).toMatchObject({ status: 'in_review', note: null });
  });
  it('a half-done draft opens with the gaps left empty', async () => {
    const t = setup();
    expect(await t.edit(await t.save(null, { name: 'Lamp' }))).toMatchObject({ name: 'Lamp', description: '', department_id: null, images: [], price: null, sale_price: null, sku: '', stock: null, weight: null, status: 'draft' });
  });
  it('one on sale opens as shoppers see it, until its words change', async () => {
    const t = setup();
    const p = await live(t);
    expect(await t.edit(p)).toMatchObject({ ...typed, status: 'live', on_sale: true, pending: false });
    await t.save(p, { ...LAMP, name: 'Harbor lamp', images: [{ id: id('2'), caption: 'Lit' }, { id: id('1'), caption: 'Front' }], price: 60, stock: 4, was: 5 });
    expect(await t.edit(p)).toMatchObject({
      status: 'live', on_sale: true, pending: true, sent_back: false, name: 'Harbor lamp', price: 60, stock: 4,
      images: [{ id: id('2'), url: 'https://cdn/2.jpg', width: 800, height: 600, caption: 'Lit' }, { id: id('1'), caption: 'Front' }], live: { name: 'Ship’s lamp', images: [{ id: id('1') }] },
    });
    await t.review(p, 'changes', 'Which harbor?');
    expect(await t.edit(p)).toMatchObject({ status: 'live', sent_back: true, note: 'Which harbor?', name: 'Harbor lamp', live: { name: 'Ship’s lamp' } });
    await t.act(p, 'discard');
    expect(await t.edit(p)).toMatchObject({ ...typed, price: 60, stock: 4, pending: false, note: null });
  });
  it('a hidden one keeps its changes, and says who hid it', async () => {
    const t = setup();
    const p = await live(t);
    await t.act(p, 'hide');
    await t.save(p, { ...LAMP, name: 'Harbor lamp' });
    expect(await t.edit(p)).toMatchObject({ status: 'hidden', hidden_by: null, pending: true, name: 'Harbor lamp', live: { name: 'Ship’s lamp' }, on_sale: false });
    const other = await t.save(null, { ...LAMP, sku: 'L2' });
    await t.review(other, 'approve');
    await t.review(other, 'hide', 'Recalled');
    expect(await t.edit(other)).toMatchObject({ status: 'hidden', hidden_by: 'store', note: 'Recalled' });
  });
  it('leaves out a waiting picture whose file is gone, rather than breaking', async () => {
    const t = setup();
    const p = await live(t);
    await t.save(p, { ...LAMP, images: [{ id: id('1') }, { id: id('2') }] });
    t.fake.db[':files'] = t.fake.db[':files']!.filter((f) => f.id !== id('2'));
    expect((await t.edit(p)).images.map((i: Obj) => i.id)).toEqual([id('1')]);
  });
  it('is only for the seller whose it is, and only while it exists', async () => {
    const t = setup();
    const p = await live(t);
    expect(await t.edit(p, t.fake.find(SELLERS, B)!)).toBeNull();
    for (const no of [id('9'), '../sellers', '', null]) expect(await t.edit(no)).toBeNull();
    await t.act(p, 'delete');
    expect(await t.edit(p)).toBeNull();
  });
});

describe('departments to choose from', () => {
  const department = (did: string, name: string, more: Obj = {}, rate?: number) => ({ id: did, name, active: true, ...more, ...(rate === undefined ? {} : { $app: { seller_desk: { commission_rate: rate } } }) });
  const of = async (categories: Obj[]) => departments(setup([], { categories }).swell);
  it('come with their full path, in its order', async () => {
    expect(await of([department(DEPT2, 'Lamps', { parent_id: DEPT }), department(id('1'), 'Rope'), department(DEPT, 'Lighting'), department(id('2'), 'Oil', { parent_id: DEPT2 })])).toEqual([
      { id: DEPT, name: 'Lighting', path: 'Lighting', rate: null }, { id: DEPT2, name: 'Lamps', path: 'Lighting › Lamps', rate: null }, { id: id('2'), name: 'Oil', path: 'Lighting › Lamps › Oil', rate: null }, { id: id('1'), name: 'Rope', path: 'Rope', rate: null },
    ]);
  });
  it('leave out sellers’ pages and what the store has switched off', async () => {
    const page = (did: string, app: Obj) => ({ ...department(did, 'North Pier', { parent_id: ROOT }), $app: { seller_desk: app } });
    expect((await of([department(DEPT, 'Lighting'), department(DEPT2, 'Old stock', { active: false }), page(PAGE, { seller_id: A }), page(ROOT, { sellers_root: true })])).map((d) => d.name)).toEqual(['Lighting']);
  });
  it('show the commission of the closest department that has one, free included', async () => {
    const rates = Object.fromEntries((await of([department(DEPT, 'Lighting', {}, 15), department(DEPT2, 'Lamps', { parent_id: DEPT }), department(id('1'), 'Oil', { parent_id: DEPT2 }, 0), department(id('2'), 'Wicks', { parent_id: id('1') }), department(id('3'), 'Rope')])).map((d) => [d.name, d.rate]));
    expect(rates).toEqual({ Lighting: 15, Lamps: 15, Oil: 0, Wicks: 0, Rope: null });
  });
  it('end somewhere even when two are inside each other', async () => {
    expect(await of([department(DEPT, 'One', { parent_id: DEPT2 }), department(DEPT2, 'Two', { parent_id: DEPT })])).toMatchObject([{ rate: null }, { rate: null }]);
  });
  const charged = async (categories: Obj[]) => {
    const t = setup([listing('Lamp', { listing_status: 'live' }, { category_id: DEPT2 })], { categories, orders: [{ id: id('8'), number: '1', currency: 'USD', paid: true, grand_total: 100, payment_total: 100, items: [{ id: 'i1', delivery: 'shipment', price: 100, quantity: 1, price_total: 100 }] }] });
    t.fake.db.orders![0]!.items[0].product_id = t.fake.db.products![0]!.id;
    await syncOrder({ swell: t.swell, settings: readSettings({}), now: NOW }, id('8'));
    return [(await departments(t.swell)).find((d) => d.id === DEPT2)!.rate, t.fake.db['apps/seller_desk/seller-orders']![0]!.lines[0].rate];
  };
  it('show the commission an order there is charged', async () => {
    expect(await charged([department(DEPT, 'Lighting', {}, 15), department(DEPT2, 'Lamps', { parent_id: DEPT })])).toEqual([15, 15]);
    expect(await charged([department(DEPT, 'Lighting', {}, 15), department(DEPT2, 'Lamps', { parent_id: DEPT }, 4)])).toEqual([4, 4]);
  });
  it('show it also when the department above is switched off', async () => {
    expect(await charged([department(DEPT, 'Lighting', { active: false }, 25), department(DEPT2, 'Lamps', { parent_id: DEPT })])).toEqual([25, 25]);
  });
  it('are all there in a store with thousands of categories, most of them sellers’ pages', async () => {
    const many = (from: string, count: number, make: (did: string, i: number) => Obj) => Array.from({ length: count }, (_, i) => make(`${from}${String(i).padStart(23, '0')}`, i));
    const t = setup([], { categories: [...many('a', 1500, (did, i) => ({ ...department(did, `Shop ${i}`), $app: { seller_desk: { seller_id: did } } })), ...many('b', 1200, (did, i) => department(did, `Department ${i}`))] });
    expect(await departments(t.swell)).toHaveLength(1200);
    expect(t.fake.reads('/categories')).toHaveLength(2);
  });
});
