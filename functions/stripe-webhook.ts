// What Stripe tells the store: a seller's account changed, or a card payment is disputed. The body is only a pointer:
// anyone can post here, so the account or dispute is read again from Stripe with the store's key.
import { ACCOUNT_EVENTS, DISPUTE_EVENTS, recordDispute, refreshAccount } from './lib/connect';
import { keyProblem, readSettings } from './lib/settings';
import { stripeClient, StripeError } from './lib/stripe';
import { errorText, isObj, resultsOf, SELLERS } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Hears from Stripe about sellers’ accounts and disputes',
  route: { methods: ['post'], public: true },
};

export async function post(req: SwellRequest) {
  const event = req.body;
  if (!isObj(event) || typeof event.type !== 'string') throw new SwellError('Not an event', { status: 400 });
  const swell = functionsApi(req.swell);
  const object = isObj(event.data) && isObj(event.data.object) ? event.data.object : {};
  const { key } = readSettings(await swell.settings()).stripe;
  if (keyProblem(key, req.environmentId)) return { received: true };
  const stripe = stripeClient(key);
  try {
    if (ACCOUNT_EVENTS.includes(event.type)) {
      const id = [event.account, object.id].find((v) => typeof v === 'string' && /^acct_[A-Za-z0-9]+$/.test(v));
      const seller = id ? resultsOf(await swell.get(SELLERS, { where: { 'stripe.account_id': id }, limit: 1 }))[0] : null;
      if (seller) await refreshAccount(swell, stripe, seller, Date.now());
    } else if (DISPUTE_EVENTS.includes(event.type) && /^(dp|du)_[A-Za-z0-9]+$/.test(String(object.id))) {
      await recordDispute(swell, stripe, String(object.id), Date.now());
    }
  } catch (err) {
    // made up, or another account's: nothing to retry
    if (err instanceof StripeError && err.status === 404) return { received: true };
    // Stripe sends it again. Its own words stay in the log: anyone can post here, and they can name the store's account.
    console.error(`seller desk: ${event.type}: ${errorText(err)}`);
    throw new SwellError('Not handled', { status: 500 });
  }
  return { received: true };
}
