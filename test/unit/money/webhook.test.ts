// Two public ways into the store's Stripe account: the webhook anyone can post to, and a seller's own setup form
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startOnboarding } from '../../../functions/lib/connect';
import { stripeClient } from '../../../functions/lib/stripe';
import type { Obj } from '../../../functions/lib/util';
import { functionsApi } from '../../../functions/lib/write';
import { post as webhook } from '../../../functions/stripe-webhook';
import { fakeStripe } from '../../helpers/fake-stripe';
import { fakeSwell, requestFor } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const A = 'a'.repeat(24);
const SELLERS = 'apps/seller_desk/sellers';

describe('a made-up event posted by a stranger', () => {
  const NO = 'The provided key \'rk_live_*********************abc123\' does not have the required permissions for this endpoint on account \'acct_1THESTORE\'.';
  const stripe = vi.fn(async (_path: string, _init: any) => Response.json({ error: { type: 'invalid_request_error', message: NO } }, { status: 403 }));
  const ask = (n: number) => {
    const fake = fakeSwell({ settings: { stripe: { stripe_key: 'rk_live_THESTORESOWNKEYabc123' } }, stripe });
    const req: any = requestFor(fake, {});
    req.body = { type: 'charge.dispute.created', data: { object: { id: `dp_madeup${n}` } } };
    req.environmentId = null;
    return webhook(req);
  };
  it('isn’t answered with what Stripe says about the store’s key', async () => {
    // the function runtime answers a thrown error with its message
    const said = await ask(1).then((r) => JSON.stringify(r), (e) => String(e.message));
    console.log(said);
    expect(said).not.toContain('acct_1THESTORE');
  });
});

describe('a seller changing country before their details are in', () => {
  it('doesn’t open one Stripe account after another', async () => {
    const seller: Obj = { id: A, name: 'North Pier', status: 'setup', country: 'US', email: 'np@example.com' };
    const s = fakeStripe({ accounts: {} });
    const fake = fakeSwell({ db: { [SELLERS]: [seller] }, stripe: s.handle as any });
    const swell = functionsApi(fake.swell);
    for (let i = 0; i < 10; i++) await startOnboarding(swell, stripeClient('sk_test_12345678'), fake.find(SELLERS, A)!, { return_to: 'https://shop.example/sell', country: i % 2 ? 'US' : 'CA' }, Date.now());
    const made = s.state.calls.filter((c: any) => c.path === '/accounts' && c.method === 'POST').length;
    console.log('accounts', made);
    expect(made).toBeLessThanOrEqual(3);
  });
});
