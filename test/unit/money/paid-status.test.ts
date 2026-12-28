import { afterEach, describe, expect, it, vi } from 'vitest';
import { PA, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

// Swell sets payment_marked on every order a payment covers
describe('an order counts as paid for ever once it was paid', () => {
  it('holds an item added after payment until it is paid for', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle();
    w.add(o, { product: PA, price: 200 });
    await w.settle();
    w.ship(o, 0); w.ship(o, 1);
    await w.days(10);
    expect(w.order(o).payment_total).toBe(60);
    expect(w.got('acct_1')).toBeLessThanOrEqual(6000);
  });
  it('pays nothing for an order whose payment was voided', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.void(o); w.ship(o, 0); await w.days(10);
    expect(w.got('acct_1')).toBe(0);
  });
});
