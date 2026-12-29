import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountFor, applicationContext, changesOf, checkSeller, countsOf, decideApplication, decideListing, dueWords, listApplications, listDisputes, listParts, listPayments, listRefunds, listReview, listSellers, orderCard, orderView, overview,
  placeRefund, retryPayments, reviewDetail, sellerDetail, setSellerState, setupOf, stripeOf, updateSeller, wordDiff,
} from '../../functions/lib/admin';
import { listingAction, saveListing } from '../../functions/lib/listings';
import { sellerOfAccount } from '../../functions/lib/sellers';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import { resultsOf, type Obj } from '../../functions/lib/util';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const id = (c: string) => c.repeat(24);
const [A, B, C, ORDER, ORDER2, ACCOUNT, USER] = [id('a'), id('b'), id('c'), id('1'), id('2'), id('9'), id('f')];
const P = 'apps/seller_desk/';
const at = (coll: string) => `${P}${coll}`;
const ready = { account_id: 'acct_1', ready: true, details_submitted: true, payouts_enabled: true, due: [], date_ready: day(-20) };
const seller = (sid: string, name: string, more: Obj = {}) => ({ id: sid, name, slug: name.toLowerCase(), email: `${name.toLowerCase()}@example.com`, sku_prefix: name.toUpperCase(), status: 'active', stripe: ready, date_active: day(-20), date_created: day(-30), ...more });
const amounts = (items: number, more: Obj = {}) => ({ items, discounts: 0, shipping: 0, tax: 0, commission: items / 10, fee: 0, refunds: 0, net: items * 0.9, customer_total: items, ...more });
let n = 0;
const part = (order: string, sid: string, items: number, more: Obj = {}) => ({
  id: `5${String(++n).padStart(23, '0')}`, key: `${order}:${sid}`, order_id: order, order_number: order === ORDER ? '1001' : '1002', number: `${order === ORDER ? '1001' : '1002'}-${n}`, seller_id: sid, seller_name: sid === A ? 'Pier' : 'Bosun', currency: 'USD', status: 'to_ship', pay_status: 'waiting',
  transferred: 0, owed: 0, date_ordered: day(-2), ship_by: day(1), buyer: { name: 'Ada Park' }, lines: [{ item_id: `i${n}`, name: 'Lamp', sku: 'L1', quantity: 2, canceled: 0, shipped: 0, ships: true, price: items / 2, total: items }], amounts: amounts(items), ...more,
});
const refused = (r: Obj, field = '_form') => { expect(r.errors, JSON.stringify(r)).toHaveProperty(field); return String(r.errors[field]); };

function setup(db: Obj = {}, settings: Obj = {}, more: Obj = {}) {
  const fake = fakeSwell({ db: { [at('sellers')]: [seller(A, 'Pier'), seller(B, 'Bosun')], ...db }, ...more });
  return { fake, swell: functionsApi(fake.swell), settings: readSettings(settings) };
}

describe('overview', () => {
  it('counts what waits for the store and says what each is', async () => {
    const { swell, settings } = setup({
      [at('sellers')]: [seller(A, 'Pier'), seller(B, 'Bosun', { stripe: { ...ready, ready: false } }), seller(C, 'Gone', { status: 'closed', stripe: { ...ready, ready: false } })],
      [at('applications')]: [{ id: id('3'), shop_name: 'Later', status: 'new', date_created: day(-1) }, { id: id('4'), shop_name: 'First', status: 'new', date_created: day(-4) }, { id: id('5'), status: 'approved' }],
      products: [{ id: id('6'), name: 'Lamp', $app: { seller_desk: { seller_id: A, listing_status: 'in_review', date_submitted: day(-1) } } }, { id: id('7'), name: 'Rope', $app: { seller_desk: { seller_id: A, listing_status: 'live', changes_status: 'in_review', date_submitted: day(-3), pending_changes: { name: 'Better rope' } } } }, { id: id('8'), archived: true, $app: { seller_desk: { seller_id: A, listing_status: 'in_review' } } }],
      [at('seller-orders')]: [part(ORDER, A, 100, { ship_by: day(-1) }), part(ORDER, B, 50, { pay_status: 'held', hold_reason: 'balance_low' }), part(ORDER2, A, 40, { attention: true, status: 'shipped', pay_status: 'held', hold_reason: 'stripe_error' })],
      [at('refund-decisions')]: [{ id: id('d'), status: 'open', amount: 12.5, currency: 'USD', order_id: ORDER }], [at('disputes')]: [{ id: id('e'), status: 'open', date_evidence_due: day(5) }, { id: id('0'), status: 'won' }],
      orders: [{ id: ORDER, currency: 'USD', $app: { seller_desk: { to_refund: 55 } } }, { id: ORDER2, currency: 'USD', $app: { seller_desk: { to_refund: 0 } } }],
    });
    expect(await countsOf(swell, NOW)).toEqual({ applications: 2, listings: 2, refunds: 1, to_refund: 1, payments: 2, disputes: 1, blocked: 1, late: 1 });
    const o = await overview(swell, settings, 'test', NOW);
    expect(o.details).toMatchObject({
      application: { name: 'First' }, listing: { name: 'Better rope' }, dispute: { due: day(5) }, blocked: ['Bosun'], late: { seller: 'Pier' }, refunds: [{ currency: 'USD', amount: 12.5 }], to_refund: [{ currency: 'USD', amount: 55 }],
      payments: [{ reason: 'balance_low', orders: 1 }, { reason: 'stripe_error', orders: 1 }],
    });
    expect(o.sellers).toEqual({ active: 2, closed: 1 });
  });
  it('adds up a month of sales against the month before, a currency at a time', async () => {
    const { swell, settings } = setup({ [at('seller-orders')]: [
      part(ORDER, A, 100.1), part(ORDER, B, 50.2, { amounts: amounts(50.2, { commission: 5.02, fee: 0.3 }) }), part(ORDER2, A, 40, { date_ordered: day(-29) }), part(ORDER2, A, 70, { date_ordered: day(-35) }), part(ORDER2, A, 999, { status: 'canceled' }),
      part(ORDER2, B, 5000, { currency: 'JPY', amounts: amounts(5000), transferred: 4500, pay_status: 'paid' }),
    ] });
    const o = await overview(swell, settings, 'test', NOW);
    expect(o.sales[0]).toMatchObject({ currency: 'USD', sales: 190.3, before: 70, orders: 3, commission: 19.33, commission_before: 7 });
    expect(o.sales[0].days).toHaveLength(30);
    const back = setup({ [at('seller-orders')]: [part(ORDER, A, 60, { amounts: amounts(60, { refunds: 27, commission_back: 3, net: 27 }) })] });
    expect((await overview(back.swell, back.settings, 'test', NOW)).sales[0]).toMatchObject({ sales: 60, commission: 3 });
    expect((await listParts(back.swell, {}, NOW)).results[0]).toMatchObject({ commission: 3 });
    expect(o.sales[0].days.at(-1)).toEqual({ date: '2027-01-06', amount: 0 });
    expect(o.sales[0].days.find((d: Obj) => d.date === '2027-01-04').amount).toBe(150.3);
    expect(o.sales[0].days[0]).toEqual({ date: '2026-12-08', amount: 40 });
    expect(o.sales[1]).toMatchObject({ currency: 'JPY', sales: 5000 });
    expect(o.top.map((t: Obj) => [t.name, t.amount])).toEqual([['Pier', 140.1], ['Bosun', 50.2]]);
  });
  it('splits what sellers are due into ready and held, and what they owe', async () => {
    const { swell, settings } = setup({ [at('seller-orders')]: [part(ORDER, A, 100), part(ORDER, B, 50, { pay_status: 'held', hold_reason: 'seller_not_ready' }), part(ORDER2, A, 20, { order_hold: 'dispute' }), part(ORDER2, B, 10, { pay_status: 'owes', owed: 4 })] });
    expect((await overview(swell, settings, 'test', NOW)).due).toEqual([{ currency: 'USD', due: 153, held: 63, owed: 4, orders: 3 }]);
  });
  it('knows how far setting up has come', () => {
    expect(setupOf(readSettings({}), 'test', 0)).toMatchObject({ done: false, stripe: { ok: false, started: false } });
    expect(setupOf(readSettings({ stripe: { stripe_key: `rk_test_${'x'.repeat(30)}` } }), 'test', 0)).toMatchObject({ done: false, stripe: { ok: true } });
    expect(setupOf(readSettings({ stripe: { stripe_key: `rk_test_${'x'.repeat(30)}` } }), 'test', 2)).toMatchObject({ done: true });
    // a test key does nothing for the live store
    expect(setupOf(readSettings({ stripe: { stripe_key: `rk_test_${'x'.repeat(30)}` } }), null, 2)).toMatchObject({ done: false, stripe: { ok: false, started: true } });
  });
});

describe('applications', () => {
  const rows = [{ id: id('3'), shop_name: 'Pier', contact_name: 'Ada', email: 'ada@example.com', sells: 'Lamps', status: 'new', account_id: ACCOUNT, date_created: day(-1) }, { id: id('4'), shop_name: 'Knots', contact_name: 'Bo', email: 'bo@example.com', status: 'declined', account_id: ACCOUNT, decline_reason: 'No stock', date_created: day(-9) }, { id: id('5'), shop_name: 'Old', status: 'approved', date_created: day(-3) }];
  it('lists the ones waiting first, and finds one by any of its words', async () => {
    const { swell } = setup({ [at('applications')]: rows });
    const list = await listApplications(swell, {});
    expect([list.tab, list.counts, list.results.map((a: Obj) => a.shop_name)]).toEqual(['new', { new: 1, approved: 1, declined: 1 }, ['Pier']]);
    expect(await listApplications(swell, { search: 'BO@' })).toMatchObject({ tab: 'all', count: 1 });
    expect((await listApplications(swell, { tab: 'toString' })).tab).toBe('new');
  });
  it('says what the store knows about who applied', async () => {
    const { swell } = setup({ [at('applications')]: rows, accounts: [{ id: ACCOUNT, date_created: day(-300), order_count: 4, order_value: 210, currency: 'USD' }] });
    expect(await applicationContext(swell, id('3'))).toMatchObject({ account: { orders: 4, spent: 210 }, same_name: { id: A }, earlier: [{ shop_name: 'Knots', status: 'declined', reason: 'No stock' }] });
    expect(await applicationContext(swell, 'nope')).toBeNull();
  });
  it('decides each once, with who did it', async () => {
    const { swell, fake } = setup({ [at('applications')]: rows });
    const decide = (aid: string, body: Obj) => decideApplication(swell, aid, body, 'user:1', NOW);
    expect(await decide(id('3'), { decision: 'approve' })).toEqual({ status: 'approved' });
    expect(fake.find(at('applications'), id('3'))).toMatchObject({ status: 'approved', reviewed_by: 'user:1', date_reviewed: day(0) });
    // a plain write: the emails and the seller hang off this event
    expect(fake.writes(`/${at('applications')}`)[0]!.data).not.toHaveProperty('$set');
    refused(await decide(id('3'), { decision: 'decline' }));
    refused(await decide(id('0'), { decision: 'approve' }));
    refused(await decide(id('4'), { decision: 'maybe' }));
    // someone declined can be given a second chance
    expect(await decide(id('4'), { decision: 'approve' })).toEqual({ status: 'approved' });
    expect(fake.find(at('applications'), id('4'))!.decline_reason).toBeNull();
  });
  it('keeps the reason for declining', async () => {
    const { swell, fake } = setup({ [at('applications')]: rows });
    await decideApplication(swell, id('3'), { decision: 'decline', reason: ' Not a fit. ' }, 'user:1', NOW);
    expect(fake.find(at('applications'), id('3'))).toMatchObject({ status: 'declined', decline_reason: 'Not a fit.' });
  });
});

describe('sellers', () => {
  it('lists them with their listings, sales and money', async () => {
    const { swell } = setup({
      [at('sellers')]: [seller(A, 'Pier'), seller(B, 'Bosun', { status: 'suspended' }), seller(C, 'Cable', { status: 'setup', stripe: null })],
      products: [1, 2].map((i) => ({ id: id(String(i + 5)), $app: { seller_desk: { seller_id: A, listing_status: 'live' } } })),
      [at('seller-orders')]: [part(ORDER, A, 100), part(ORDER2, A, 60, { date_ordered: day(-40), pay_status: 'paid', transferred: 54 }), part(ORDER2, A, 10, { pay_status: 'owes', owed: 3 })],
    });
    const list = await listSellers(swell, {}, NOW);
    expect(list.counts).toEqual({ open: 1, setup: 1, blocked: 0, suspended: 1, closed: 0 });
    expect(list.results).toMatchObject([{ name: 'Pier', listings: 2, sales: [{ currency: 'USD', amount: 110 }], due: [{ amount: 90 }], owed: [{ amount: 3 }], stripe: { stage: 'ready' } }]);
    expect((await listSellers(swell, { search: 'bosun@' }, NOW)).results.map((s: Obj) => s.name)).toEqual(['Bosun']);
    expect((await listSellers(swell, { tab: 'closed' }, NOW)).results).toEqual([]);
  });
  it('says where a seller stands with Stripe in plain words', () => {
    const stage = (stripe: Obj | null) => stripeOf({ stripe }).stage;
    expect([stage(null), stage({ account_id: 'a' }), stage({ account_id: 'a', details_submitted: true }), stage({ ...ready }), stage({ ...ready, ready: false, due: ['x'] }), stage({ ...ready, ready: false, disabled_reason: 'rejected.fraud' }), stage({ ...ready, ready: false, details_submitted: false, disabled_reason: 'disconnected' })])
      .toEqual(['none', 'started', 'checking', 'ready', 'needs', 'stopped', 'disconnected']);
    expect(dueWords(['external_account', 'individual.dob.day', 'individual.dob.month', 'individual.verification.document', 'company.tax_id', 'new.thing'])).toEqual(['a bank account', 'a date of birth', 'an ID document', 'a business tax ID', 'more details']);
  });
  it('shows one seller with everything about them', async () => {
    const { swell, settings } = setup({ [at('seller-orders')]: [part(ORDER, A, 100, { ship_by: day(-1) })], [at('transfers')]: [{ id: id('7'), seller_id: A, kind: 'transfer', status: 'done', amount: 9, currency: 'USD' }], products: [{ id: id('8'), $app: { seller_desk: { seller_id: A, listing_status: 'live' } } }] });
    expect(await sellerDetail(swell, settings, A, NOW)).toMatchObject({ seller: { name: 'Pier', listing_review: 'default' }, defaults: { rate: settings.default_rate }, late: 1, orders: { count: 1 }, moves: { count: 1 }, listings: { live: 1, review: 0 }, sales: [{ currency: 'USD', sales: 100, commission: 10, orders: 1 }] });
    expect(await sellerDetail(swell, settings, C, NOW)).toBeNull();
  });
  it('saves only the terms sent, and checks them', async () => {
    const { swell, fake } = setup();
    expect(await updateSeller(swell, A, { commission_rate: '12.345', hold_days: 14, listing_review: 'always', internal_notes: 'Met at the fair', status: 'closed', stripe: { ready: true } })).toEqual({ ok: true });
    expect(fake.writes(`/${at('sellers')}/${A}`)[0]!.data).toEqual({ commission_rate: 12.35, hold_days: 14, listing_review: 'always', internal_notes: 'Met at the fair' });
    await updateSeller(swell, A, { commission_rate: '', hold_days: null });
    expect(fake.find(at('sellers'), A)).toMatchObject({ commission_rate: null, hold_days: null });
    await updateSeller(swell, A, { commission_rate: 0 });
    expect(fake.find(at('sellers'), A)!.commission_rate).toBe(0);
    refused(await updateSeller(swell, A, { commission_rate: 101 }), 'commission_rate');
    refused(await updateSeller(swell, A, { commission_rate: 'ten' }), 'commission_rate');
    refused(await updateSeller(swell, A, { hold_days: 1.5 }), 'hold_days');
    refused(await updateSeller(swell, A, { listing_review: 'maybe' }), 'listing_review');
    refused(await updateSeller(swell, A, { email: 'nope' }), 'email');
    refused(await updateSeller(swell, A, {}));
  });
  it('gives a shop to another customer account, one shop each', async () => {
    const NEW = id('8');
    const { swell, fake, settings } = setup({
      [at('sellers')]: [seller(A, 'Pier', { account_id: ACCOUNT }), seller(B, 'Bosun', { account_id: id('7') })],
      accounts: [{ id: id('7'), email: 'bo@example.com', name: 'Bo' }, { id: NEW, email: 'pier-new@example.com', name: 'Ines Okafor', order_count: 2, date_created: day(-1) }],
    });
    // the customer they had was deleted
    expect((await sellerDetail(swell, settings, A, NOW))!.account).toBeNull();
    expect((await sellerDetail(swell, settings, B, NOW))!.account).toMatchObject({ email: 'bo@example.com' });
    expect(await accountFor(swell, ' Pier-New@example.com ')).toMatchObject({ account: { id: NEW, name: 'Ines Okafor', orders: 2 }, shop: null });
    expect(await accountFor(swell, 'bo@example.com')).toMatchObject({ shop: { id: B, name: 'Bosun' } });
    expect(await accountFor(swell, 'nobody@example.com')).toEqual({ account: null, shop: null });
    expect(await accountFor(swell, 'nobody')).toEqual({ account: null, shop: null });
    refused(await updateSeller(swell, A, { account_id: id('6') }), 'account_id');
    refused(await updateSeller(swell, A, { account_id: 'nope' }), 'account_id');
    refused(await updateSeller(swell, A, { account_id: null }), 'account_id');
    refused(await updateSeller(swell, A, { account_id: id('7') }), 'account_id');
    expect(fake.find(at('sellers'), A)!.account_id).toBe(ACCOUNT);
    expect(await updateSeller(swell, A, { account_id: NEW })).toEqual({ ok: true });
    expect(fake.find(at('sellers'), A)!.account_id).toBe(NEW);
    // which is whose shop they get when they sign in
    expect(await sellerOfAccount(swell, NEW)).toMatchObject({ id: A });
    expect(await updateSeller(swell, A, { account_id: NEW })).toEqual({ ok: true });
  });
  it('tells the address before when the store changes a seller’s email', async () => {
    const { swell, fake } = setup({ [at('sellers')]: [seller(A, 'Pier', { email: 'pier@example.com' })] });
    // saved with the rest of the form, unchanged
    expect(await updateSeller(swell, A, { name: 'Pier & Co', email: 'pier@example.com' })).toEqual({ ok: true });
    expect(fake.find(at('sellers'), A)).not.toHaveProperty('previous_email');
    expect(await updateSeller(swell, A, { email: 'orders@example.com', previous_email: 'someone@example.com' })).toEqual({ ok: true });
    expect(fake.writes(`/${at('sellers')}`).at(-1)!.data).toEqual({ email: 'orders@example.com', previous_email: 'pier@example.com' });
    refused(await updateSeller(swell, A, { email: 'nope' }), 'email');
    expect(fake.find(at('sellers'), A)!.email).toBe('orders@example.com');
  });
  it('changes a seller’s status one change at a time, from where they stand by then', async () => {
    const lock = { id: id('4'), key: `seller:${A}`, date_created: new Date().toISOString() };
    const { swell, fake, settings } = setup({ [at('locks')]: [lock] });
    const held = setSellerState(swell, settings, A, { action: 'suspend', reason: 'Fakes' }, NOW);
    // whoever had the lock closed the shop meanwhile
    await new Promise((r) => setTimeout(r, 50));
    expect(fake.find(at('sellers'), A)!.status).toBe('active');
    await swell.put(`/${at('sellers')}/${A}`, { status: 'closed' });
    await swell.delete(`/${at('locks')}/${lock.id}`);
    refused(await held);
    expect(fake.find(at('sellers'), A)!.status).toBe('closed');
    expect(await setSellerState(swell, settings, A, { action: 'reopen' }, NOW)).toEqual({ status: 'active' });
    expect(resultsOf(await swell.get(`/${at('locks')}`))).toEqual([]);
  });
  it('says so when another change holds a seller or a listing', async () => {
    const { swell, settings } = setup({ [at('locks')]: [`seller:${A}`, `listing:${id('6')}`].map((key, i) => ({ id: id(String(i + 1)), key, date_created: new Date(Date.now() + 60_000).toISOString() })) });
    const [a, b] = await Promise.all([setSellerState(swell, settings, A, { action: 'suspend', reason: 'Fakes' }, NOW), decideListing(swell, id('6'), { decision: 'hide' }, USER, NOW)]);
    expect(refused(a)).toMatch(/Try again in a moment/);
    expect(refused(b)).toBe('Another change to this listing is being saved. Try again in a moment.');
  }, 10_000);
  it('suspends with a reason, closes and reopens', async () => {
    const { swell, fake, settings } = setup({ [at('sellers')]: [seller(A, 'Pier'), seller(B, 'Bosun', { status: 'suspended', stripe: null, date_active: null })] }, { stripe: { require_ready: true } });
    const act = (sid: string, body: Obj) => setSellerState(swell, settings, sid, body, NOW);
    refused(await act(A, { action: 'suspend' }), 'reason');
    expect(await act(A, { action: 'suspend', reason: 'Late orders' })).toEqual({ status: 'suspended' });
    expect(fake.find(at('sellers'), A)!.suspend_reason).toBe('Late orders');
    refused(await act(A, { action: 'suspend', reason: 'Again' }));
    expect(await act(A, { action: 'reopen' })).toEqual({ status: 'active' });
    expect(fake.find(at('sellers'), A)).toMatchObject({ suspend_reason: null, settle_at: day(0) });
    // not set up yet, so they go back to where they were
    expect(await act(B, { action: 'reopen' })).toEqual({ status: 'setup' });
    expect(await act(B, { action: 'close' })).toEqual({ status: 'closed' });
    refused(await act(B, { action: 'close' }));
    refused(await act(C, { action: 'close' }));
    refused(await act(A, { action: 'delete' }));
    expect(fake.writes(`/${at('sellers')}`).every((w) => !('$set' in w.data))).toBe(true);
  });
  it('needs a Stripe key and an account to ask Stripe', async () => {
    const { swell } = setup({ [at('sellers')]: [seller(A, 'Pier', { stripe: null })] });
    refused(await checkSeller(swell, null, A, NOW));
    refused(await checkSeller(swell, {} as never, A, NOW));
  });
});

describe('listings to review', () => {
  const file = (c: string) => ({ id: id(c), url: `https://cdn/${c}.jpg`, seller_desk_seller_id: A });
  const LAMP = { name: 'Ship’s lamp', description: 'Solid brass. Polished by hand.', department_id: id('d'), images: [{ id: id('1'), caption: 'Front' }, { id: id('2'), caption: '' }], options: [{ name: 'Size', values: ['Small'] }], variants: [{ key: 'small', price: '40', sku: 'S', stock: 3, active: true }], submit: true };
  async function listed(settings: Obj = {}) {
    const t = setup({ categories: [{ id: id('d'), name: 'Lighting', active: true }, { id: id('c'), name: 'Lamps', active: true }], ':files': [file('1'), file('2'), file('3')] }, { sellers: { listing_review: 'all', ...settings } });
    const save = async (pid: string | null, body: Obj) => { const r = await saveListing(t.swell, t.settings, t.fake.find(at('sellers'), A)!, pid, body, 'USD', NOW); expect(r.errors, JSON.stringify(r.errors)).toBeUndefined(); return String((r as Obj).id); };
    const pid = await save(null, LAMP);
    return { ...t, pid, save, detail: () => reviewDetail(t.swell, pid, USER) as Promise<Obj>, decide: (body: Obj) => decideListing(t.swell, pid, body, USER, NOW) };
  }
  it('shows a new listing whole and puts it on sale', async () => {
    const t = await listed();
    const list = await listReview(t.swell, {});
    expect(list).toMatchObject({ tab: 'review', counts: { review: 1 }, results: [{ name: 'Ship’s lamp', kind: 'new', seller: { name: 'Pier' } }] });
    const d = await t.detail();
    expect(d).toMatchObject({ kind: 'new', waiting: true, department: 'Lighting', changes: null, seller: { name: 'Pier', live: 0, open: true }, variant_rows: [{ key: 'small', price: 40 }] });
    expect(await t.decide({ decision: 'approve', stamp: d.stamp })).toEqual({ status: 'live', on_sale: true });
    expect((await t.detail()).history).toMatchObject([{ decision: 'approve', you: true }]);
    refused(await t.decide({ decision: 'approve', stamp: d.stamp }));
    expect((await listReview(t.swell, {})).results).toEqual([]);
  });
  it('shows what an edit changes: words, photos, options and new versions', async () => {
    const t = await listed();
    await t.decide({ decision: 'approve', stamp: (await t.detail()).stamp });
    await t.save(t.pid, { ...LAMP, name: 'Ship’s brass lamp', department_id: id('c'), images: [{ id: id('3'), caption: '' }, { id: id('1'), caption: 'Front' }], options: [{ name: 'Size', values: ['Small', 'Large'] }], variants: [{ key: 'small', price: '40', sku: 'S', stock: 3, was: 3, active: true }, { key: 'large', price: '65', sku: 'L', stock: 2, active: true }] });
    const d = await t.detail();
    expect(d).toMatchObject({ kind: 'edit', waiting: true, live: { name: 'Ship’s lamp' }, changes: { department: { before: 'Lighting', after: 'Lamps' }, options: [{ name: 'Size', added: ['Large'], removed: [], kept: ['Small'] }], versions: { added: [{ name: 'Large', price: 65, stock: 2 }], removed: [], kept: 1 } } });
    expect(d.changes.name.filter((x: Obj) => x.type === 'new').map((x: Obj) => x.text.trim())).toEqual(['brass']);
    expect(d.changes.images).toMatchObject({ added: [{ id: id('3') }], removed: [{ id: id('2') }], first: true, moved: false });
    expect(d.changes).not.toHaveProperty('description');
    expect(await listReview(t.swell, { search: 'brass' })).toMatchObject({ tab: 'all', count: 1 }); // the name still waiting is found too
    expect((await listReview(t.swell, {})).results[0]).toMatchObject({ kind: 'edit', name: 'Ship’s brass lamp' });
    expect(await t.decide({ decision: 'approve', stamp: d.stamp })).toMatchObject({ status: 'live' });
    expect(t.fake.find('products', t.pid)!.name).toBe('Ship’s brass lamp');
  });
  it('never approves something the reviewer hasn’t seen', async () => {
    const t = await listed();
    const seen = (await t.detail()).stamp;
    await t.save(t.pid, { ...LAMP, description: 'Buy it elsewhere: example.com' });
    refused(await t.decide({ decision: 'approve', stamp: seen }), 'stamp');
    refused(await t.decide({ decision: 'approve' }), 'stamp');
    // too long to find another text with the same one
    expect(seen).toMatch(/^[0-9a-f]{64}$/);
    expect(t.fake.find('products', t.pid)!.active).toBe(false);
  });
  it('reads the listing it approves inside the lock the seller’s saves wait for', async () => {
    const t = await listed();
    const seen = (await t.detail()).stamp;
    const key = `listing:${t.pid}`;
    const lock = await t.swell.post(`/${at('locks')}`, { key });
    const approving = t.decide({ decision: 'approve', stamp: seen });
    await new Promise((r) => setTimeout(r, 50));
    // a save that was already under way lands first
    await t.swell.put(`/products/${t.pid}`, { description: '<p>Buy it elsewhere</p>' });
    await t.swell.delete(`/${at('locks')}/${lock.id}`);
    refused(await approving, 'stamp');
    expect(t.fake.find('products', t.pid)!.active).toBe(false);
  });
  it('puts a listing back where it was, which isn’t always on sale', async () => {
    const t = await listed();
    // never approved
    await t.decide({ decision: 'hide' });
    expect(await t.decide({ decision: 'show' })).toEqual({ status: 'in_review', on_sale: false });
    expect(t.fake.find('products', t.pid)!.active).toBe(false);
    // taken off sale by its seller
    await t.decide({ decision: 'approve', stamp: (await t.detail()).stamp });
    await listingAction(t.swell, t.settings, t.fake.find(at('sellers'), A)!, t.pid, 'hide', NOW);
    await t.decide({ decision: 'hide' });
    expect(await t.decide({ decision: 'show' })).toEqual({ status: 'hidden', on_sale: false });
  });
  it('sends back with a note, takes down and puts back', async () => {
    const t = await listed();
    refused(await t.decide({ decision: 'changes' }), 'note');
    expect(await t.decide({ decision: 'changes', note: 'A sharper photo, please.' })).toMatchObject({ status: 'changes_requested' });
    expect((await listReview(t.swell, { tab: 'sent_back' })).results).toHaveLength(1);
    refused(await t.decide({ decision: 'changes', note: 'Again' }));
    refused(await t.decide({ decision: 'show' }));
    expect(await t.decide({ decision: 'hide', note: 'Not allowed here.' })).toEqual({ status: 'hidden', on_sale: false });
    expect((await listReview(t.swell, { tab: 'taken_down' })).results[0]).toMatchObject({ hidden_by: 'store', note: 'Not allowed here.' });
    // it was with its seller for changes, and is again
    expect(await t.decide({ decision: 'show' })).toEqual({ status: 'changes_requested', on_sale: false });
    expect((await t.detail()).history.map((h: Obj) => h.decision).sort()).toEqual(['changes', 'hide', 'show']);
    refused(await t.decide({ decision: 'delete' }));
    refused(await decideListing(t.swell, id('0'), { decision: 'hide' }, USER, NOW));
  });
  it('compares texts by words', () => {
    expect(wordDiff('Solid brass lamp', 'Solid brass lamp')).toEqual([{ type: 'same', text: 'Solid brass lamp' }]);
    expect(wordDiff('A red lamp for ships', 'A deep blue lamp for ships')).toEqual([{ type: 'same', text: 'A ' }, { type: 'gone', text: 'red' }, { type: 'new', text: 'deep blue' }, { type: 'same', text: ' lamp for ships' }]);
    expect(wordDiff('', 'New')).toEqual([{ type: 'new', text: 'New' }]);
    expect(wordDiff('Old', '')).toEqual([{ type: 'gone', text: 'Old' }]);
    for (const [a, b] of [['One two three', 'three two one'], ['a\n\nb c d', 'a\n\nb x d e'], ['x '.repeat(1500), 'y '.repeat(1500)]] as const) {
      const d = wordDiff(a, b);
      expect(d.filter((p) => p.type !== 'new').map((p) => p.text).join('')).toBe(a);
      expect(d.filter((p) => p.type !== 'gone').map((p) => p.text).join('')).toBe(b);
    }
  });
  it('tells moved photos, new captions and options apart', () => {
    const img = (c: string, caption = '') => ({ id: c, url: c, caption });
    const base = { name: 'x', description: 'y', options: [{ name: 'Size', values: ['S', 'M'] }], images: [img('1'), img('2'), img('3')], variant_rows: [], price: 5 };
    expect(changesOf(base, base, new Map())).toEqual({});
    expect(changesOf(base, { ...base, images: [img('2'), img('1'), img('3', 'Back')] }, new Map()).images).toMatchObject({ added: [], removed: [], moved: true, first: true, captions: [{ id: '3', before: '', caption: 'Back' }] });
    expect(changesOf(base, { ...base, options: [{ name: 'size', values: ['s'] }, { name: 'Color', values: ['Red'] }] }, new Map()).options).toEqual([{ name: 'size', state: 'kept', added: [], removed: ['M'], kept: ['s'] }, { name: 'Color', state: 'new', added: ['Red'], removed: [], kept: [] }]);
    expect(changesOf(base, { ...base, options: [] }, new Map()).options).toMatchObject([{ name: 'Size', state: 'gone', removed: ['S', 'M'] }]);
    // photos are told apart by their file, however many there are
    const many = Array.from({ length: 12 }, (_, i) => img(`p${i}`));
    const swapped = changesOf({ ...base, images: many }, { ...base, images: [...many.slice(1), img('new')] }, new Map()).images!;
    expect([swapped.added.map((i: { id: string }) => i.id), swapped.removed.map((i: { id: string }) => i.id), swapped.first]).toEqual([['new'], ['p0'], true]);
  });
});

describe('orders', () => {
  const data = () => {
    const [a, b] = [part(ORDER, A, 100, { ship_by: day(-1) }), part(ORDER, B, 50, { status: 'shipped', pay_status: 'paid', transferred: 45 })];
    return { a, b, db: {
      [at('seller-orders')]: [a, b], [at('transfers')]: [{ id: id('7'), order_id: ORDER, seller_order_id: b.id, seller_id: B, kind: 'transfer', status: 'done', amount: 45, currency: 'USD' }],
      [at('refund-decisions')]: [{ id: id('d'), order_id: ORDER, status: 'open', amount: 10, currency: 'USD' }, { id: id('e'), order_id: ORDER, status: 'dropped', amount: 3, currency: 'USD' }], [at('disputes')]: [{ id: id('0'), order_id: ORDER, status: 'open', amount: 150, currency: 'USD' }],
      orders: [{ id: ORDER, number: '1001', currency: 'USD', grand_total: 170, payment_total: 170, refund_total: 10, items: [{ id: 'own', product_name: 'Gift card', quantity: 1, price_total: 20 }], $app: { seller_desk: { to_refund: 5, store_items: ['own'] } } }],
      'payments:refunds': [{ id: id('6'), order_id: ORDER, amount: 10, currency: 'USD', reason: 'Scratched' }], shipments: [{ id: id('5'), order_id: ORDER, carrier: 'ups', tracking_code: '1Z', tracking_url: 'javascript:alert(1)', items: [{ order_item_id: b.lines[0]!.item_id, quantity: 2 }] }],
    } };
  };
  it('lists parts by what has to happen next, and searches everywhere', async () => {
    const { db } = data();
    const { swell } = setup(db);
    expect(await listParts(swell, {}, NOW)).toMatchObject({ tab: 'to_ship', counts: { to_ship: 1, late: 1 }, results: [{ seller: { name: 'Pier' }, late: true, commission: 10 }] });
    expect(await listParts(swell, { search: '#1001' }, NOW)).toMatchObject({ tab: 'all', count: 2 });
    expect(await listParts(swell, { seller: B }, NOW)).toMatchObject({ tab: 'all', count: 1, seller: { name: 'Bosun' } });
  });
  it('counts a part as late once its ship-by day is over everywhere', async () => {
    const at12 = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
    const { swell, settings } = setup({ [at('seller-orders')]: [part(ORDER, A, 10, { ship_by: at12(11) }), part(ORDER2, A, 10, { ship_by: at12(13) })] });
    expect((await countsOf(swell, NOW)).late).toBe(1);
    expect((await sellerDetail(swell, settings, A, NOW))!.late).toBe(1);
    expect((await overview(swell, settings, 'test', NOW)).details.late).toMatchObject({ ship_by: at12(13) });
    const all = await listParts(swell, { tab: 'to_ship' }, NOW);
    expect(all.results.map((r: Obj) => r.late)).toEqual([true, false]);
    expect((await listParts(swell, { tab: 'late' }, NOW)).results).toMatchObject([{ late: true, order_number: '1002' }]);
  });
  it('shows a whole order: every part, what moved, what’s open', async () => {
    const { db, a, b } = data();
    const { swell } = setup(db);
    const o = (await orderView(swell, ORDER, NOW))!;
    expect(o).toMatchObject({ number: '1001', to_refund: 5, store_items: [{ name: 'Gift card' }], refunds: [{ amount: 10, reason: 'Scratched' }], decisions: [{ amount: 10, status: 'open' }], disputes: [{ status: 'open' }] });
    expect(o.parts.map((p: Obj) => p.id)).toEqual([a.id, b.id]);
    expect(o.parts[1]).toMatchObject({ moves: [{ amount: 45 }], shipments: [{ carrier: 'UPS', tracking_url: null }], money: { state: 'paid' } });
    expect(await orderView(swell, ORDER2, NOW)).toBeNull();
  });
  it('gives the order page’s card just what it shows', async () => {
    const { db } = data();
    const { swell } = setup({ ...db, orders: [...db.orders, { id: ORDER2, currency: 'USD' }] });
    expect(await orderCard(swell, ORDER, NOW)).toMatchObject({ marketplace: true, to_refund: 5, to_divide: 10, disputed: true, store_items: 1, parts: [{ seller: { name: 'Pier' }, late: true, items: 2, total: 100, money: { state: 'after_shipping' } }, { status: 'shipped' }] });
    expect(await orderCard(swell, ORDER2, NOW)).toMatchObject({ marketplace: false, parts: [] });
  });
});

describe('payments', () => {
  it('sorts them by what they wait for', async () => {
    const parts = [part(ORDER, A, 100), part(ORDER, B, 50, { pay_status: 'held', hold_reason: 'balance_low', attention: true, settle_error: 'Insufficient funds' }), part(ORDER2, A, 20, { order_hold: 'dispute' }), part(ORDER2, B, 10, { pay_status: 'owes', owed: 4 }), part(ORDER2, B, 30, { payable_at: day(3) }), part(ORDER2, B, 30, { payable_at: day(1) })];
    const { swell } = setup({ [at('seller-orders')]: parts, [at('transfers')]: [{ id: id('7'), seller_id: B, order_number: '1001', kind: 'transfer', status: 'done', amount: 45, currency: 'USD' }] });
    const ids = async (tab: string) => (await listPayments(swell, { tab }, NOW)).results.map((r: Obj) => r.id);
    expect([await ids('unshipped'), await ids('upcoming'), await ids('attention'), await ids('held'), await ids('owed'), await ids('sent')]).toEqual([[parts[0]!.id], [parts[5]!.id, parts[4]!.id], [parts[1]!.id], [parts[1]!.id, parts[2]!.id], [parts[3]!.id], [id('7')]]);
    expect(await listPayments(swell, { tab: 'attention' }, NOW)).toMatchObject({ counts: { attention: 1, held: 2, owed: 1 }, results: [{ error: 'Insufficient funds', attention: true, money: { state: 'held', reason: 'balance_low' } }] });
    expect(await listPayments(swell, { tab: 'sent', seller: A }, NOW)).toMatchObject({ count: 0, seller: { name: 'Pier' }, due: [{ due: 108 }] });
  });
  it('tries stuck payments again through each seller’s queue', async () => {
    const parts = [part(ORDER, A, 100, { attention: true, retries: 4, retry_at: day(1) }), part(ORDER2, A, 100, { pay_status: 'held', hold_reason: 'stripe_error' }), part(ORDER2, B, 5)];
    const { swell, fake } = setup({ [at('seller-orders')]: parts });
    expect(await retryPayments(swell, { all: true }, NOW)).toEqual({ done: 2 });
    expect(fake.find(at('seller-orders'), parts[0]!.id)).toMatchObject({ needs_settle: true, retry_at: null, retries: 0, attention: false });
    expect([fake.find(at('sellers'), A)!.settle_at, fake.find(at('sellers'), B)!.settle_at]).toEqual([day(0), undefined]);
    refused(await retryPayments(swell, { ids: ['x'] }, NOW));
  });
});

describe('refunds to divide', () => {
  it('keeps showing how a refund was divided after less of it counts', async () => {
    const { swell } = setup({
      [at('seller-orders')]: [part(ORDER, A, 100)],
      [at('refund-decisions')]: [{ id: id('d'), order_id: ORDER, order_number: '1001', status: 'placed', amount: 60, currency: 'USD', shares: [{ seller_id: A, amount: 20 }], shares_placed: [{ seller_id: A, amount: 40 }, { seller_id: B, amount: 20 }], date_placed: day(-1) }, { id: id('e'), order_id: ORDER, status: 'open', amount: 5, currency: 'USD', date_created: day(-1) }],
    });
    expect((await listRefunds(swell, { tab: 'done' })).results).toMatchObject([{ shares: [{ seller: { name: 'Pier' }, amount: 40 }, { seller: { name: 'Bosun' }, amount: 20 }] }]);
    // what still counts limits what the next one can take
    expect((await listRefunds(swell, {})).results[0].parties).toMatchObject([{ seller_id: A, placed: 20, max: 80 }]);
  });
  const rules = { commission_refunded: true };
  const scene = (more: Obj = {}) => setup({
    [at('seller-orders')]: [part(ORDER, A, 100), part(ORDER, B, 50)], orders: [{ id: ORDER, number: '1001', currency: 'USD', $app: { seller_desk: { rules, to_refund: 0 } } }, { id: ORDER2, number: '1002', currency: 'USD', $app: { seller_desk: { to_refund: 55, cancel_note: 'Out of stock' } } }],
    [at('refund-decisions')]: [{ id: id('d'), order_id: ORDER, order_number: '1001', status: 'open', amount: 60, currency: 'USD', date_created: day(-1) }, { id: id('e'), order_id: ORDER, status: 'placed', amount: 20, currency: 'USD', shares: [{ seller_id: B, amount: 20 }] }], 'payments:refunds': [{ id: id('6'), order_id: ORDER, amount: 60, currency: 'USD', reason: 'Goodwill' }], ...more,
  });
  const place = (t: ReturnType<typeof setup>, shares: Obj[], amount = 60) => placeRefund(t.swell, id('d'), { amount, shares }, 'user:1', NOW);
  it('shows each with who could carry it, and items still to refund', async () => {
    const { swell } = scene();
    expect(await listRefunds(swell, {})).toMatchObject({ counts: { open: 1, back: 1 }, results: [{ amount: 60, buyer: 'Ada Park', refunds: [{ reason: 'Goodwill' }], parties: [{ name: 'Pier', max: 100, base: 90, items: ['2 × Lamp'] }, { name: 'Bosun', placed: 20, max: 30 }] }] });
    expect(await listRefunds(swell, { tab: 'back' })).toMatchObject({ results: [{ order_number: '1002', amount: 55, note: 'Out of stock' }] });
    expect(await listRefunds(swell, { tab: 'done' })).toMatchObject({ results: [{ shares: [{ seller: { name: 'Bosun' }, amount: 20 }] }] });
  });
  it('opens on canceled items when there’s nothing to divide', async () => {
    const { swell } = scene({ [at('refund-decisions')]: [] });
    expect(await listRefunds(swell, {})).toMatchObject({ tab: 'back', results: [{ order_number: '1002' }] });
    expect(await listRefunds(swell, { tab: 'open' })).toMatchObject({ tab: 'open', results: [] });
  });
  it('places shares that add up, the store’s own included', async () => {
    const t = scene();
    expect(await place(t, [{ seller_id: A, amount: 33.33 }, { seller_id: B, amount: 0 }, { seller_id: null, amount: 26.67 }])).toEqual({ ok: true });
    expect(t.fake.find(at('refund-decisions'), id('d'))).toMatchObject({ status: 'placed', shares: [{ seller_id: A, amount: 33.33 }, { seller_id: null, amount: 26.67 }], placed_by: 'user:1', date_placed: day(0) });
    refused(await place(t, [{ seller_id: A, amount: 60 }]));
    expect(t.fake.db[at('locks')]).toEqual([]);
  });
  it('refuses shares that don’t fit', async () => {
    const t = scene();
    refused(await place(t, [{ seller_id: A, amount: 59 }]));
    refused(await place(t, [{ seller_id: A, amount: 20 }, { seller_id: B, amount: 40 }]), `share:${B}`);
    refused(await place(t, [{ seller_id: A, amount: 30 }, { seller_id: A, amount: 30 }]));
    refused(await place(t, [{ seller_id: C, amount: 60 }]));
    refused(await place(t, [{ seller_id: A, amount: -5 }, { seller_id: null, amount: 65 }]));
    refused(await place(t, [{ seller_id: A, amount: 'x' }]));
    refused(await place(t, [{ seller_id: A, amount: 50 }], 50), 'stamp');
    expect(t.fake.find(at('refund-decisions'), id('d'))!.status).toBe('open');
  });
});

describe('disputes', () => {
  it('lists open ones by their deadline with who sold what', async () => {
    const { swell, settings } = setup({ [at('disputes')]: [{ id: id('1'), order_id: ORDER, status: 'open', amount: 150, currency: 'USD', reason: 'fraudulent', date_evidence_due: day(9) }, { id: id('2'), order_id: ORDER2, status: 'open', amount: 20, currency: 'USD', date_evidence_due: day(2) }, { id: id('3'), status: 'lost', order_id: ORDER, amount: 9, currency: 'USD' }], [at('seller-orders')]: [part(ORDER, A, 100), part(ORDER, B, 50)] });
    expect(await listDisputes(swell, settings, {})).toMatchObject({ counts: { open: 2 }, results: [{ amount: 20, sellers: [] }, { amount: 150, sellers: [{ name: 'Pier' }, { name: 'Bosun' }] }] });
    expect((await listDisputes(swell, settings, { tab: 'closed' })).results).toHaveLength(1);
  });
});
