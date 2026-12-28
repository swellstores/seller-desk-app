import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, PA, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

// The first read of the seller's transfers after the claim fails once; Swell works again right after
const failRead = (w: ReturnType<typeof world>) => w.failOnce((m, url) => m === 'GET' && url.includes('/transfers') && Boolean(w.part(A).claimed_at));
describe('one failed read after the claim forgets the order', () => {
  it('a refund is still taken back', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle(); w.ship(o, 0); await w.days(8);
    failRead(w); w.refund(o, 100); await w.days(30);
    expect([w.got('acct_1'), w.part(A).pay_status]).toEqual([0, 'none']);
  });
  it('a payment held for a dispute is still made once it is won', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle(); w.ship(o, 0); w.dispute(o, 'open'); await w.days(8);
    failRead(w); w.dispute(o, 'won'); await w.days(30);
    expect([w.got('acct_1'), w.part(A).pay_status]).toEqual([9000, 'paid']);
  });
});
