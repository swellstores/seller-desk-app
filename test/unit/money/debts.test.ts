import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, PA, TR, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('a debt whose update fails once', () => {
  it('is not taken twice', async () => {
    const w = world();
    const o1 = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o1, 0); await w.days(8);
    w.stripe.accounts.acct_1 = 0; // paid out to their bank
    w.refund(o1, 60); await w.settle();
    expect(w.part(A, o1)).toMatchObject({ pay_status: 'owes', owed: 54 });
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o2, 0);
    w.failOnce((m, url, d) => m === 'PUT' && url.includes(w.part(A, o1).id) && 'owed' in d && w.db[TR]!.some((t) => t.kind === 'offset'));
    await w.days(12);
    expect([w.got('acct_1'), w.db[TR]!.filter((t) => t.kind === 'offset').map((t) => t.amount)]).toEqual([18000, [54]]);
  });
});
describe('a debt taken for an order that is canceled later', () => {
  it('is given back when the kept commission goes', async () => {
    const w = world({ settings: { commission: { commission_refunded: false } } });
    const o1 = w.place([{ product: PA, price: 100 }]);
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o2, 0); await w.days(5);
    w.refund(o1, 100); await w.days(4);
    expect(w.got('acct_1')).toBe(17000); // 10 commission taken out of the second order
    w.cancelOrder(o1); await w.days(30);
    expect(w.part(A, o1).amounts.net).toBe(0);
    expect([w.got('acct_1'), w.part(A, o1).transferred]).toEqual([18000, 0]);
  });
  it('is given back when the fee was larger than the share', async () => {
    const w = world({ settings: { commission: { fixed_fee: 5 } } });
    const o1 = w.place([{ product: PA, price: 3 }]);
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o2, 0); await w.days(8);
    w.cancel(o1, 0); await w.days(30);
    expect([w.part(A, o1).amounts.net, w.got('acct_1')]).toEqual([0, 17500]);
  });
});
