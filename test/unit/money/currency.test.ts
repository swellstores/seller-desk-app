// Swell writes no currency_rate on an order in another currency while its rates aren’t loaded. currency_base is still
// written, so the order says that its rate is missing.
import { afterEach, expect, it, vi } from 'vitest';
import { A, PA, world } from '../../helpers/world';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('a fixed fee in the store’s currency isn’t taken as the same number of the order’s currency', async () => {
  const w = world({ settings: { commission: { fixed_fee: 300 } } }); // 300 yen, some 2 dollars
  const oid = w.place([{ product: PA, price: 60 }], { currency: 'USD', currency_base: 'JPY' }); // no currency_rate
  await w.settle();
  expect(w.part(A, oid).amounts.net).toBeGreaterThan(0);
});
