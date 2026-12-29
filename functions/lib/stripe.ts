// A small Stripe client: the calls Seller Desk makes, over fetch. The key is the store's own (settings), never logged.
import { fromMinor, toMinor } from './money';
import { isNum, isObj, resultsOf, type Obj } from './util';
import type { StoreApi } from './store-api';

const API = 'https://api.stripe.com/v1';
const VERSION = '2024-06-20';
const TIMEOUT_MS = 6000;

export class StripeError extends Error {
  constructor(message: string, readonly status: number, readonly code: string, readonly type: string) {
    super(message);
    this.name = 'StripeError';
  }
  // Stripe answered, and the answer is no: nothing happened. Otherwise (a timeout, a 5xx) it may have.
  get refused() {
    return this.status >= 400 && this.status < 500 && this.status !== 409 && this.status !== 429;
  }
}

export interface Stripe {
  get(path: string, params?: Obj, account?: string): Promise<Obj>;
  post(path: string, params?: Obj, options?: { key?: string; account?: string }): Promise<Obj>;
}

// Stripe's form encoding: {a: {b: 1}, c: [2]} → a[b]=1&c[0]=2
export function encodeForm(params: Obj): string {
  const out: string[] = [];
  const add = (name: string, v: unknown) => {
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x, i) => add(`${name}[${i}]`, x));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) add(`${name}[${k}]`, x);
    else out.push(`${encodeURIComponent(name)}=${encodeURIComponent(String(v))}`);
  };
  for (const [k, v] of Object.entries(params)) add(k, v);
  return out.join('&');
}

export function stripeClient(key: string): Stripe {
  const call = async (method: 'GET' | 'POST', path: string, params: Obj = {}, headers: Record<string, string> = {}): Promise<Obj> => {
    const form = encodeForm(params);
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(`${API}${path}${method === 'GET' && form ? `?${form}` : ''}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          'Stripe-Version': VERSION,
          ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...headers,
        },
        ...(method === 'POST' ? { body: form } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      body = await response.json().catch(() => null);
    } catch {
      throw new StripeError('Stripe didn’t answer.', 0, 'no_answer', 'connection');
    }
    if (!response.ok || !isObj(body)) {
      const e: Obj = isObj(body) && isObj(body.error) ? body.error : {};
      throw new StripeError(String(e.message ?? `Stripe answered ${response.status}`).slice(0, 300), response.status, String(e.code ?? ''), String(e.type ?? ''));
    }
    return body;
  };
  return {
    get: (path, params, account) => call('GET', path, params, account ? { 'Stripe-Account': account } : {}),
    post: (path, params, options = {}) => call('POST', path, params, {
      ...(options.key ? { 'Idempotency-Key': options.key } : {}),
      ...(options.account ? { 'Stripe-Account': options.account } : {}),
    }),
  };
}

// ---- an order's charges ----

export interface Charge {
  id: string;
  amount: number; // captured, minor units of `currency`
  currency: string; // what the shopper paid in
  settled_currency: string; // what it became in the store's Stripe balance
  rate: number; // settled = paid × rate, in major units
}

export const isStripeId = (id: unknown): id is string => typeof id === 'string' && /^(ch|py|pi)_[A-Za-z0-9]+$/.test(id);

export function chargeOf(raw: unknown): Charge | null {
  if (!isObj(raw) || raw.status !== 'succeeded' || raw.captured === false || typeof raw.id !== 'string') return null;
  const b = isObj(raw.balance_transaction) ? raw.balance_transaction : {};
  const currency = String(raw.currency ?? 'usd').toUpperCase();
  return {
    id: raw.id,
    amount: isNum(raw.amount_captured) ? raw.amount_captured : Number(raw.amount) || 0,
    currency,
    settled_currency: String(b.currency ?? currency).toUpperCase(),
    rate: isNum(b.exchange_rate) && b.exchange_rate > 0 ? b.exchange_rate : 1,
  };
}

// The Stripe charges that paid an order. A captured payment keeps its charge's id; some bank payments keep the payment
// intent's, so its charge is looked up. Payments through anything else (a gift card, PayPal) have none.
export async function chargesOf(swell: StoreApi, stripe: Stripe, orderId: string): Promise<Charge[]> {
  const payments = resultsOf(await swell.get('/payments', {
    where: { order_id: orderId }, limit: 25, sort: 'date_created asc', fields: 'id,transaction_id,success,captured,void,status,amount',
  }));
  const ids = payments.filter((p) => p.success !== false && p.captured !== false && p.void !== true && isStripeId(p.transaction_id)).map((p) => p.transaction_id as string);
  const charges = await Promise.all([...new Set(ids)].map(async (id) => {
    if (id.startsWith('pi_')) {
      const intent = await stripe.get(`/payment_intents/${id}`, { expand: ['latest_charge.balance_transaction'] });
      return chargeOf(intent.latest_charge);
    }
    return chargeOf(await stripe.get(`/charges/${id}`, { expand: ['balance_transaction'] }));
  }));
  return charges.filter((c): c is Charge => c !== null);
}

// An amount of the order's currency in the currency it settled in. The same currency needs no rate.
export function settledAmount(minor: number, from: string, charge: Pick<Charge, 'settled_currency' | 'rate'> | null): { amount: number; currency: string } {
  if (!charge || charge.settled_currency === from) return { amount: stripeWhole(minor, from), currency: from };
  return { amount: stripeWhole(toMinor(fromMinor(minor, from) * charge.rate, charge.settled_currency), charge.settled_currency), currency: charge.settled_currency };
}
// Stripe takes three-decimal currencies in tens only, and krónur and Ugandan shillings, which have no cents, in hundreds
const STEP: Record<string, number> = { BHD: 10, JOD: 10, KWD: 10, OMR: 10, TND: 10, ISK: 100, UGX: 100 };
export const stripeWhole = (minor: number, currency: string): number => {
  const step = STEP[currency.toUpperCase()] ?? 1;
  return Math.floor(minor / step) * step;
};

// ---- a seller's account ----

export interface AccountState {
  account_id: string;
  ready: boolean; // transfers to it work
  details_submitted: boolean;
  payouts_enabled: boolean; // and Stripe pays its bank
  due: string[];
  disabled_reason: string | null;
  country: string | null;
  currency: string | null;
}

export function accountState(raw: Obj): AccountState {
  const caps: Obj = isObj(raw.capabilities) ? raw.capabilities : {};
  const req: Obj = isObj(raw.requirements) ? raw.requirements : {};
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    account_id: String(raw.id),
    ready: caps.transfers === 'active' && raw.details_submitted === true,
    details_submitted: raw.details_submitted === true,
    payouts_enabled: raw.payouts_enabled === true,
    due: [...new Set([...list(req.past_due), ...list(req.currently_due)])].slice(0, 30),
    disabled_reason: typeof req.disabled_reason === 'string' ? req.disabled_reason : null,
    country: typeof raw.country === 'string' ? raw.country : null,
    currency: typeof raw.default_currency === 'string' ? raw.default_currency.toUpperCase() : null,
  };
}

// An account the seller runs from Stripe's Express dashboard: the store pays Stripe's fees and covers losses, Stripe
// collects what the law asks for. It only ever receives transfers: card payments are asked for because Stripe gives
// `transfers` alone only to platforms it has approved for that.
export const newAccountParams = (seller: { id: string; email: string; country: string; url: string | null; name: string }): Obj => ({
  country: seller.country,
  email: seller.email,
  controller: { fees: { payer: 'application' }, losses: { payments: 'application' }, stripe_dashboard: { type: 'express' } },
  capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
  business_profile: { name: seller.name, ...(seller.url ? { url: seller.url } : {}) },
  metadata: { swell_seller_id: seller.id },
});
