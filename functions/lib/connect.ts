// Stripe Connect: a seller's account, the store's setup check, and what Stripe tells us afterwards. A webhook's body only
// says where to look: everything is read again from Stripe with the store's own key before it's believed.
import { fromMinor } from './money';
import { withLock } from './lock';
import { FORM, type Answer } from './sellers';
import type { StoreApi } from './store-api';
import { accountState, isStripeId, newAccountParams, StripeError, type Stripe } from './stripe';
import { appOf, DISPUTES, isDuplicate, isObj, MINUTE_MS, resultsOf, SELLERS, type Obj } from './util';

const iso = (ms: number) => new Date(ms).toISOString();
const isAccountId = (v: unknown): v is string => typeof v === 'string' && /^acct_[A-Za-z0-9]+$/.test(v);

export const stripeProblem = (err: unknown): string => {
  if (!(err instanceof StripeError)) return 'Something went wrong. Please try again.';
  if (err.status === 0 || err.status >= 500) return 'Stripe isn’t answering right now. Please try again in a minute.';
  if (/country/i.test(err.message) && err.status === 400) return 'Stripe can’t pay sellers in this country from this store.';
  return 'The store’s Stripe account can’t do this yet. Please contact the store.';
};

// Reads a seller's account from Stripe and keeps what matters. A seller who just became payable gets their waiting orders paid.
// One at a time: Stripe sends several messages as a seller finishes, and an older answer must not be saved over a newer one.
export async function refreshAccount(swell: StoreApi, stripe: Stripe, seller: Obj, now: number): Promise<Obj> {
  if (!seller.stripe?.account_id) return seller;
  return withLock(swell, `stripe:${seller.id}`, async () => readAccount(swell, stripe, await swell.get(`${SELLERS}/${seller.id}`), now));
}

async function readAccount(swell: StoreApi, stripe: Stripe, seller: Obj, now: number): Promise<Obj> {
  const id = seller.stripe?.account_id;
  let state;
  try {
    state = accountState(await stripe.get(`/accounts/${id}`));
  } catch (err) {
    // disconnected, or made with another Stripe account
    if (!(err instanceof StripeError) || (err.status !== 403 && err.status !== 404)) throw err;
    state = { account_id: id, ready: false, details_submitted: false, payouts_enabled: false, due: [], disabled_reason: 'disconnected', country: null, currency: null };
  }
  const was = seller.stripe ?? {};
  const next = { ...state, date_ready: state.ready ? was.date_ready ?? iso(now) : was.date_ready ?? null, date_checked: iso(now) };
  const became = state.ready && was.ready !== true;
  // `due` is replaced whole. The rest is a plain write: the seller's events, and the emails they send, don't see a `$set`.
  await swell.put(`${SELLERS}/${seller.id}`, { stripe: { ...next, due: { $set: next.due } }, ...(became ? { settle_at: iso(now) } : {}) });
  return { ...seller, stripe: next };
}

const safeReturn = (v: unknown): string | null => {
  try {
    const u = new URL(String(v));
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost') ? `${u.origin}${u.pathname}` : null;
  } catch {
    return null;
  }
};

// The address where a seller gives Stripe their details. Made anew each time: Stripe's links work once.
export async function startOnboarding(swell: StoreApi, stripe: Stripe, seller: Obj, body: Obj, now: number): Promise<Answer<{ url: string }>> {
  const back = safeReturn(body.return_to);
  if (!back) return { errors: { [FORM]: 'Reload the page and try again.' } };
  try {
    // Stripe can't move an account to another country: until its details are in, a new one is made instead
    // and kept, for a seller who changes their mind and back
    const asked = String(body.country ?? '').toUpperCase();
    const plan = (s: Obj) => {
      const account = s.stripe?.disabled_reason === 'disconnected' ? undefined : (s.stripe?.account_id as string | undefined);
      const moves = /^[A-Z]{2}$/.test(asked) && asked !== String(s.country ?? '').toUpperCase() && (!account || s.stripe?.details_submitted !== true);
      return { account, moves, country: moves ? asked : String(s.country ?? '').toUpperCase() };
    };
    let { account, moves, country } = plan(seller);
    if (!account || moves) {
      if (!/^[A-Z]{2}$/.test(country)) return { errors: { country: 'Choose the country you’re paid in.' } };
      // One at a time, so clicking twice gets one account. Not by an idempotency key: Stripe repeats a refusal for a day,
      // also after the store has put right what it refused.
      account = await withLock(swell, `stripe:${seller.id}`, async () => {
        const s: Obj = await swell.get(`${SELLERS}/${seller.id}`);
        ({ account, moves, country } = plan(s));
        if (account && !moves) return account;
        const before = s.stripe?.disabled_reason === 'disconnected' ? null : s.stripe?.accounts?.[country];
        const made = isAccountId(before) ? await stripe.get(`/accounts/${before}`) : await stripe.post('/accounts', newAccountParams({ id: String(s.id), email: s.email, country, url: null, name: s.name }));
        await swell.put(`${SELLERS}/${s.id}`, { ...(moves ? { country } : {}), stripe: { ...accountState(made), due: undefined, date_checked: iso(now), accounts: { [country]: String(made.id) } } });
        return String(made.id);
      });
    }
    const link = await stripe.post('/account_links', { account, type: 'account_onboarding', refresh_url: `${back}?stripe=again#/payments`, return_url: `${back}?stripe=done#/payments`, collection_options: { fields: 'eventually_due' } });
    return { url: String(link.url) };
  } catch (err) {
    console.error(`seller desk: onboarding of ${seller.id}: ${err instanceof Error ? err.message : err}`);
    return { errors: { [FORM]: stripeProblem(err) } };
  }
}

// The seller's own Stripe page: payouts to their bank, tax forms, bank details
export async function dashboardLink(stripe: Stripe, seller: Obj): Promise<Answer<{ url: string }>> {
  if (!seller.stripe?.account_id) return { errors: { [FORM]: 'Set up payments first.' } };
  try {
    return { url: String((await stripe.post(`/accounts/${seller.stripe.account_id}/login_links`)).url) };
  } catch (err) {
    return { errors: { [FORM]: stripeProblem(err) } };
  }
}

// ---- disputes ----

const DISPUTE: Record<string, 'open' | 'won' | 'lost'> = { won: 'won', lost: 'lost', warning_closed: 'won', charge_refunded: 'won' };

// One at a time: Stripe sends several messages about a dispute, and an older answer must not be saved over a newer one
export const recordDispute = (swell: StoreApi, stripe: Stripe, id: string, now: number): Promise<boolean> => withLock(swell, `dispute:${id}`, () => readDispute(swell, stripe, id, now));

async function readDispute(swell: StoreApi, stripe: Stripe, id: string, now: number): Promise<boolean> {
  const d = await stripe.get(`/disputes/${id}`);
  const ids = [d.charge, d.payment_intent].filter(isStripeId);
  if (!ids.length) return false;
  const payment = resultsOf(await swell.get('/payments', { where: { transaction_id: { $in: ids } }, limit: 1, fields: 'order_id,date_created' }))[0];
  // Stripe can be quicker than the store: a payment that isn't saved yet, or an order that isn't divided yet, is asked for
  // again later. An older one is another shop's, or has nothing of a seller's in it.
  const fresh = (ms: number) => now - ms < 10 * MINUTE_MS;
  if (!payment?.order_id) {
    if (fresh(Number(d.created) * 1000)) throw new Error(`the payment of dispute ${id} isn’t saved yet`);
    return false;
  }
  const order = await swell.get(`/orders/${payment.order_id}`, { fields: 'number,$app' });
  // a seller's: divided, or placed and waiting to be paid in full, when it finds the dispute as it's divided
  if (appOf(order).split !== true && !isObj(appOf(order).bought)) {
    if (appOf(order).split !== false && fresh(Date.parse(String(payment.date_created)))) throw new Error(`the order of dispute ${id} isn’t divided yet`);
    return false;
  }
  const status = DISPUTE[String(d.status)] ?? 'open';
  const currency = String(d.currency ?? 'usd').toUpperCase();
  const due = isObj(d.evidence_details) && typeof d.evidence_details.due_by === 'number' ? iso(d.evidence_details.due_by * 1000) : null;
  const data = { status, amount: fromMinor(Number(d.amount) || 0, currency), currency, reason: String(d.reason ?? ''), date_evidence_due: due, ...(status !== 'open' ? { date_closed: iso(now) } : {}) };
  const has = resultsOf(await swell.get(DISPUTES, { where: { stripe_id: id }, limit: 1 }))[0];
  if (has) {
    if (has.status !== status || has.amount !== data.amount) await swell.put(`${DISPUTES}/${has.id}`, data);
    return true;
  }
  try {
    await swell.post(DISPUTES, { stripe_id: id, charge_id: d.charge ?? null, order_id: payment.order_id, order_number: String(order.number ?? ''), ...data });
  } catch (err) {
    if (!isDuplicate(err, 'stripe_id')) throw err;
  }
  return true;
}

// ---- the store's setup ----

export const ACCOUNT_EVENTS = ['account.updated', 'account.application.deauthorized', 'payout.failed'];
export const DISPUTE_EVENTS = ['charge.dispute.created', 'charge.dispute.updated', 'charge.dispute.closed'];

export interface StripeCheck { ok: boolean; message: string }

// Everything that would otherwise fail later, on the day a seller is due: the key's permissions, whether it's the account
// checkout charges, whether Connect is on, and that Stripe tells us about sellers and disputes.
export async function checkStripe(swell: StoreApi, stripe: Stripe, webhookUrl: string | null): Promise<StripeCheck> {
  const no = (message: string): StripeCheck => ({ ok: false, message });
  try {
    await stripe.get('/accounts', { limit: 1 });
  } catch (err) {
    if (!(err instanceof StripeError)) throw err;
    if (err.status === 401) return no('Stripe doesn’t accept this key. Copy it again from Stripe › Developers › API keys.');
    if (/connect/i.test(err.message) && err.status === 400) return no('Turn on Connect in Stripe first: dashboard.stripe.com/connect.');
    if (err.status === 403) return no('This key can’t manage connected accounts. In Stripe, give it Write access to all Connect resources.');
    return no('Stripe isn’t answering right now. Try again in a minute.');
  }
  const paid = resultsOf(await swell.get('/payments', { where: { success: true, method: 'card' }, sort: 'date_created desc', limit: 10, fields: 'transaction_id' })).map((p) => p.transaction_id).find(isStripeId);
  if (paid) {
    try {
      await stripe.get(`/${paid.startsWith('pi_') ? 'payment_intents' : 'charges'}/${paid}`);
    } catch (err) {
      if (err instanceof StripeError && err.status === 404) return no('This key is from another Stripe account than the one your checkout charges. Sellers are paid from your checkout’s account, so use a key from there.');
      if (err instanceof StripeError && err.status === 403) return no('This key can’t read charges. In Stripe, give it Read access to Charges.');
      throw err;
    }
  }
  try {
    await stripe.get('/disputes', { limit: 1 });
  } catch (err) {
    if (err instanceof StripeError && err.status === 403) return no('This key can’t read disputes. In Stripe, give it Read access to Disputes.');
    throw err;
  }
  if (webhookUrl) {
    try {
      const list = await stripe.get('/webhook_endpoints', { limit: 100 });
      const has = (Array.isArray(list.data) ? list.data : []).filter((w: Obj) => w.url === webhookUrl && w.status === 'enabled');
      const covers = (events: string[]) => has.some((w: Obj) => events.every((e) => (w.enabled_events ?? []).includes(e)));
      if (!covers(ACCOUNT_EVENTS)) await stripe.post('/webhook_endpoints', { url: webhookUrl, connect: true, enabled_events: ACCOUNT_EVENTS, description: 'Seller Desk: sellers’ accounts' });
      if (!covers(DISPUTE_EVENTS)) await stripe.post('/webhook_endpoints', { url: webhookUrl, enabled_events: DISPUTE_EVENTS, description: 'Seller Desk: disputes' });
    } catch (err) {
      if (err instanceof StripeError && err.status === 403) return no('This key can’t add webhooks, so Seller Desk wouldn’t hear about disputes. In Stripe, give it Write access to Webhook Endpoints.');
      if (err instanceof StripeError && err.status === 400) return no(`Stripe refused the webhook: ${err.message}`);
      throw err;
    }
  }
  return { ok: true, message: paid ? 'Stripe is connected. Sellers can set up their payments.' : 'Stripe is connected. We’ll know for sure it’s your checkout’s account after your first card payment.' };
}
