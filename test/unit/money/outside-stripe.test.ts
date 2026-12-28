import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordDispute } from '../../../functions/lib/connect';
import { MINUTE_MS } from '../../../functions/lib/util';
import { A, DI, PA, TR, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
type World = ReturnType<typeof world>;

const paid = async (w: World, price = 100) => {
  const o = w.place([{ product: PA, price }]);
  await w.settle(); w.ship(o, 0); await w.days(8);
  return o;
};
const byHand = (w: World, amount: number) => { w.stripe.reversals.push({ id: `trr_hand${w.stripe.reversals.length}`, transfer: w.stripe.transfers[0].id, amount }); w.stripe.accounts.acct_1! -= amount; };

describe('part of a transfer reversed by hand in Stripe', () => {
  it('counts for the refund it was made for', async () => {
    const w = world();
    const o = await paid(w);
    expect(w.got('acct_1')).toBe(9000);
    byHand(w, 4500); // half of the order: the store takes the seller's half back, then refunds the shopper
    w.refund(o, 50); await w.days(2);
    expect([w.part(A).amounts.net, w.got('acct_1')]).toEqual([45, 4500]);
  });
  it('isn’t taken again from the next order when the rest has gone to their bank', async () => {
    const w = world();
    const o = await paid(w);
    byHand(w, 4500); w.stripe.accounts.acct_1 = 0;
    w.refund(o, 50); await w.settle();
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o2, 0); await w.days(9);
    expect([w.part(A, o).owed, w.got('acct_1')]).toEqual([0, 4500 + 18000]);
  });
  it('and a little too much of it: the seller isn’t shown as paid in full', async () => {
    const w = world();
    const o = await paid(w);
    byHand(w, 5000); // the shopper's 50, though the seller had only 45 of them
    w.refund(o, 50); await w.days(30);
    // due 45, holds 40: either the 5 are sent, or the order says that they aren't
    expect([w.got('acct_1'), w.part(A).pay_status]).not.toEqual([4000, 'paid']);
  });
});

describe('a payment Stripe never answered', () => {
  const down = async (w: World) => {
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle(); w.ship(o, 0); await w.settle();
    w.stripe.next.push('down'); // nothing happened at Stripe
    await w.days(7.0002);
    expect([w.db[TR]!.map((t) => t.status), w.stripe.transfers.length]).toEqual([['pending'], 0]);
    return o;
  };
  it('isn’t sent once the order is disputed', async () => {
    const w = world();
    const o = await down(w);
    w.dispute(o, 'open'); await w.days(1);
    expect([w.part(A).order_hold, w.got('acct_1')]).toEqual(['dispute', 0]);
  });
  it('isn’t sent to a seller who was suspended meanwhile', async () => {
    const w = world();
    await down(w);
    w.seller(A).status = 'suspended'; await w.days(1);
    expect(w.got('acct_1')).toBe(0);
  });
});

describe('a payment whose answer was lost, and a seller with a new Stripe account since', () => {
  it('isn’t made twice', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle(); w.ship(o, 0); await w.settle();
    w.stripe.next.push('lost'); // Stripe made it, the answer never came
    await w.days(7.0002);
    expect(w.got('acct_1')).toBe(9000);
    w.seller(A).stripe = { account_id: 'acct_9', ready: true }; // disconnected the old one and set up another
    await w.days(3);
    expect(w.got('acct_1') + w.got('acct_9')).toBe(9000);
  });
});

describe('an error Stripe keeps for a day with the payment’s key', () => {
  // "Subsequent requests with the same key return the same result, including 500 errors": https://docs.stripe.com/api/idempotent_requests
  it('doesn’t keep the seller’s other orders waiting', async () => {
    const w = world();
    const o1 = w.place([{ product: PA, price: 100 }]); const o2 = w.place([{ product: PA, price: 50 }]);
    await w.settle(); w.ship(o1, 0); await w.until(Date.now() + 60 * MINUTE_MS); w.ship(o2, 0); await w.settle();
    w.stripe.keys.set(`seller-desk:${w.part(A, o1).id}:1`, { status: 500, body: { error: { type: 'api_error', message: 'Something went wrong on Stripe’s end.' } } });
    await w.days(7.4); // hours after the second one's time
    expect(w.db[TR]!.find((t) => t.seller_order_id === w.part(A, o1).id)?.status).toBe('pending');
    expect(w.part(A, o2).pay_status).toBe('paid');
  });
});

describe('a debt that takes a whole payment', () => {
  it('goes down by it, also when the run stops right after writing that', async () => {
    const w = world();
    const o1 = await paid(w, 60);
    w.stripe.accounts.acct_1 = 0; // paid out to their bank
    w.refund(o1, 60); await w.settle();
    expect(w.part(A, o1).owed).toBe(54);
    const o2 = w.place([{ product: PA, price: 50 }]);
    await w.settle(); w.ship(o2, 0);
    w.failOnce((m, url, d) => m === 'PUT' && url.includes(w.part(A, o1).id) && 'owed' in d && w.db[TR]!.some((t) => t.kind === 'offset'));
    await w.days(30);
    expect(w.db[TR]!.filter((t) => t.kind === 'offset').map((t) => t.amount)).toEqual([45]);
    expect([w.part(A, o1).owed, w.part(A, o1).transferred]).toEqual([9, 9]);
  });
});

describe('two webhooks about one dispute', () => {
  it('the older answer isn’t saved over the newer one', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle();
    const charge = w.db.payments![0]!.transaction_id;
    let status = 'under_review';
    let slow = false;
    const stripe = { get: async () => { const now = { charge, status, amount: 10000, currency: 'usd' }; if (slow) { slow = false; await new Promise((r) => setTimeout(r, 60)); } return now; } } as any;
    await recordDispute(w.fake.swell as any, stripe, 'dp_1', Date.now());
    slow = true;
    status = 'needs_response';
    const updated = recordDispute(w.fake.swell as any, stripe, 'dp_1', Date.now());
    await new Promise((r) => setTimeout(r, 10));
    status = 'won';
    await Promise.all([updated, recordDispute(w.fake.swell as any, stripe, 'dp_1', Date.now())]);
    w.ship(o, 0); await w.days(9);
    expect([w.db[DI]![0]!.status, w.got('acct_1')]).toEqual(['won', 9000]);
  });
});

describe('a store in Icelandic krónur', () => {
  // "two-decimal value, where the decimal amount is always 00": https://docs.stripe.com/currencies#special-cases
  it('sends whole krónur', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 1995 }], { currency: 'ISK' }); // less 10%: 1795.50
    await w.settle(); w.ship(o, 0); await w.days(8);
    expect(w.stripe.transfers.map((t) => t.amount % 100)).toEqual([0]);
  });
});
