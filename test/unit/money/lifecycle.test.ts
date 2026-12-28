import { afterEach, describe, expect, it, vi } from 'vitest';
import dailyCheck from '../../../functions/daily-check';
import { syncOrder } from '../../../functions/lib/orders';
import { cancelItems, orderDetail, orderRow } from '../../../functions/lib/area';
import { readSettings } from '../../../functions/lib/settings';
import { functionsApi } from '../../../functions/lib/write';
import { DAY_MS, type Obj } from '../../../functions/lib/util';
import { fakeSwell, requestFor } from '../../helpers/fake-swell';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const id = (c: string) => c.repeat(24);
const [A, B, P1, P2, O] = ['a', 'b', '1', '2', 'c'].map(id) as [string, string, string, string, string];
const NOW = Date.parse('2027-01-06T12:00:00Z'); // a Wednesday
const SO = 'apps/seller_desk/seller-orders';
const item = (n: string, product: string, price: number, more: Obj = {}) => ({ id: n, product_id: product, product_name: `Item ${n}`, delivery: 'shipment', price, quantity: 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 0, price_total: price, discount_total: 0, tax_total: 0, return_price_total: 0, ...more });
const orderOf = (items: Obj[], more: Obj = {}) => {
  const grand = items.reduce((n, i) => n + i.price_total, 0);
  return { id: O, number: '1042', currency: 'USD', paid: true, items, shipment_total: 0, grand_total: grand, payment_total: grand, refund_total: 0, date_created: '2027-01-06T11:00:00Z', shipping: { name: 'Ana Ruiz', address1: '5 Quay St', city: 'Porto', zip: '4000', country: 'PT' }, ...more };
};
function setup(order: Obj, db: Obj = {}) {
  const fake = fakeSwell({ db: {
    orders: [order],
    products: [{ id: P1, name: 'Lamp', $app: { seller_desk: { seller_id: A } } }, { id: P2, name: 'Rope', $app: { seller_desk: { seller_id: B } } }],
    'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', email: 'a@example.com', date_created: '2026-06-01T00:00:00Z' }, { id: B, name: 'Bosun', email: 'b@example.com', date_created: '2026-06-01T00:00:00Z' }],
    ...db,
  } });
  const sync = (now = NOW) => syncOrder({ swell: functionsApi(fake.swell), settings: readSettings({}), now }, O);
  const o = () => fake.find('orders', O)!;
  return { fake, sync, o, part: (s: string) => (fake.db[SO] ?? []).find((x: Obj) => x.seller_id === s), edit: (data: Obj) => Object.assign(o(), data), line: (n: string, data: Obj) => Object.assign(o().items.find((i: Obj) => i.id === n), data) };
}

describe('orders', () => {
  it('refunded in full before it shipped: the seller isn’t told to ship it, nor that it’s late', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]));
    await t.sync();
    t.edit({ refund_total: 60, refunded: true, paid: false });
    await t.sync(NOW + DAY_MS);
    const part = t.part(A)!;
    expect(part.amounts.net).toBe(0); // they get nothing for it
    vi.useFakeTimers({ now: NOW + 10 * DAY_MS });
    await dailyCheck(requestFor(t.fake, {}) as any);
    expect.soft(t.part(A)!.status).not.toBe('to_ship');
    expect(t.part(A)!.late_at ?? null).toBeNull(); // sends “Order 1042-1 is late”
  });
  it('an item the store adds after the rest has shipped gets its own time to ship', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]));
    await t.sync();
    t.line('i1', { quantity_delivered: 1 });
    await t.sync(NOW + DAY_MS);
    const later = NOW + 21 * DAY_MS;
    t.o().items.push(item('i2', P1, 15));
    t.edit({ grand_total: 75, payment_total: 75 });
    await t.sync(later);
    expect(orderRow(t.part(A)!, later)).toMatchObject({ status: 'part_shipped', late: false });
  });
  it('paid days after it was placed: it’s still the order of the seller it was bought from', async () => {
    const t = setup(orderOf([item('i1', P1, 60)], { paid: false, payment_total: 0 }));
    await t.sync(); // placed, waiting for a bank transfer
    t.fake.db.products = t.fake.db.products!.filter((p) => p.id !== P1); // the store deletes the product
    t.edit({ paid: true, payment_total: 60 });
    await t.sync(NOW + 3 * DAY_MS);
    expect(t.part(A)?.status).toBe('to_ship');
  });
  it('orders from before the seller joined stay the store’s', async () => {
    // paid and shipped by the store; next day Seller Desk is installed and the product goes to a new seller
    const order = orderOf([item('i1', P1, 60, { quantity_delivered: 1 })], { date_created: '2027-01-02T09:00:00Z' });
    const t = setup(order, { 'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', email: 'a@example.com', date_created: '2027-01-05T15:00:00Z' }], shipments: [{ id: 's1', order_id: O, date_created: '2027-01-03T09:00:00Z', items: [{ order_item_id: 'i1', quantity: 1 }] }] });
    vi.useFakeTimers({ now: NOW });
    await dailyCheck(requestFor(t.fake, {}) as any);
    if (t.o().$app?.seller_desk?.sync_at) await t.sync(); // what order-sync does with that write
    const part = t.part(A);
    expect(part ? { net: part.amounts.net, payable_at: part.payable_at } : null).toBeNull();
  });
  it('a bundle of a seller waits to be shipped', async () => {
    // Swell leaves `delivery` off a bundle's order item
    const bundle = item('i1', P1, 60, { bundle_items: [{ id: 'b1', product_id: P2, delivery: 'shipment', quantity: 1, quantity_total: 1, quantity_delivered: 0 }] });
    delete (bundle as Obj).delivery;
    const t = setup(orderOf([bundle]));
    await t.sync();
    const part = t.part(A)!;
    const seen = await orderDetail(functionsApi(t.fake.swell), { id: A }, part.id, NOW);
    expect({ status: part.status, payable_at: part.payable_at, address: seen!.buyer.address1, left: seen!.lines[0].left }).toEqual({ status: 'to_ship', payable_at: null, address: '5 Quay St', left: 1 });
  });
  it('shipped at five in the afternoon of the ship-by day, in California: on time', async () => {
    const t = setup(orderOf([item('i1', P1, 60)], { date_created: '2027-01-05T20:00:00Z' }));
    await t.sync(Date.parse('2027-01-05T20:00:00Z')); // Tuesday noon in California; three working days: Friday the 8th
    expect(String(t.part(A)!.ship_by).slice(0, 10)).toBe('2027-01-08');
    const friday5pm = Date.parse('2027-01-08T17:00:00-08:00');
    expect.soft(orderRow(t.part(A)!, friday5pm).late).toBe(false);
    t.fake.db.shipments = [{ id: 's1', order_id: O, date_created: new Date(friday5pm).toISOString(), items: [{ order_item_id: 'i1', quantity: 1 }] }];
    t.line('i1', { quantity_delivered: 1 });
    await t.sync(friday5pm + 1000);
    expect(t.part(A)!.on_time).toBe(true);
  });
  it('canceled by the store after its seller had canceled an earlier item: the seller hears of it', async () => {
    const t = setup(orderOf([item('i1', P1, 60)]));
    await t.sync();
    const swell = functionsApi(t.fake.swell);
    await cancelItems(swell, { id: A, name: 'North Pier' }, t.part(A)!.id, { reason: 'Sold out', items: [{ item_id: 'i1', quantity: 1, was: 0 }] });
    t.line('i1', { price_total: 0 });
    t.o().items.push(item('i2', P1, 60)); // the store puts another item of theirs in its place
    await t.sync();
    expect(t.part(A)!.status).toBe('to_ship');
    t.edit({ canceled: true });
    await t.sync();
    expect(t.part(A)).toMatchObject({ status: 'canceled' });
    expect(t.part(A)!.canceled_by ?? null).not.toBe('seller'); // notifications/order-canceled.json only goes out without it
  });
});
