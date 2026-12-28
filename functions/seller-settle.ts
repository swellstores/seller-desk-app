// One seller's money: sends what they're due and takes back what they aren't (functions/lib/payouts.ts). Everything that
// changes what a seller is due writes their `settle_at`; Swell runs one of these at a time per seller.
import { settleSeller } from './lib/payouts';
import { keyProblem, readSettings } from './lib/settings';
import { stripeClient } from './lib/stripe';
import { isObj, resultsOf, SELLER_ORDERS, SELLERS } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Pays a seller for the orders that are due',
  model: {
    events: ['apps/seller_desk/sellers/seller.created', 'apps/seller_desk/sellers/seller.updated'],
    conditions: { settle_at: { $ne: null } },
    schedule: { formula: 'settle_at' },
  },
};

const BUDGET_MS = 8000;

export default async function (req: SwellRequest) {
  const started = Date.now();
  const swell = functionsApi(req.swell);
  const [seller, raw] = await Promise.all([swell.get(`${SELLERS}/${req.data.id}`), swell.settings()]);
  if (!isObj(seller) || !seller.id) return;
  const settings = readSettings(raw);
  const stripe = keyProblem(settings.stripe.key, req.environmentId) ? null : stripeClient(settings.stripe.key);
  const result = await settleSeller({ swell, stripe, settings, now: started, timeLeft: () => BUDGET_MS - (Date.now() - started) }, seller);
  let at = result.again;
  if (at === null) {
    // The next one in line: an order that came in while this ran (no retry_at, which sorts first), or the first to try again.
    // Swell keeps one pending run per seller, so this run may have taken the place of a later one.
    const next = resultsOf(await swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, needs_settle: true }, sort: 'retry_at asc', limit: 1, fields: 'retry_at' }))[0];
    if (!next) return;
    at = Math.max(Date.now() + 1000, Date.parse(next.retry_at) || 0);
  }
  await swell.put(`${SELLERS}/${seller.id}`, { settle_at: new Date(at).toISOString() });
}
