import { finishAfterAnswer, withLock } from '../../functions/lib/lock';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelItems, csv, homeView, listOrders, moneyOf, orderDetail, paymentsCsv, paymentsView, shipOrder } from '../../functions/lib/area';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const id = (c: string) => c.repeat(24);
const [A, B, O, S1, S2] = [id('a'), id('b'), id('c'), id('1'), id('2')];
const SO = 'apps/seller_desk/seller-orders';
const line = (item_id: string, quantity: number, more: Obj = {}) => ({ item_id, product_id: id('9'), name: `Item ${item_id}`, ships: true, quantity, canceled: 0, returned: 0, shipped: 0, ...more });
const so = (sid: string, seller_id: string, lines: Obj[], more: Obj = {}) => ({ id: sid, seller_id, order_id: O, number: `1042-${sid[0]}`, order_number: '1042', status: 'to_ship', pay_status: 'waiting', currency: 'USD', amounts: { items: 50, commission: 5, net: 45, customer_total: 55 }, transferred: 0, owed: 0, ship_by: '2027-01-08T23:59:59.000Z', date_ordered: '2027-01-05T10:00:00.000Z', buyer: { name: 'Ana Ruiz' }, lines, ...more });

function setup(parts?: Obj[], db: Obj = {}) {
  const fake = fakeSwell({ db: {
    orders: [{ id: O, items: [{ id: 'i1', product_id: id('9'), product_name: 'Lamp', delivery: 'shipment', quantity: 3, quantity_canceled: 0, quantity_delivered: 0 }, { id: 'i2', product_id: id('8'), product_name: 'Rope', delivery: 'shipment', quantity: 1 }] }],
    [SO]: parts ?? [so(S1, A, [line('i1', 3)]), so(S2, B, [line('i2', 1)])], ...db,
  } });
  return { fake, swell: functionsApi(fake.swell), a: { id: A, name: 'North Pier', status: 'active' } as Obj, part: (x: string) => fake.find(SO, x)! };
}
const KEY = 'abcdef12-3456';

describe('orders', () => {
  it('shows a seller their own orders only, the most urgent first', async () => {
    const t = setup([so(S1, A, [line('i1', 3)]), so(id('3'), A, [line('i1', 1)], { ship_by: '2027-01-05T23:59:59.000Z' }), so(S2, B, [line('i2', 1)])]);
    const list = await listOrders(t.swell, t.a, {}, NOW);
    expect(list).toMatchObject({ tab: 'to_ship', count: 2, to_ship: 2 });
    expect(list.results.map((o: Obj) => [o.number, o.late])).toEqual([['1042-3', true], ['1042-1', false]]);
    expect(await orderDetail(t.swell, t.a, S2, NOW)).toBeNull();
    expect(await orderDetail(t.swell, t.a, '../orders', NOW)).toBeNull();
    expect((await listOrders(t.swell, t.a, { tab: 'all', search: '#1042-1' }, NOW)).results).toHaveLength(1);
    expect((await listOrders(t.swell, t.a, { tab: 'all', search: 'ana (' }, NOW)).results).toHaveLength(0);
  });
  it('ships part, then the rest, and never more than ordered', async () => {
    const t = setup();
    expect(await shipOrder(t.swell, t.a, S1, { key: KEY, items: [{ item_id: 'i1', quantity: 2 }], carrier: 'ups', tracking_code: '1Z' })).toEqual({ ok: true });
    expect(t.fake.db.shipments).toMatchObject([{ order_id: O, carrier: 'ups', carrier_name: 'UPS', tracking_code: '1Z', items: [{ order_item_id: 'i1', product_id: id('9'), quantity: 2 }] }]);
    expect(t.part(S1)).toMatchObject({ status: 'part_shipped', lines: [{ shipped: 2 }] });
    t.fake.db.orders![0]!.items[0].quantity_delivered = 2;
    expect((await shipOrder(t.swell, t.a, S1, { key: 'another-key-1', items: [{ item_id: 'i1', quantity: 2 }] })).errors).toHaveProperty('items');
    await shipOrder(t.swell, t.a, S1, { key: 'another-key-2', items: [{ item_id: 'i1', quantity: 1 }] });
    expect(t.part(S1).status).toBe('shipped');
  });
  it('ships once when the form is sent twice', async () => {
    const t = setup();
    const body = { key: KEY, items: [{ item_id: 'i1', quantity: 1 }] };
    await shipOrder(t.swell, t.a, S1, body);
    expect(await shipOrder(t.swell, t.a, S1, body)).toEqual({ ok: true });
    expect(t.fake.db.shipments).toHaveLength(1);
    expect(t.part(S1).lines[0].shipped).toBe(1);
  });
  it('takes a corrected tracking number when the first answer was lost', async () => {
    const t = setup();
    const body = { key: KEY, items: [{ item_id: 'i1', quantity: 1 }], carrier: 'ups', tracking_code: '1Z1' };
    await shipOrder(t.swell, t.a, S1, body);
    expect(await shipOrder(t.swell, t.a, S1, { ...body, tracking_code: '1Z2' })).toEqual({ ok: true });
    expect(t.fake.db.shipments).toMatchObject([{ tracking_code: '1Z2', carrier: 'ups' }]);
    // a link written here, even an empty one, would stop Swell from making the carrier's
    expect(t.fake.calls.filter((c: Obj) => c.url.startsWith('/shipments') && c.data && 'tracking_url' in c.data)).toEqual([]);
    expect(t.part(S1).lines[0].shipped).toBe(1);
  });
  it('ships once from a double click, two tabs, or a cancel at the same moment', async () => {
    const t = setup();
    // Swell counts a shipment on the order itself
    const post = t.fake.swell.post;
    t.fake.swell.post = async (url: string, data: Obj) => {
      const made = await post(url, data);
      if (url === '/shipments') t.fake.db.orders![0]!.items[0].quantity_delivered += data.items[0].quantity;
      return made;
    };
    const all = [{ item_id: 'i1', quantity: 3 }];
    const answers = await Promise.all([
      shipOrder(t.swell, t.a, S1, { key: KEY, items: all }), shipOrder(t.swell, t.a, S1, { key: KEY, items: all }),
      shipOrder(t.swell, t.a, S1, { key: 'another-tab', items: all }), cancelItems(t.swell, t.a, S1, { items: all, reason: 'Broken' }),
    ]);
    expect(answers.map((x) => !('errors' in x && x.errors))).toEqual([true, true, false, false]);
    expect(t.fake.db.shipments).toHaveLength(1);
    expect(t.part(S1)).toMatchObject({ status: 'shipped', lines: [{ shipped: 3, canceled: 0 }] });
    expect(t.fake.db['apps/seller_desk/locks']).toHaveLength(0);
  });
  it('answers before the lock is gone, where the rest can go on after the answer', async () => {
    const t = setup();
    const after: Promise<unknown>[] = [];
    let release = () => {};
    const slow = { ...t.swell, delete: async (path: string) => { await new Promise<void>((ok) => { release = ok; }); return t.swell.delete(path); } } as typeof t.swell;
    finishAfterAnswer((work) => after.push(work));
    try {
      expect(await withLock(slow, 'order:x', async () => 'done')).toBe('done');
      expect(t.fake.db['apps/seller_desk/locks']).toHaveLength(1);
      release();
      await Promise.all(after);
      expect(t.fake.db['apps/seller_desk/locks']).toHaveLength(0);
    } finally {
      finishAfterAnswer(null);
    }
  });
  it('takes over a lock whose holder died, and says so when one is still held', async () => {
    const at = (ago: number) => ({ 'apps/seller_desk/locks': [{ id: id('7'), key: `order:${S1}`, date_created: new Date(Date.now() - ago).toISOString() }] });
    const body = { key: KEY, items: [{ item_id: 'i1', quantity: 1 }] };
    const dead = setup(undefined, at(60_000));
    expect(await shipOrder(dead.swell, dead.a, S1, body)).toEqual({ ok: true });
    const held = setup(undefined, at(0));
    expect((await shipOrder(held.swell, held.a, S1, body)).errors!._form).toMatch(/being saved/);
    expect(held.fake.db.shipments ?? []).toHaveLength(0);
  });
  it('refuses other sellers’ items and bad quantities', async () => {
    const t = setup();
    for (const items of [[{ item_id: 'i2', quantity: 1 }], [{ item_id: 'i1', quantity: 4 }], [{ item_id: 'i1', quantity: -1 }], [{ item_id: 'i1', quantity: 1.5 }], [{ item_id: 'i1', quantity: 2 }, { item_id: 'i1', quantity: 2 }], [], null]) {
      expect((await shipOrder(t.swell, t.a, S1, { key: KEY, items })).errors).toHaveProperty('items');
    }
    expect((await shipOrder(t.swell, t.a, S2, { key: KEY, items: [{ item_id: 'i2', quantity: 1 }] })).errors).toHaveProperty('_form');
    expect((await shipOrder(t.swell, t.a, S1, { key: KEY, items: [{ item_id: 'i1', quantity: 1 }], tracking_url: 'javascript:alert(1)' })).errors).toHaveProperty('tracking_url');
    expect(t.fake.db.shipments ?? []).toHaveLength(0);
  });
  it('cancels what can’t be sent, with a reason', async () => {
    const t = setup();
    expect((await cancelItems(t.swell, t.a, S1, { items: [{ item_id: 'i1', quantity: 1 }] })).errors).toHaveProperty('reason');
    await cancelItems(t.swell, t.a, S1, { items: [{ item_id: 'i1', quantity: 3 }], reason: 'Sold out' });
    expect(t.fake.db.orders![0]!).toMatchObject({ items: [{ id: 'i1', quantity_canceled: 3 }, { id: 'i2' }], $app: { seller_desk: { cancel_note: 'North Pier: 3 × Lamp. Sold out' } } });
    expect(t.part(S1).status).toBe('canceled');
  });
});

describe('money', () => {
  it('says where each payment stands', () => {
    const state = (more: Obj) => { const m = moneyOf(so(S1, A, [], more)); return [m.state, m.reason]; };
    expect(state({})).toEqual(['after_shipping', null]);
    expect(state({ payable_at: '2027-01-12T00:00:00Z' })).toEqual(['scheduled', null]);
    expect(state({ order_hold: 'dispute' })).toEqual(['held', 'dispute']);
    expect(state({ pay_status: 'held', hold_reason: 'balance_low' })).toEqual(['held', 'balance_low']);
    expect(state({ pay_status: 'paid', transferred: 45 })).toEqual(['paid', null]);
    expect(state({ transferred: 45, amounts: { net: 0 }, owed: 45 })).toEqual(['owes', null]);
    expect(state({ amounts: { net: 0 } })).toEqual(['none', null]);
  });
  it('adds up what’s coming, held and owed, currency by currency', async () => {
    const t = setup([
      so(id('1'), A, [], { payable_at: '2027-01-10T09:00:00.000Z' }), so(id('2'), A, [], { payable_at: '2027-01-10T15:00:00.000Z' }), so(id('3'), A, []), so(id('4'), A, [], { order_hold: 'dispute' }),
      so(id('5'), A, [], { currency: 'EUR', transferred: 45, owed: 20, pay_status: 'owes', amounts: { net: 25 } }), so(id('6'), B, []), so(id('7'), A, [], { pay_status: 'paid', transferred: 45 }),
    ]);
    const v = await paymentsView(t.swell, t.a, {}, NOW);
    expect(v.totals.find((x: Obj) => x.currency === 'USD')).toEqual({ currency: 'USD', upcoming: 135, held: 45, owed: 0, next: { date: '2027-01-10T09:00:00.000Z', amount: 90 } });
    expect(v.totals.find((x: Obj) => x.currency === 'EUR')).toMatchObject({ owed: 20, upcoming: 0 });
    expect(v.count).toBe(5);
  });
  it('exports a spreadsheet that can’t run anything', async () => {
    expect(csv([['a', '=1+1', '-5', '+x', 'say "hi", you', null]])).toBe('\ufeffa,\'=1+1,-5,\'+x,"say ""hi"", you",\r\n');
    const t = setup();
    const out = (await paymentsCsv(t.swell, t.a, NOW - 30 * 86_400_000, NOW))!;
    expect(out.trim().split('\r\n')).toHaveLength(2);
    expect(out).toContain('1042-1,2027-01-05,to_ship,USD,50,0,0,0,-5');
  });
  it('holds every order of the period, in order, or says it’s too much for one file', async () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => so((i + 1).toString(16).padStart(24, '0'), A, [], { number: `n${i}`, date_ordered: new Date(NOW - (i + 1) * 60_000).toISOString() }));
    const t = setup(many(2500));
    const rows = (await paymentsCsv(t.swell, t.a, NOW - 30 * 86_400_000, NOW))!.trim().split('\r\n').slice(1);
    expect([rows.length, new Set(rows).size, rows[0]!.split(',')[0], rows.at(-1)!.split(',')[0]]).toEqual([2500, 2500, 'n2499', 'n0']);
    expect(await paymentsCsv(setup(many(10_001)).swell, t.a, NOW - 30 * 86_400_000, NOW)).toBeNull();
  });
});

describe('home', () => {
  it('shows what needs doing and real sales only', async () => {
    const t = setup([so(S1, A, [line('i1', 3)]), so(id('3'), A, [line('i1', 2, { product_id: id('7'), name: 'Buoy' })], { ship_by: '2027-01-02T00:00:00.000Z', date_ordered: '2026-12-20T00:00:00.000Z' }), so(id('4'), A, [], { status: 'canceled' }), so(id('5'), A, [], { status: 'shipped', date_ordered: '2026-11-20T00:00:00.000Z' }), so(id('6'), A, [], { currency: 'EUR', status: 'shipped' })], {
      products: [{ id: '1', $app: { seller_desk: { seller_id: A, listing_status: 'live' } }, stock_tracking: true, stock_level: 0 }, { id: '2', $app: { seller_desk: { seller_id: A, listing_status: 'in_review' } } }, { id: '3', $app: { seller_desk: { seller_id: B, listing_status: 'live' } } }],
    });
    const h = await homeView(t.swell, readSettings({}), t.a, NOW);
    expect(h).toMatchObject({ to_ship: 2, late: 1, listings: { live: 1, review: 1, sold_out: 1, changes: 0 }, sales: { currency: 'USD', total: 100, before: 50, orders: 2, other_currencies: 1 }, setup: { payments: false, listing: true } });
    expect(h.sales.days).toHaveLength(30);
    expect(h.sales.days.reduce((n: number, d: Obj) => n + d.amount, 0)).toBe(100);
    expect(h.top).toMatchObject([{ name: 'Item i1', quantity: 3 }, { name: 'Buoy', quantity: 2 }]);
  });
  it('is calm for a new seller', async () => {
    const t = setup([]);
    expect(await homeView(t.swell, readSettings({}), t.a, NOW)).toMatchObject({ to_ship: 0, orders: [], totals: [], sales: { currency: null, total: 0 }, top: [], setup: { listing: false } });
  });
});
