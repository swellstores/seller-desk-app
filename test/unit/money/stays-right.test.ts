import { afterEach, describe, expect, it, vi } from 'vitest';
import { shipOrder } from '../../../functions/lib/area';
import { functionsApi } from '../../../functions/lib/write';
import type { Obj } from '../../../functions/lib/util';
import { fakeSwell } from '../../helpers/fake-swell';
import { A, B, PA, PB, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
type World = ReturnType<typeof world>;
const mark = (w: World, o: string, on: boolean) => { w.order(o).payment_marked = on; w.cancel(o, 0, 0); };

describe('a bundle the store sent one thing of', () => {
  // Swell checks a shipment’s items only when it’s asked to, which the app doesn’t do
  it('ships', async () => {
    const [S1, P, O, S] = ['a', '9', 'c', '1'].map((c) => c.repeat(24)) as [string, string, string, string];
    const inside = [{ id: 'b1', product_id: P, delivery: 'shipment', quantity: 1, quantity_total: 1, quantity_delivered: 1 }, { id: 'b2', product_id: P, delivery: 'shipment', quantity: 2, quantity_total: 2, quantity_delivered: 0 }];
    let checked: unknown;
    const fake = fakeSwell({
      db: {
        orders: [{ id: O, items: [{ id: 'i1', product_id: P, product_name: 'Set', quantity: 1, quantity_canceled: 0, quantity_delivered: 0, bundle_items: inside }] }],
        shipments: [{ id: 's1', order_id: O, items: [{ order_item_id: 'i1', bundle_item_id: 'b1', quantity: 1 }] }],
        'apps/seller_desk/seller-orders': [{ id: S, seller_id: S1, order_id: O, status: 'to_ship', currency: 'USD', lines: [{ item_id: 'i1', product_id: P, name: 'Set', ships: true, quantity: 1, canceled: 0, returned: 0, shipped: 0 }] }],
      },
      fail: (method, url, data: Obj) => { if (method === 'POST' && url === '/shipments') checked = data.$validate_items; return null; },
    });
    expect(await shipOrder(functionsApi(fake.swell), { id: S1, name: 'x' }, S, { key: 'form-0001', items: [{ item_id: 'i1', quantity: 1 }] })).toEqual({ ok: true });
    expect(checked).toBeUndefined();
    // Swell then counts b1 as 2 of 1 and b2 as 2 of 2: min(2/1, 2/2) = 1 bundle delivered
    const sent = (b: string) => fake.db.shipments!.flatMap((s: Obj) => s.items).filter((i: Obj) => i.bundle_item_id === b).reduce((n: number, i: Obj) => n + i.quantity, 0);
    expect(Math.trunc(Math.min(sent('b1') / 1, sent('b2') / 2))).toBe(1);
  });
});
describe('stays right', () => {
  it('marked by hand, then an item added and paid by card: no hold', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 60 }], {}, false);
    await w.settle(); mark(w, o, true); await w.settle(); w.add(o, { product: PA, price: 50 }); await w.settle(); w.pay(o, 50); await w.settle();
    expect(w.part(A).order_hold).toBeNull();
  });
  it('half by card, the rest marked by hand: no hold', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 60 }], {}, false);
    await w.settle(); w.pay(o, 30); await w.settle(); mark(w, o, true); await w.settle();
    expect(w.part(A).order_hold).toBeNull();
  });
  it('an item canceled before the order was paid, then a refund: not “unpaid”', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 60 }, { product: PA, price: 40 }], {}, false);
    await w.settle(); w.cancel(o, 1); await w.settle(); w.pay(o, 60); await w.settle(); w.ship(o, 0); await w.settle(); w.refund(o, 20); await w.settle();
    expect(w.part(A)).toMatchObject({ order_hold: null, amounts: { net: 36 } });
  });
  it('a payment Stripe answers with a saved 500 is made in the end', async () => {
    const w = world(); const o1 = w.place([{ product: PA, price: 100 }]); const o2 = w.place([{ product: PA, price: 50 }]);
    await w.settle(); w.ship(o1, 0); await w.until(Date.now() + 3600_000); w.ship(o2, 0); await w.settle();
    const key = `seller-desk:${w.part(A, o1).id}:1`;
    w.stripe.keys.set(key, { status: 500, body: { error: { type: 'api_error', message: 'x' } } });
    await w.days(8); w.stripe.keys.delete(key); await w.days(3); // forgotten after a day
    expect([w.part(A, o1).pay_status, w.got('acct_1')]).toEqual(['paid', 13500]);
  });
});
describe('outside the app', () => {
  it('a reversal by hand after the debt was written isn’t also taken from the next order', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o, 0); await w.days(8);
    w.stripe.accounts.acct_1 = 0; w.refund(o, 60); await w.settle();
    w.stripe.reversals.push({ id: 'trr_hand', transfer: w.stripe.transfers[0].id, amount: 5400 });
    const o2 = w.place([{ product: PA, price: 200 }]); await w.settle(); w.ship(o2, 0); await w.days(9);
    expect(w.got('acct_1')).toBe(18000);
  });
  it('a dispute lost over a returned item isn’t charged to the other seller', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 60 }, { product: PB, price: 40 }]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle(); w.giveBack(o, 0); await w.settle();
    w.dispute(o, 'open', 60); await w.settle(); w.dispute(o, 'lost'); await w.settle();
    expect([w.part(A).amounts.net, w.part(B).amounts.net, w.order(o).$app.seller_desk.to_refund]).toEqual([0, 36, 0]);
  });
  it('part of a transfer in dinars is taken back in tens too', async () => {
    const w = world(); const o = w.place([{ product: PA, price: 10 }], { currency: 'KWD' }, false);
    w.charges.ch_k = { amount: 10000, currency: 'kwd' }; w.pay(o, 10, 'ch_k');
    await w.settle(); w.ship(o, 0); await w.days(8); w.refund(o, 3.33); await w.days(2);
    expect(w.stripe.reversals.map((r) => r.amount % 10)).toEqual([0]);
  });
});
