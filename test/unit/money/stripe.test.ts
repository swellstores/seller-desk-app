import { afterEach, describe, expect, it, vi } from 'vitest';
import { recordDispute, refreshAccount } from '../../../functions/lib/connect';
import { HOUR_MS } from '../../../functions/lib/util';
import { A, PA, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('a transfer reversed by hand in Stripe', () => {
  it('is not taken back again from the next order', async () => {
    const w = world();
    const o1 = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o1, 0); await w.days(8);
    const t = w.stripe.transfers[0];
    w.stripe.reversals.push({ id: 'trr_hand', transfer: t.id, amount: t.amount }); w.stripe.accounts.acct_1! -= t.amount;
    w.refund(o1, 60); await w.settle();
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o2, 0); await w.days(8);
    expect([w.part(A, o1).owed, w.got('acct_1')]).toEqual([0, 18000]);
  });
});
describe('a dispute on the first of two payments', () => {
  it('holds the order once it is paid in full', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }], {}, false);
    await w.settle();
    const charge = w.pay(o, 50);
    await recordDispute(w.fake.swell as any, { get: async () => ({ charge, status: 'needs_response', amount: 5000, currency: 'usd' }) } as any, 'dp_1', Date.now());
    w.pay(o, 50); await w.settle(); w.ship(o, 0); await w.days(9);
    expect([w.part(A).order_hold, w.got('acct_1')]).toEqual(['dispute', 0]);
  });
});
describe('two account webhooks at once', () => {
  it('the older answer does not undo the newer one', async () => {
    const w = world({ sellers: [{ id: A, status: 'active', stripe: { account_id: 'acct_1', ready: false } }] });
    const answer = (ok: boolean) => ({ id: 'acct_1', details_submitted: true, payouts_enabled: ok, capabilities: { transfers: ok ? 'active' : 'pending' }, requirements: {} });
    let accepted = false;
    let slow = true;
    // Stripe answers with what is true when it's asked; the first answer takes its time
    const stripe = { get: async () => { const now = answer(accepted); if (slow) { slow = false; await new Promise((r) => setTimeout(r, 100)); } return now; } } as any;
    const first = refreshAccount(w.fake.swell as any, stripe, w.seller(A), Date.now());
    await new Promise((r) => setTimeout(r, 20));
    accepted = true;
    await Promise.all([first, refreshAccount(w.fake.swell as any, stripe, w.seller(A), Date.now())]);
    expect(w.seller(A).stripe.ready).toBe(true);
  });
});
describe('a payment to try again in an hour', () => {
  it('is tried though another order woke the seller first', async () => {
    const w = world({ stripe: { balance: 0 } });
    const o1 = w.place([{ product: PA, price: 100 }], {}, false); w.pay(o1, 100, 'PAYPAL-1');
    await w.settle(); w.ship(o1, 0); await w.days(7.0001);
    expect(w.part(A, o1).hold_reason).toBe('balance_low');
    w.stripe.balance = 100_000; w.seller(A).hold_days = 0;
    w.place([{ product: PA, price: 10, delivery: null }]);
    await w.until(Date.now() + 2 * HOUR_MS);
    expect(w.part(A, o1).pay_status).toBe('paid');
  });
});
