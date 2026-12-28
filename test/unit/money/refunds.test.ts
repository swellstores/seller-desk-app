import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, B, PA, PB, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('refunds the store placed', () => {
  it('a return after one leaves the next refund to place', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PB, price: 40 }]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.days(1);
    w.refund(o, 60); await w.settle();
    w.placed(o, [{ seller_id: A, amount: 60 }]); await w.settle();
    w.giveBack(o, 0); await w.settle(); // the parcel is back
    w.refund(o, 20); await w.settle(); // and something off the other item
    expect(w.order(o).$app.seller_desk.attention || w.part(B).amounts.refunds > 0).toBe(true);
  });
  it('one that failed does not decide the next', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PB, price: 40 }]);
    await w.settle();
    const r = w.refund(o, 15); await w.settle();
    w.placed(o, [{ seller_id: A, amount: 15 }]); await w.settle();
    w.voidRefund(r); await w.settle();
    w.refund(o, 15); await w.settle(); // this one is for the other seller's item
    expect([w.order(o).$app.seller_desk.attention, w.part(A).amounts.refunds]).toEqual([true, 0]);
  });
});
describe('a restocking fee', () => {
  it('is not money the store has to refund', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o, 0); await w.settle();
    w.giveBack(o, 0, 1, -5); w.refund(o, 55); await w.settle();
    expect(w.order(o).payment_balance).toBe(0); // Swell: nothing left to give back
    expect(w.order(o).$app.seller_desk.to_refund).toBe(0);
  });
});
