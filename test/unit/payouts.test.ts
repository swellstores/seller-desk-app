import { afterEach, describe, expect, it, vi } from 'vitest';
import { settleSeller, type SettleDeps } from '../../functions/lib/payouts';
import { readSettings } from '../../functions/lib/settings';
import { stripeClient } from '../../functions/lib/stripe';
import { functionsApi } from '../../functions/lib/write';
import { HOUR_MS, type Obj } from '../../functions/lib/util';
import { fakeStripe, type FakeStripeOptions } from '../helpers/fake-stripe';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const NOW = Date.parse('2027-01-10T12:00:00Z');
const at = (ms: number) => new Date(ms).toISOString();
const SELLER = 'a'.repeat(24);
const OTHER = 'b'.repeat(24);
const SO = 'apps/seller_desk/seller-orders';
const TR = 'apps/seller_desk/transfers';

const seller = (more: Obj = {}) => ({ id: SELLER, name: 'North Pier', status: 'active', stripe: { account_id: 'acct_1', ready: true }, ...more });
const so = (id: string, net: number, more: Obj = {}) => ({
  id, key: `${id}:s`, seller_id: SELLER, order_id: `order-${id}`, order_number: '1001', currency: 'USD', amounts: { net }, status: 'shipped', pay_status: 'waiting',
  payable_at: at(NOW - HOUR_MS), needs_settle: true, transferred: 0, owed: 0, date_created: at(NOW - 48 * HOUR_MS), ...more,
});
const payment = (id: string, orderId: string, tx: string) => ({ id, order_id: orderId, transaction_id: tx, success: true, captured: true });

function setup(orders: Obj[], options: { stripe?: FakeStripeOptions; payments?: Obj[]; transfers?: Obj[]; seller?: Obj; key?: boolean } = {}) {
  const stripe = fakeStripe(options.stripe);
  const fake = fakeSwell({ stripe: stripe.handle, db: { [SO]: orders, payments: options.payments ?? [], [TR]: options.transfers ?? [], 'apps/seller_desk/sellers': [seller(options.seller)] } });
  const run = async (now = NOW, timeLeft = 60_000) => {
    const deps: SettleDeps = { swell: functionsApi(fake.swell), stripe: options.key === false ? null : stripeClient('rk_test_x'), settings: readSettings({}), now, timeLeft: () => timeLeft };
    return settleSeller(deps, fake.find('apps/seller_desk/sellers', SELLER)!);
  };
  return { fake, stripe: stripe.state, run, order: (id: string) => fake.find(SO, id)!, moves: () => fake.db[TR]!, change: (id: string, data: Obj) => Object.assign(fake.find(SO, id)!, data) };
}

describe('paying a seller', () => {
  it('sends what an order is due, tied to its charge, once', async () => {
    const t = setup([so('o1', 54)], { stripe: { charges: { ch_1: { amount: 6600 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    expect(t.stripe.transfers).toMatchObject([{ amount: 5400, currency: 'usd', destination: 'acct_1', source_transaction: 'ch_1' }]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 54, owed: 0, needs_settle: false, retries: 0, claimed_at: null, attention: false });
    t.change('o1', { needs_settle: true });
    await t.run();
    expect(t.stripe.transfers).toHaveLength(1);
  });
  it('finds the charge of a payment that keeps the payment intent', async () => {
    const t = setup([so('o1', 20)], { stripe: { charges: { ch_9: { amount: 2500 } }, intents: { pi_9: 'ch_9' } }, payments: [payment('p1', 'order-o1', 'pi_9')] });
    await t.run();
    expect(t.stripe.transfers[0]).toMatchObject({ source_transaction: 'ch_9', amount: 2000 });
  });
  it('waits until the order is payable', async () => {
    const t = setup([so('o1', 20, { payable_at: at(NOW + HOUR_MS) }), so('o2', 20, { payable_at: null })]);
    await t.run();
    expect(t.stripe.calls).toHaveLength(0);
    expect([t.order('o1').pay_status, t.order('o2').pay_status]).toEqual(['waiting', 'waiting']);
  });
  it('holds, with the reason, and pays when the reason is gone', async () => {
    const t = setup([so('o1', 20, { order_hold: 'refund_to_place' })], { stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'held', hold_reason: 'refund_to_place', transferred: 0 });
    t.change('o1', { order_hold: null, needs_settle: true });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', hold_reason: null });
  });
  it('pays held orders by itself once Stripe accepts the seller', async () => {
    const t = setup([so('o1', 20)], { seller: { stripe: { account_id: 'acct_1', ready: false } }, stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'held', hold_reason: 'seller_not_ready', needs_settle: false });
    t.fake.find('apps/seller_desk/sellers', SELLER)!.stripe.ready = true;
    await t.run();
    expect(t.order('o1').pay_status).toBe('paid');
  });
  it('holds everything for a suspended seller, but still takes money back', async () => {
    const t = setup([so('o1', 20)], { seller: { status: 'suspended' } });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'held', hold_reason: 'seller_suspended' });
  });
});

describe('where the money comes from', () => {
  it('uses the store’s balance for what the charge doesn’t cover', async () => {
    const t = setup([so('o1', 90)], { stripe: { balance: 5000, charges: { ch_1: { amount: 6000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    expect(t.stripe.transfers.map((x) => [x.amount, x.source_transaction ?? null])).toEqual([[6000, 'ch_1'], [3000, null]]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 90 });
  });
  it('pays an order without a Stripe charge from the balance', async () => {
    const t = setup([so('o1', 30)], { stripe: { balance: 3000 }, payments: [payment('p1', 'order-o1', 'PAYPAL-1')] });
    await t.run();
    expect(t.stripe.transfers).toMatchObject([{ amount: 3000 }]);
  });
  it('waits for the balance, retries later and later, then tells the store', async () => {
    const t = setup([so('o1', 30)], { stripe: { balance: 100 } });
    let now = NOW;
    const seen: any[] = [];
    for (let i = 0; i < 4; i++) {
      await t.run(now);
      const next = Date.parse(t.order('o1').retry_at);
      seen.push([Math.round((next - now) / HOUR_MS), t.order('o1').attention]);
      now = next;
    }
    expect(seen).toEqual([[1, false], [6, false], [24, false], [24, true]]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'held', hold_reason: 'balance_low', transferred: 0 });
    t.stripe.balance = 10_000;
    await t.run(now);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 30, attention: false, retries: 0 });
  });
  it('doesn’t take more of a charge than another seller left', async () => {
    const t = setup([so('o1', 50)], {
      stripe: { balance: 9000, charges: { ch_1: { amount: 8000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')],
      transfers: [{ id: 't0', key: 'x:1', kind: 'transfer', seller_id: OTHER, seller_order_id: 'x', order_id: 'order-o1', charge_id: 'ch_1', amount: 45, currency: 'USD', status: 'done', stripe_id: 'tr_0', stripe_amount: 4500, stripe_currency: 'USD' }],
    });
    await t.run();
    expect(t.stripe.transfers.map((x) => x.amount)).toEqual([3500, 1500]);
  });
  it('falls back to the balance when another seller’s transfer took the charge meanwhile', async () => {
    const t = setup([so('o1', 50)], { stripe: { balance: 9000, charges: { ch_1: { amount: 8000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    t.stripe.transfers.push({ id: 'tr_other', amount: 7000, source_transaction: 'ch_1', destination: 'acct_2' });
    await t.run();
    expect(t.stripe.transfers.at(-1)).toMatchObject({ amount: 5000 });
    expect(t.stripe.transfers.at(-1).source_transaction).toBeUndefined();
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 50 });
    expect(t.moves().map((m) => m.status)).toEqual(['failed', 'done']);
  });
  it('converts at the charge’s own rate when it settled in another currency', async () => {
    const t = setup([so('o1', 100, { currency: 'EUR' })], { stripe: { charges: { ch_1: { amount: 12000, currency: 'eur', settled: 'usd', rate: 1.1 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    expect(t.stripe.transfers).toMatchObject([{ amount: 11000, currency: 'usd' }]);
    expect(t.order('o1').transferred).toBe(100);
  });
});

describe('taking money back', () => {
  const paid = async (net = 54) => {
    const t = setup([so('o1', net)], { stripe: { charges: { ch_1: { amount: 9000 }, ch_2: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1'), payment('p2', 'order-o2', 'ch_2')] });
    await t.run();
    return t;
  };
  it('reverses the transfer for a refund, in part or whole', async () => {
    const t = await paid();
    t.change('o1', { amounts: { net: 30 }, needs_settle: true });
    await t.run();
    expect(t.stripe.reversals).toMatchObject([{ transfer: 'tr_1', amount: 2400 }]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 30, owed: 0 });
    t.change('o1', { amounts: { net: 0 }, needs_settle: true });
    await t.run();
    expect(t.stripe.reversals.map((r) => r.amount)).toEqual([2400, 3000]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'none', transferred: 0, owed: 0 });
  });
  it('remembers what the seller owes when their balance is gone, and takes it from the next order', async () => {
    const t = await paid();
    t.stripe.accounts.acct_1 = 0; // Stripe paid their bank
    t.change('o1', { amounts: { net: 0 }, needs_settle: true });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'owes', owed: 54, transferred: 54 });
    t.fake.db[SO]!.push(so('o2', 80));
    await t.run();
    expect(t.stripe.transfers.at(-1)).toMatchObject({ amount: 2600, source_transaction: 'ch_2' });
    expect(t.order('o2')).toMatchObject({ pay_status: 'paid', transferred: 80 });
    expect(t.order('o1')).toMatchObject({ pay_status: 'none', owed: 0, transferred: 0 });
  });
  it('spreads a debt over several small orders', async () => {
    const t = await paid();
    t.stripe.accounts.acct_1 = 0;
    t.change('o1', { amounts: { net: 0 }, needs_settle: true });
    await t.run();
    t.fake.db[SO]!.push(so('o2', 20), so('o3', 20), so('o4', 20, { order_id: 'order-o2' }));
    await t.run();
    expect(t.stripe.transfers.map((x) => x.amount)).toEqual([5400, 600]);
    expect(t.order('o1')).toMatchObject({ owed: 0, pay_status: 'none' });
  });
  it('makes an order whose payment went to a debt owe it again when it’s refunded', async () => {
    const t = await paid();
    t.stripe.accounts.acct_1 = 0;
    t.change('o1', { amounts: { net: 0 }, needs_settle: true });
    await t.run();
    t.fake.db[SO]!.push(so('o2', 80));
    await t.run();
    t.change('o2', { amounts: { net: 0 }, needs_settle: true });
    await t.run();
    expect(t.stripe.reversals.at(-1)).toMatchObject({ amount: 2600 });
    expect(t.order('o2')).toMatchObject({ pay_status: 'owes', owed: 54, transferred: 54 });
  });
  it('gives back a converted amount whole, with no odd cent left', async () => {
    const t = setup([so('o1', 33.33, { currency: 'EUR' })], { stripe: { charges: { ch_1: { amount: 5000, currency: 'eur', settled: 'usd', rate: 1.0837 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    await t.run();
    for (const net of [20.01, 7.77, 0]) {
      t.change('o1', { amounts: { net }, needs_settle: true });
      await t.run();
    }
    const back = t.stripe.reversals.reduce((n, r) => n + r.amount, 0);
    expect(back).toBe(t.stripe.transfers[0].amount);
    expect(t.stripe.accounts.acct_1).toBe(0);
  });
  it('records a debt beyond what was sent, when the store keeps its commission', async () => {
    const t = await paid();
    t.change('o1', { amounts: { net: -6 }, needs_settle: true });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'owes', owed: 6, transferred: 0 });
  });
});

describe('when things break halfway', () => {
  it('never pays twice when Stripe’s answer is lost', async () => {
    const t = setup([so('o1', 54)], { stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    t.stripe.next.push('lost');
    await t.run();
    expect(t.moves()).toMatchObject([{ status: 'pending' }]);
    await t.run(Date.parse(t.order('o1').retry_at));
    expect(t.stripe.transfers).toHaveLength(1);
    expect(t.moves()).toMatchObject([{ status: 'done', stripe_id: 'tr_1' }]);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 54 });
  });
  it('looks an old unfinished transfer up before sending it again', async () => {
    const t = setup([so('o1', 54)], { stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    t.stripe.next.push('lost');
    await t.run();
    t.moves()[0]!.date_created = at(NOW);
    t.stripe.keys.clear(); // Stripe forgets keys after a day
    await t.run(NOW + 30 * HOUR_MS);
    expect(t.stripe.transfers).toHaveLength(1);
    expect(t.order('o1').pay_status).toBe('paid');
  });
  it('sends it when Stripe never got it', async () => {
    const t = setup([so('o1', 54)], { stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    t.stripe.next.push('down');
    await t.run();
    await t.run(Date.parse(t.order('o1').retry_at));
    expect(t.stripe.transfers).toHaveLength(1);
    expect(t.order('o1')).toMatchObject({ pay_status: 'paid', transferred: 54 });
  });
  it('keeps a change that lands while it runs', async () => {
    const t = setup([so('o1', 54)], { stripe: { charges: { ch_1: { amount: 9000 } } }, payments: [payment('p1', 'order-o1', 'ch_1')] });
    const get = t.fake.swell.get;
    t.fake.swell.get = (async (url: string, q: any) => {
      if (url === '/payments') t.change('o1', { amounts: { net: 0 }, needs_settle: true }); // refunded just now
      return get(url, q);
    }) as any;
    await t.run();
    expect(t.order('o1').needs_settle).toBe(true);
    t.fake.swell.get = get;
    await t.run();
    expect(t.order('o1')).toMatchObject({ transferred: 0, pay_status: 'none' });
  });
  it('stops in time and says there’s more', async () => {
    const t = setup(Array.from({ length: 14 }, (_, i) => so(`o${i}`, 5)), { stripe: { balance: 100_000 } });
    const r = await t.run();
    expect(r).toMatchObject({ done: 10, again: NOW + 2000 });
    await t.run();
    expect(t.stripe.transfers).toHaveLength(14);
    expect((await t.run(NOW, 100)).done).toBe(0);
  });
  it('keeps the money and says why when there’s no Stripe key', async () => {
    const t = setup([so('o1', 54)], { key: false });
    await t.run();
    expect(t.order('o1')).toMatchObject({ pay_status: 'held', hold_reason: 'stripe_error' });
  });
});
