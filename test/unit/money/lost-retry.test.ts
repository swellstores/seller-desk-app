// Swell keeps one pending run of a scheduled function per record: a new `settle_at` takes the place of the run that was
// waiting. A payment that waits for its retry must survive another order of the same seller being settled first.
import { afterEach, expect, it, vi } from 'vitest';
import sellerSettle from '../../../functions/seller-settle';
import { HOUR_MS } from '../../../functions/lib/util';
import { fakeStripe } from '../../helpers/fake-stripe';
import { fakeSwell, requestFor } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const MINUTE_MS = 60_000;
const SELLER = 'a'.repeat(24);
const SO = 'apps/seller_desk/seller-orders';
const at = (ms: number) => new Date(ms).toISOString();

it('still retries a held payment on time after another order of the seller was paid', async () => {
  const now = Date.now();
  const stripe = fakeStripe({ charges: { ch_2: { amount: 6000 } } });
  const order = (id: string, more: object) => ({ id, seller_id: SELLER, order_id: `order-${id}`, order_number: '1001', currency: 'USD', amounts: { net: 20 }, status: 'shipped', payable_at: at(now - HOUR_MS), needs_settle: true, transferred: 0, owed: 0, date_created: at(now - 48 * HOUR_MS), ...more });
  const retry = at(now + 40 * MINUTE_MS);
  const fake = fakeSwell({
    stripe: stripe.handle,
    settings: { stripe: { stripe_key: 'rk_test_12345678' } },
    db: {
      // o1 failed 20 minutes ago (Stripe's balance was too low) and is to be tried again in 40; o2 has just become due
      [SO]: [order('o1', { pay_status: 'held', hold_reason: 'balance_low', retries: 1, retry_at: retry }), order('o2', { pay_status: 'waiting', retry_at: null })],
      payments: [{ id: 'p2', order_id: 'order-o2', transaction_id: 'ch_2', success: true, captured: true }],
      'apps/seller_desk/transfers': [],
      'apps/seller_desk/sellers': [{ id: SELLER, name: 'North Pier', status: 'active', stripe: { account_id: 'acct_1', ready: true }, settle_at: at(now) }],
    },
  });
  await sellerSettle(Object.assign(requestFor(fake, { id: SELLER }) as any, { environmentId: 'test' }));
  expect(fake.find(SO, 'o2')!.pay_status).toBe('paid');
  expect(fake.find(SO, 'o1')).toMatchObject({ needs_settle: true, retry_at: retry });
  // the run that was to try o1 again has been replaced by this one: it has to be asked for again
  expect(Date.parse(fake.find('apps/seller_desk/sellers', SELLER)!.settle_at)).toBeGreaterThanOrEqual(Date.parse(retry));
});
