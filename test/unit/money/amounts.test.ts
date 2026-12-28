import { afterEach, describe, expect, it, vi } from 'vitest';
import { splitOrder } from '../../../functions/lib/split';
import { A, PA, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const RULES = { commission_refunded: true, tax_to: 'store', shipping_to: 'seller', discounts_by: 'store', fixed_fee: 0, disputes_by: 'store' } as const;

describe('tax inside the shipping price', () => {
  it('stays with the store that remits it', () => {
    const order = { currency: 'EUR', payment_total: 112, grand_total: 112, item_tax_included: true, shipment_total: 12, shipment_tax: 2, shipment_tax_included: true, items: [{ id: 'a', price: 100, quantity: 1, price_total: 100, tax_total: 16.67, delivery: 'shipment' }] };
    const s = splitOrder(order, new Map([['a', { seller_id: 's1', rate: 0 }]]), RULES).sellers[0]!;
    expect([s.amounts.tax, s.amounts.net]).toEqual([-1867, 9333]);
  });
});
describe('a fixed fee on an order in another currency', () => {
  it('is worth the same', async () => {
    const w = world({ settings: { commission: { fixed_fee: 5 } } }); // 5 dollars
    w.place([{ product: PA, price: 10000 }], { currency: 'JPY', currency_rate: 150 });
    await w.settle();
    expect(w.part(A).amounts.fee).toBe(750);
  });
});
