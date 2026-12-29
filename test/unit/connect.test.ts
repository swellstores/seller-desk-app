import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkStripe, dashboardLink, recordDispute, refreshAccount, startOnboarding } from '../../functions/lib/connect';
import { openSellers, sellerOfCategory, sellerOfProduct, sellInfo, unavailable } from '../../functions/lib/market';
import { readSettings } from '../../functions/lib/settings';
import { stripeClient } from '../../functions/lib/stripe';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { post as webhook } from '../../functions/stripe-webhook';
import guard from '../../functions/order-guard';
import { fakeStripe, type FakeStripeOptions } from '../helpers/fake-stripe';
import { fakeSwell, requestFor } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const id = (c: string) => c.repeat(24);
const [A, B, P1, P2, O, PAGE] = [id('a'), id('b'), id('1'), id('2'), id('c'), id('e')];
const SELLERS = 'apps/seller_desk/sellers';
const DISPUTES = 'apps/seller_desk/disputes';
const READY = { id: 'acct_9', country: 'US', default_currency: 'usd', details_submitted: true, payouts_enabled: true, capabilities: { transfers: 'active' }, requirements: {} };

function setup(db: Obj = {}, options: FakeStripeOptions = {}, settings: Obj = { stripe: { stripe_key: 'rk_test_12345678' } }) {
  const bank = fakeStripe(options);
  const fake = fakeSwell({ settings, stripe: bank.handle, db: { [SELLERS]: [{ id: A, name: 'North Pier', email: 'np@example.com', country: 'US', status: 'setup' }], ...db } });
  return { bank, fake, swell: functionsApi(fake.swell), stripe: stripeClient('rk_test_x'), me: () => fake.find(SELLERS, A)! };
}

describe('a seller’s Stripe account', () => {
  const body = { return_to: 'https://shop.example/seller?x=1#/setup' };
  it('is made once, and each visit gets a new link', async () => {
    const t = setup();
    const links = await Promise.all([startOnboarding(t.swell, t.stripe, t.me(), body, NOW), startOnboarding(t.swell, t.stripe, t.me(), body, NOW)]);
    links.push(await startOnboarding(t.swell, t.stripe, t.me(), body, NOW));
    expect(Object.keys(t.bank.state.profiles)).toEqual(['acct_1']);
    expect(new Set(links.map((l) => l.url)).size).toBe(3);
    expect(t.me().stripe).toMatchObject({ account_id: 'acct_1', ready: false });
    const link = t.bank.state.calls.find((c) => c.path === '/account_links')!.body;
    expect(link).toMatchObject({ refresh_url: 'https://shop.example/seller?stripe=again#/payments', return_url: 'https://shop.example/seller?stripe=done#/payments' });
  });
  it('is made once the store has put right what Stripe refused', async () => {
    const t = setup();
    t.bank.state.next.push({ status: 400, code: '', message: 'Please review the responsibilities of managing losses for connected accounts' });
    expect((await startOnboarding(t.swell, t.stripe, t.me(), body, NOW)).errors!._form).toMatch(/contact the store/);
    expect((await startOnboarding(t.swell, t.stripe, t.me(), body, NOW)).url).toMatch(/acct_1/);
    // Stripe repeats a refusal for a day to the same idempotency key
    const keys = t.bank.state.calls.filter((c) => c.method === 'POST' && c.path === '/accounts').map((c) => c.key);
    expect(keys).toEqual([null, null]);
  });
  it('needs a country and a safe address to come back to', async () => {
    const t = setup();
    expect((await startOnboarding(t.swell, t.stripe, { ...t.me(), country: null }, body, NOW)).errors).toHaveProperty('country');
    for (const return_to of ['javascript:alert(1)', 'http://evil.example', null]) expect((await startOnboarding(t.swell, t.stripe, t.me(), { return_to }, NOW)).errors).toHaveProperty('_form');
    t.bank.state.next.push('down');
    expect((await startOnboarding(t.swell, t.stripe, t.me(), body, NOW)).errors!._form).toMatch(/isn’t answering/);
    expect((await dashboardLink(t.stripe, t.me())).errors).toBeTruthy();
  });
  it('starts over in another country until the details are in, and never after', async () => {
    const t = setup();
    await startOnboarding(t.swell, t.stripe, t.me(), body, NOW);
    await startOnboarding(t.swell, t.stripe, t.me(), { ...body, country: 'ca' }, NOW);
    expect(t.me()).toMatchObject({ country: 'CA', stripe: { account_id: 'acct_2' } });
    t.me().stripe.details_submitted = true;
    await startOnboarding(t.swell, t.stripe, t.me(), { ...body, country: 'US' }, NOW);
    expect(t.me()).toMatchObject({ country: 'CA', stripe: { account_id: 'acct_2' } });
  });
  it('pays waiting orders the moment it’s ready, and only then', async () => {
    const t = setup({}, { accounts: { acct_9: READY } });
    t.me().stripe = { account_id: 'acct_9', ready: false, due: ['external_account'] };
    await refreshAccount(t.swell, t.stripe, t.me(), NOW);
    expect(t.me()).toMatchObject({ settle_at: new Date(NOW).toISOString(), stripe: { ready: true, due: [], date_ready: new Date(NOW).toISOString() } });
    t.me().settle_at = null;
    await refreshAccount(t.swell, t.stripe, t.me(), NOW + 1000);
    expect(t.me()).toMatchObject({ settle_at: null, stripe: { date_ready: new Date(NOW).toISOString() } });
  });
  it('is no longer payable once disconnected, and can be connected afresh', async () => {
    const t = setup();
    t.me().stripe = { account_id: 'acct_gone', ready: true };
    await refreshAccount(t.swell, t.stripe, t.me(), NOW);
    expect(t.me().stripe).toMatchObject({ ready: false, disabled_reason: 'disconnected' });
    await startOnboarding(t.swell, t.stripe, t.me(), body, NOW);
    expect(t.me().stripe.account_id).toBe('acct_1');
  });
});

describe('disputes', () => {
  const dispute = (status: string) => ({ id: 'dp_1', charge: 'ch_1', payment_intent: 'pi_1', amount: 5500, currency: 'usd', reason: 'fraudulent', status, evidence_details: { due_by: NOW / 1000 } });
  const db = { payments: [{ id: '1', order_id: O, transaction_id: 'ch_1' }], orders: [{ id: O, number: '1042', $app: { seller_desk: { split: true } } }] };
  it('are kept once and closed with their outcome', async () => {
    const disputes = { dp_1: dispute('needs_response') };
    const t = setup(db, { disputes });
    await recordDispute(t.swell, t.stripe, 'dp_1', NOW);
    await recordDispute(t.swell, t.stripe, 'dp_1', NOW);
    expect(t.fake.db[DISPUTES]).toMatchObject([{ stripe_id: 'dp_1', order_id: O, order_number: '1042', amount: 55, status: 'open' }]);
    disputes.dp_1 = dispute('lost');
    await recordDispute(t.swell, t.stripe, 'dp_1', NOW);
    expect(t.fake.db[DISPUTES]).toMatchObject([{ status: 'lost', date_closed: new Date(NOW).toISOString() }]);
  });
  it('of other payments are none of our business', async () => {
    const t = setup({ ...db, orders: [{ id: O, number: '1' }] }, { disputes: { dp_1: dispute('lost') } });
    expect(await recordDispute(t.swell, t.stripe, 'dp_1', NOW)).toBe(false);
    expect(t.fake.db[DISPUTES] ?? []).toHaveLength(0);
  });
});

describe('the webhook', () => {
  const send = (t: ReturnType<typeof setup>, body: unknown) => webhook(Object.assign(requestFor(t.fake, {}), { body, environmentId: 'test' }) as any);
  it('asks for one that comes before the order is divided again, instead of losing it', async () => {
    const just = new Date(Date.now() - 3000).toISOString();
    const disputes = { dp_1: { id: 'dp_1', charge: 'ch_1', amount: 5500, currency: 'usd', reason: 'fraudulent', status: 'needs_response', created: Date.now() / 1000 } };
    const t = setup({ orders: [{ id: O, number: '1042' }], payments: [] as Obj[] }, { disputes });
    await expect(send(t, { type: 'charge.dispute.created', data: { object: { id: 'dp_1' } } })).rejects.toThrow();
    t.fake.db.payments!.push({ id: 'pay1', order_id: O, transaction_id: 'ch_1', date_created: just });
    await expect(send(t, { type: 'charge.dispute.created', data: { object: { id: 'dp_1' } } })).rejects.toThrow();
    expect(t.fake.db[DISPUTES] ?? []).toHaveLength(0);
    t.fake.db.orders![0]!.$app = { seller_desk: { split: true } };
    await send(t, { type: 'charge.dispute.created', data: { object: { id: 'dp_1' } } });
    expect(t.fake.db[DISPUTES]).toMatchObject([{ stripe_id: 'dp_1', order_id: O, status: 'open' }]);
  });
  it('believes Stripe, not the message', async () => {
    const t = setup({}, { accounts: { acct_9: { ...READY, capabilities: { transfers: 'inactive' } } } });
    t.me().stripe = { account_id: 'acct_9', ready: false };
    await send(t, { type: 'account.updated', account: 'acct_9', data: { object: { id: 'acct_9', capabilities: { transfers: 'active' }, details_submitted: true } } });
    expect(t.me().stripe.ready).toBe(false);
    expect(await send(t, { type: 'charge.dispute.created', data: { object: { id: 'dp_fake', charge: 'ch_1' } } })).toEqual({ received: true });
    expect(t.fake.db[DISPUTES] ?? []).toHaveLength(0);
    const before = t.bank.state.calls.length;
    await send(t, { type: 'charge.dispute.created', data: { object: { id: '../accounts' } } });
    await send(t, { type: 'account.updated', account: 'acct_unknown' });
    expect(t.bank.state.calls).toHaveLength(before);
    await expect(send(t, null)).rejects.toThrow();
  });
});

describe('the store’s setup check', () => {
  const hook = 'https://s:pk@s.swell.store/functions/seller_desk/stripe-webhook';
  const paid = { payments: [{ id: '1', success: true, method: 'card', transaction_id: 'ch_1' }] };
  it('sets up what Stripe tells us, once', async () => {
    const t = setup(paid, { charges: { ch_1: { amount: 100 } } });
    expect(await checkStripe(t.swell, t.stripe, hook)).toMatchObject({ ok: true });
    await checkStripe(t.swell, t.stripe, hook);
    expect(t.bank.state.webhooks).toMatchObject([{ url: hook, connect: true }, { url: hook, connect: false }]);
  });
  it('says what’s wrong in words the store can act on', async () => {
    const other = setup(paid);
    expect((await checkStripe(other.swell, other.stripe, hook)).message).toMatch(/another Stripe account/);
    const off = setup({}, { noConnect: true });
    expect((await checkStripe(off.swell, off.stripe, hook)).message).toMatch(/Turn on Connect/);
    const blind = setup(paid, { charges: { ch_1: { amount: 100 } }, noDisputes: true });
    expect((await checkStripe(blind.swell, blind.stripe, hook)).message).toMatch(/Read access to Disputes/);
  });
});

describe('what shoppers see', () => {
  const seller = { id: A, name: 'North Pier', slug: 'north-pier', status: 'active', category_id: PAGE, email: 'secret@example.com', stripe: { account_id: 'acct_9' }, internal_notes: 'slow', commission_rate: 3, about: 'Hi', logo: { url: 'https://cdn/l.png' }, date_active: '2026-10-01T00:00:00.000Z' };
  const product = (pid: string, seller_id: string | null, more: Obj = {}) => ({ id: pid, name: `Item ${pid[0]}`, active: true, $app: { seller_desk: { seller_id, listing_status: 'live', ...more } } });
  const shipped = (n: number, on_time: boolean) => Array.from({ length: n }, (_, i) => ({ id: `${on_time}${i}`, seller_id: A, on_time }));
  const market = (over: Obj = {}, orders: Obj[] = []) => setup({ [SELLERS]: [{ ...seller, ...over }], categories: [{ id: PAGE, slug: 'north-pier-co', $app: { seller_desk: { seller_id: A } } }, { id: id('d') }], products: [product(P1, A), product(P2, null)], 'apps/seller_desk/seller-orders': orders });

  it('never includes contact details, money or notes', async () => {
    const t = market();
    const settings = readSettings({});
    const all = JSON.stringify([await sellerOfCategory(t.swell, settings, PAGE), await sellerOfProduct(t.swell, settings, P1), await openSellers(t.swell)]);
    for (const secret of ['secret@', 'acct_', 'slow', 'commission']) expect(all).not.toContain(secret);
    expect(await sellerOfProduct(t.swell, settings, P1)).toMatchObject({ name: 'North Pier', slug: 'north-pier-co', handling_days: 3, on_time: null });
    expect(await sellerOfProduct(t.swell, settings, P2)).toBeNull();
    expect(await sellerOfCategory(t.swell, settings, id('d'))).toBeNull();
  });
  it('shows an on-time rate only once it means something', async () => {
    const settings = readSettings({});
    expect((await sellerOfProduct((await market({}, shipped(9, true))).swell, settings, P1))!.on_time).toBeNull();
    expect((await sellerOfProduct((await market({}, [...shipped(29, true), ...shipped(1, false)])).swell, settings, P1))!.on_time).toBe(96);
  });
  it('hides a suspended shop and says when an away one is back', async () => {
    const settings = readSettings({});
    expect(await sellerOfCategory(market({ status: 'suspended' }).swell, settings, PAGE)).toBeNull();
    expect(await sellerOfCategory(market({ status: 'away', away_until: '2027-02-01T06:00:00.000Z' }).swell, settings, PAGE)).toMatchObject({ away: { until: '2027-02-01T12:00:00.000Z' } });
  });
  it('tells people what selling costs', () => {
    expect(sellInfo(readSettings({ commission: { default_rate: 12 }, sellers: { applications: true } }), 'EUR')).toMatchObject({ open: true, commission: 12, currency: 'EUR' });
  });
  it('stops a checkout with something that can’t be sold', async () => {
    expect(await unavailable(market().swell, [P1, P2, 'x'])).toEqual([]);
    expect(await unavailable(market({ status: 'away' }).swell, [P1, P2])).toEqual(['Item 1']);
    const t = market({ status: 'suspended' });
    const run = (data: Obj) => guard(requestFor(t.fake, data) as any);
    await expect(run({ cart_id: 'x', items: [{ product_id: P1 }] })).rejects.toMatchObject({ message: expect.stringContaining('Remove it from your cart') });
    await expect(run({ cart_id: 'x', items: [{ product_id: P2 }] })).resolves.toBeUndefined();
  });
});
