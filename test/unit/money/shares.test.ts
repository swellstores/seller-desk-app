// Who carries what on one order
import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitOrder } from '../../../functions/lib/split';
import { A, B, PA, PB, RD, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const sent = async (w: ReturnType<typeof world>, more = {}) => {
  const o = w.place([{ product: PA, price: 60 }, { product: PB, price: 40 }], more);
  await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle();
  return o;
};

describe('a return explains the refund placed on its own seller', () => {
  it('and leaves what another seller was given to carry alone', async () => {
    const w = world();
    const o = await sent(w);
    w.refund(o, 60); await w.settle(); w.placed(o, [{ seller_id: A, amount: 60 }]); await w.settle();
    w.refund(o, 20); await w.settle(); w.placed(o, [{ seller_id: B, amount: 20 }]); await w.settle();
    expect(w.part(B).amounts.net).toBe(18); // 36 less half
    w.giveBack(o, 0); await w.settle(); // the parcel the 60 was for is back
    await w.days(9);
    expect([w.part(A).amounts.net, w.part(B).amounts.net, w.got('acct_2')]).toEqual([0, 18, 1800]);
  });
  it('while the return itself isn’t refunded yet: the other seller doesn’t get their share back', async () => {
    const w = world();
    const o = await sent(w); await w.days(8);
    w.refund(o, 20); await w.settle(); w.placed(o, [{ seller_id: B, amount: 20 }]); await w.settle();
    expect(w.got('acct_2')).toBe(1800);
    w.giveBack(o, 0); await w.settle();
    expect([w.part(B).amounts.net, w.got('acct_2'), w.order(o).$app.seller_desk.to_refund]).toEqual([18, 1800, 60]);
  });
  it('the store is told to give back all of an item a seller canceled', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PB, price: 40 }]);
    await w.settle(); w.ship(o, 1); await w.settle();
    w.refund(o, 20); await w.settle(); w.placed(o, [{ seller_id: B, amount: 20 }]); await w.settle();
    w.cancel(o, 0); await w.settle();
    expect.soft(w.order(o).$app.seller_desk.to_refund).toBe(60);
    w.refund(o, w.order(o).$app.seller_desk.to_refund); await w.settle(); // the store does what it's told
    expect(w.part(B).amounts.net).toBe(18);
  });
});

describe('a restocking fee', () => {
  it('doesn’t pay for the next refund', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PA, price: 40 }]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle();
    w.giveBack(o, 0, 1, -5); w.refund(o, 55); await w.settle();
    expect(w.part(A).amounts).toMatchObject({ net: 36, refunds: 0 });
    w.refund(o, 20); await w.settle(); // half of the other item
    expect(w.part(A).amounts).toMatchObject({ net: 18, refunds: 18 });
  });
  it('the refund to place is the refund', async () => {
    const w = world();
    const o = await sent(w);
    w.giveBack(o, 0, 1, -5); w.refund(o, 55); await w.settle();
    w.refund(o, 20); await w.settle();
    expect(w.db[RD]!.find((d) => d.status === 'open')?.amount).toBe(20);
  });
});

describe('an item added after a return was refunded', () => {
  it('is unpaid, not a refund to place', async () => {
    const w = world();
    const o = await sent(w);
    w.giveBack(o, 0); w.refund(o, 60); await w.settle();
    expect(w.part(B).order_hold).toBeNull();
    w.add(o, { product: PA, price: 50 }); await w.settle(); // the exchange, not paid for yet
    expect([w.part(B).order_hold, w.db[RD]!.filter((d) => d.status === 'open').length]).toEqual(['order_unpaid', 0]);
  });
  it('with one seller: held as unpaid too', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o, 0); await w.settle(); w.giveBack(o, 0); w.refund(o, 60); await w.settle();
    w.add(o, { product: PA, price: 50 }); await w.settle();
    expect(w.part(A)).toMatchObject({ order_hold: 'order_unpaid', amounts: { refunds: 0 } });
  });
});

describe('an order refunded in full before anything was sent', () => {
  it('stays so for its seller when the store adds something else', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.refund(o, 60); await w.settle();
    expect(w.part(A).status).toBe('canceled');
    w.add(o, { product: PB, price: 30 }); w.pay(o, 30); await w.settle(); // another seller's item instead, paid for
    expect.soft([w.part(A).status, w.part(A).amounts.net]).toEqual(['canceled', 0]); // or they send what was refunded
    expect([w.part(B).status, w.part(B).order_hold]).toEqual(['to_ship', null]);
  });
});

describe('a free trial of a subscription that comes back', () => {
  it('costs its seller nothing', () => {
    // Swell's formulas: price_total is 0 for a trial, return_price_total is price × quantity_returned all the same
    const item = { id: 'i1', product_id: PA, delivery: 'shipment', price: 30, quantity: 1, quantity_canceled: 0, quantity_delivered: 1, quantity_returned: 1, subscription_trial_days: 14, price_total: 0, discount_total: 0, tax_total: 0, return_price_total: 30, return_discount_total: 0, return_tax_total: 0 };
    const order = { currency: 'USD', items: [item], shipment_total: 0, grand_total: 0, payment_total: 0, refund_total: 0 };
    const got = splitOrder(order, new Map([['i1', { seller_id: A, rate: 10 }]]), { fixed_fee: 0, commission_refunded: true, tax_to: 'store', shipping_to: 'seller', discounts_by: 'store' });
    expect(got.sellers[0]!.amounts.net).toBe(0);
  });
});

describe('a lost dispute', () => {
  it('isn’t money the store still has to refund', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.dispute(o, 'open'); await w.settle(); w.dispute(o, 'lost'); await w.settle();
    expect(w.part(A)).toMatchObject({ status: 'canceled', amounts: { net: 0 } });
    w.cancelOrder(o); await w.settle(); // the bank gave the shopper their 60: nothing is left to give back
    expect(w.order(o).$app.seller_desk.to_refund).toBe(0);
  });
});

describe('a refund of everything', () => {
  it('also ends the part of a seller whose item was free with it', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60, discount: 60 }, { product: PB, price: 40 }]); // buy one, get one
    await w.settle();
    expect(w.part(A).amounts).toMatchObject({ net: 54, customer_total: 0 });
    w.refund(o, 40); await w.settle();
    expect(w.part(B).status).toBe('canceled');
    expect([w.part(A).status, w.part(A).amounts.net]).toEqual(['canceled', 0]);
  });
  it('after a first parcel: the rest isn’t to be sent any more', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PA, price: 40 }]);
    await w.settle(); w.ship(o, 0); await w.settle();
    w.refund(o, 100); await w.days(6);
    expect([w.part(A).amounts.net, w.part(A).status === 'part_shipped', w.part(A).late_at ?? null]).toEqual([0, false, null]);
  });
});
