import { afterEach, describe, expect, it, vi } from 'vitest';
import { shipBy, syncOrder } from '../../functions/lib/orders';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import { DAY_MS, type Obj } from '../../functions/lib/util';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const id = (c: string) => c.repeat(24);
const [A, B, P1, P2, P3, O, DEPT, PARENT, PAGE] = ['a', 'b', '1', '2', '3', 'c', 'd', 'e', 'f'].map(id) as [string, string, string, string, string, string, string, string, string];
const NOW = Date.parse('2027-01-06T12:00:00Z'); // a Wednesday
const SO = 'apps/seller_desk/seller-orders';
const RD = 'apps/seller_desk/refund-decisions';

const item = (n: string, product: string, price: number, more: Obj = {}) => {
  const quantity = more.quantity ?? 1;
  const canceled = more.quantity_canceled ?? 0;
  return { id: n, product_id: product, product_name: `Item ${n}`, delivery: 'shipment', price, quantity, quantity_canceled: canceled, quantity_returned: 0, quantity_delivered: 0, price_total: price * (quantity - canceled), discount_total: 0, tax_total: 0, return_price_total: 0, ...more };
};
const orderOf = (items: Obj[], more: Obj = {}) => {
  const grand = items.reduce((n, i) => n + i.price_total, 0) + (more.shipment_total ?? 0);
  return { id: O, number: '1042', currency: 'USD', paid: true, items, shipment_total: 0, grand_total: grand, payment_total: grand, refund_total: 0, date_created: '2027-01-06T11:00:00Z', comments: 'Ring twice', billing: { name: 'Secret' }, account_id: 'x', shipping: { name: 'Ana Ruiz', address1: '5 Quay St', city: 'Porto', zip: '4000', country: 'PT', phone: '123' }, ...more };
};

function setup(order: Obj, options: { settings?: Obj; sellers?: Obj[]; products?: Obj[]; db?: Obj } = {}) {
  const fake = fakeSwell({
    db: {
      orders: [order],
      products: options.products ?? [
        { id: P1, name: 'Lamp', sku: 'L-1', $app: { seller_desk: { seller_id: A } }, images: [{ file: { url: 'https://cdn/x.jpg' } }] },
        { id: P2, name: 'Rope', $app: { seller_desk: { seller_id: B } } },
        { id: P3, name: 'Gift wrap' },
      ],
      'apps/seller_desk/sellers': options.sellers ?? [{ id: A, name: 'North Pier', email: 'a@example.com' }, { id: B, name: 'Bosun', email: 'b@example.com', commission_rate: 5, hold_days: 2 }],
      ...options.db,
    },
  });
  const sync = (now = NOW, settings = options.settings ?? {}) => syncOrder({ swell: functionsApi(fake.swell), settings: readSettings(settings), now }, O);
  const o = () => fake.find('orders', O)!;
  return { fake, sync, o, part: (s: string) => (fake.db[SO] ?? []).find((x: Obj) => x.seller_id === s)!, edit: (data: Obj) => Object.assign(o(), data), line: (n: string, data: Obj) => Object.assign(o().items.find((i: Obj) => i.id === n), data) };
}

describe('dividing an order', () => {
  it('waits until it’s paid, and leaves the store’s own orders alone', async () => {
    const t = setup(orderOf([item('i1', P1, 60)], { paid: false, payment_total: 0 }));
    expect(await t.sync()).toMatchObject({ state: 'skipped' });
    expect(t.fake.db[SO] ?? []).toHaveLength(0);
    const own = setup(orderOf([item('i1', P3, 10)]));
    expect(await own.sync()).toMatchObject({ state: 'store_only', settle: [] });
    expect(own.o().$app.seller_desk).toMatchObject({ split: false, store_items: ['i1'] });
  });
  it('gives each seller their part, with only what they need to ship', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40), item('i3', P3, 10)], { shipment_total: 11 }));
    expect(await t.sync()).toEqual({ sellers: 2, settle: [], state: 'divided' });
    expect(t.part(A)).toMatchObject({
      key: `${O}:${A}`, number: '1042-1', status: 'to_ship', pay_status: 'waiting', needs_settle: false, payable_at: null, seller_email: 'a@example.com',
      amounts: { items: 60, shipping: 6, commission: 6, net: 60, customer_total: 66 },
      lines: [{ item_id: 'i1', name: 'Item i1', sku: 'L-1', image: 'https://cdn/x.jpg', rate: 10, quantity: 1, total: 60 }],
      buyer: { name: 'Ana Ruiz', address1: '5 Quay St', country: 'PT', note: 'Ring twice' },
    });
    expect(t.part(B)).toMatchObject({ number: '1042-2', amounts: { items: 40, shipping: 4, commission: 2, net: 42 }, lines: [{ rate: 5 }] });
    expect(JSON.stringify(t.fake.db[SO])).not.toContain('Secret');
    expect(t.o().$app.seller_desk).toMatchObject({ split: true, sellers: 2, store_items: ['i3'], attention: false });
  });
  it('changes nothing when it runs again', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    const before = JSON.stringify([t.fake.db[SO], t.fake.db['apps/seller_desk/sellers'], t.o()]);
    await t.sync(NOW + DAY_MS);
    expect(JSON.stringify([t.fake.db[SO], t.fake.db['apps/seller_desk/sellers'], t.o()])).toBe(before);
  });
  it('finishes what a crash left half done, without doubling a part', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.fake.db[SO]!.pop();
    delete t.o().$app;
    await t.sync();
    expect(t.fake.db[SO]!.map((x: Obj) => x.number)).toEqual(['1042-1', '1042-2']);
  });
  it('keeps the seller and the rate of the day it was bought', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]));
    await t.sync();
    t.fake.find('products', P1)!.$app.seller_desk.seller_id = B;
    t.fake.find('apps/seller_desk/sellers', A)!.commission_rate = 50;
    await t.sync(NOW, { commission: { default_rate: 30, shipping_to: 'store', discounts_by: 'seller' } });
    expect(t.fake.db[SO]).toHaveLength(1);
    expect(t.part(A).amounts).toMatchObject({ commission: 6, net: 54 });
    t.fake.db.products!.length = 0;
    await t.sync();
    expect(t.part(A).amounts.net).toBe(54);
  });
  it('takes the closest department’s commission', async () => {
    const t = setup(orderOf([item('i1', P1, 100)]), {
      products: [{ id: P1, name: 'Lamp', category_id: PAGE, category_index: { id: [PAGE, DEPT] }, $app: { seller_desk: { seller_id: A } } }],
      db: { categories: [{ id: PAGE, $app: { seller_desk: { seller_id: A, commission_rate: 99 } } }, { id: DEPT, parent_id: PARENT }, { id: PARENT, $app: { seller_desk: { commission_rate: 15 } } }] },
    });
    await t.sync();
    expect(t.part(A).lines[0].rate).toBe(15);
  });
});

describe('shipping', () => {
  it('sets the payment date from the day the last item went out', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]), { db: { shipments: [{ id: 's1', order_id: O, date_created: '2027-01-07T09:00:00.000Z', items: [{ order_item_id: 'i1' }] }, { id: 's2', order_id: O, canceled: true, date_created: '2027-01-08T09:00:00.000Z', items: [{ order_item_id: 'i1' }] }] } });
    await t.sync();
    expect(t.part(A).ship_by).toBe('2027-01-11T23:59:59.000Z');
    t.line('i1', { quantity_delivered: 1 });
    await t.sync(NOW + 3 * DAY_MS);
    expect(t.part(A)).toMatchObject({ status: 'shipped', date_shipped: '2027-01-07T09:00:00.000Z', on_time: true, payable_at: '2027-01-14T09:00:00.000Z', needs_settle: false });
    expect(t.part(B)).toMatchObject({ status: 'to_ship', payable_at: null });
    // a canceled shipment takes it back
    t.line('i1', { quantity_delivered: 0 });
    await t.sync(NOW + 3 * DAY_MS);
    expect(t.part(A)).toMatchObject({ status: 'to_ship', date_shipped: null, payable_at: null });
  });
  it('pays a digital order after the wait, and right away when there’s none', async () => {
    const digital = [item('i1', P2, 40, { delivery: null })];
    const t = setup(orderOf(digital));
    await t.sync();
    expect(t.part(B)).toMatchObject({ status: 'shipped', ship_by: null, on_time: null, payable_at: new Date(NOW + 2 * DAY_MS).toISOString(), buyer: { name: 'Ana Ruiz' } });
    expect(t.part(B).buyer.address1).toBeUndefined();
    const now = setup(orderOf(digital), { sellers: [{ id: B, name: 'Bosun', hold_days: 0 }] });
    expect((await now.sync()).settle).toEqual([B]);
    expect(now.part(B).needs_settle).toBe(true);
    const wait = Date.parse(now.fake.find('apps/seller_desk/sellers', B)!.settle_at) - NOW;
    expect([wait > 0, wait < 10_000]).toEqual([true, true]); // a time that has passed by the time it’s saved would never come
  });
  it('can pay from the day of purchase', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]), { settings: { stripe: { pay_when: 'paid', hold_days: 3 } } });
    await t.sync();
    expect(t.part(A)).toMatchObject({ status: 'to_ship', payable_at: new Date(NOW + 3 * DAY_MS).toISOString() });
  });
  it('counts working days', () => {
    const day = (s: string, n: number) => new Date(shipBy(Date.parse(s), n)).toISOString().slice(0, 10);
    expect(day('2027-01-06T12:00:00Z', 0)).toBe('2027-01-06'); // Wednesday
    expect(day('2027-01-06T12:00:00Z', 3)).toBe('2027-01-11');
    expect(day('2027-01-08T12:00:00Z', 1)).toBe('2027-01-11'); // Friday
    expect(day('2027-01-09T12:00:00Z', 0)).toBe('2027-01-11'); // Saturday
    expect(day('2027-01-09T12:00:00Z', 2)).toBe('2027-01-12'); // Monday and Tuesday
  });
});

describe('refunds, cancellations and edits', () => {
  it('takes a canceled item out of its seller’s part and queues the change', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.line('i1', { quantity_canceled: 1, price_total: 0 });
    expect((await t.sync()).settle).toEqual([A]);
    expect(t.part(A)).toMatchObject({ status: 'canceled', amounts: { net: 0 }, needs_settle: true });
    expect(t.part(B).needs_settle).toBe(false);
  });
  it('asks the store about a refund it can’t place, holds payments, and follows the answer', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.edit({ refund_total: 15, paid: false });
    expect((await t.sync()).settle).toEqual([A, B]);
    expect(t.fake.db[RD]).toMatchObject([{ key: `${O}:1`, amount: 15, status: 'open' }]);
    expect([t.part(A).order_hold, t.part(B).order_hold]).toEqual(['refund_to_place', 'refund_to_place']);
    expect(t.o().$app.seller_desk.attention).toBe(true);
    await t.sync();
    expect(t.fake.db[RD]).toHaveLength(1);
    t.edit({ refund_total: 20 });
    await t.sync();
    expect(t.fake.db[RD]).toMatchObject([{ amount: 20 }]);
    Object.assign(t.fake.db[RD]![0]!, { status: 'placed', shares: [{ seller_id: A, amount: 20 }] });
    await t.sync();
    expect(t.part(A)).toMatchObject({ order_hold: null, amounts: { refunds: 18, net: 36 } });
    expect(t.part(B)).toMatchObject({ order_hold: null, amounts: { net: 38 } });
    // the rest of the money goes back later: nothing left to ask
    t.edit({ refund_total: 100, refunded: true });
    await t.sync();
    expect(t.fake.db[RD]).toHaveLength(1);
    expect([t.part(A).amounts.net, t.part(B).amounts.net]).toEqual([0, 0]);
  });
  it('drops the question when a return explains the refund', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.edit({ refund_total: 60 });
    await t.sync();
    expect(t.fake.db[RD]).toMatchObject([{ status: 'open' }]);
    t.line('i1', { quantity_returned: 1, return_price_total: 60 });
    await t.sync();
    expect(t.fake.db[RD]).toMatchObject([{ status: 'dropped' }]);
    expect(t.part(A).amounts.net).toBe(0);
    expect(t.part(B)).toMatchObject({ order_hold: null, amounts: { net: 38 } });
  });
  it('holds while an edited order isn’t paid in full, and adds the new item to its seller', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]));
    await t.sync();
    t.o().items.push(item('i2', P1, 20));
    t.edit({ grand_total: 80 });
    await t.sync();
    expect(t.part(A)).toMatchObject({ order_hold: 'order_unpaid', amounts: { items: 80 } });
    expect(t.part(A).lines).toHaveLength(2);
    t.edit({ payment_total: 80 });
    await t.sync();
    expect(t.part(A).order_hold).toBeNull();
  });
  it('ends the part of a seller whose items were edited out', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.edit({ items: [t.o().items[0]], grand_total: 60, refund_total: 40 });
    await t.sync();
    expect(t.part(B)).toMatchObject({ status: 'canceled', amounts: { net: 0 }, lines: [{ item_id: 'i2', canceled: 1 }] });
    expect(t.part(A).amounts.net).toBe(54);
  });
  it('holds for an open dispute and charges a lost one to the seller, or the store', async () => {
    for (const [by, net] of [['seller', 0], ['store', 54]] as const) {
      const t = setup(orderOf([item('i1', P1, 60)]), { settings: { stripe: { disputes_by: by } }, db: { 'apps/seller_desk/disputes': [{ id: 'd1', stripe_id: 'dp_1', order_id: O, amount: 60, status: 'open' }] } });
      await t.sync();
      expect(t.part(A)).toMatchObject({ order_hold: 'dispute', amounts: { net: 54 } });
      t.fake.db['apps/seller_desk/disputes']![0]!.status = 'lost';
      await t.sync();
      expect(t.part(A)).toMatchObject({ order_hold: null, amounts: { net } });
    }
  });
  it('ends unpaid parts of a deleted order and flags paid ones', async () => {
    const t = setup(orderOf([item('i1', P1, 60), item('i2', P2, 40)]));
    await t.sync();
    t.part(B).transferred = 38;
    t.fake.db.orders!.length = 0;
    t.fake.swell.get = ((get) => async (url: string, q: any) => (url === `/orders/${O}` ? null : get(url, q)))(t.fake.swell.get) as any;
    await t.sync();
    expect(t.part(A)).toMatchObject({ status: 'canceled', pay_status: 'none' });
    expect(t.part(B)).toMatchObject({ attention: true });
  });
});
