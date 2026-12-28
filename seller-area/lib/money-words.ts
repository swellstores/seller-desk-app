// Where an order's payment stands, in words a seller can act on
import type { Me, Money, Seller } from '../types';
import type { Tone } from '../ui/kit';
import { day, money, plural, soon } from './format';

const HELD: Record<string, string> = {
  order_unpaid: 'The shopper’s payment hasn’t finished. You’re paid once it has.',
  refund_to_place: 'The store is deciding who a refund on this order is for.',
  dispute: 'The shopper’s bank is disputing the payment. It’s sent if the store wins.',
  seller_not_ready: 'Finish setting up payments with Stripe and it’s sent.',
  seller_suspended: 'The store has paused your payments.',
  balance_low: 'It goes out as soon as the store’s Stripe balance covers it. There’s nothing for you to do.',
  stripe_error: 'The transfer didn’t go through. The store has been told.',
};
export const heldWhy = (m: Money) => HELD[m.reason ?? ''] ?? 'The store is looking at it.';

export function moneyChip(m: Money): { tone: Tone; text: string } | null {
  if (m.state === 'paid') return { tone: 'good', text: 'Paid' };
  if (m.state === 'held') return { tone: 'warn', text: 'On hold' };
  if (m.state === 'owes') return { tone: 'bad', text: 'You owe' };
  return null;
}
export function moneyWhen(m: Money, sell: Me['sell'], seller: Seller, currency: string): string {
  if (m.state === 'paid') return m.date ? `Sent ${day(m.date)}` : 'Sent';
  if (m.state === 'scheduled') return Date.parse(m.date!) <= Date.now() ? 'Being sent now' : `Goes out ${soon(m.date!)}`;
  if (m.state === 'after_shipping') return sell.pay_when === 'paid' ? 'Goes out soon' : seller.hold_days ? `Goes out ${plural(seller.hold_days, 'day')} after it ships` : 'Goes out when it ships';
  if (m.state === 'owes') return `${money(m.owed, currency)} comes out of your next orders`;
  if (m.state === 'held') return heldWhy(m);
  return '';
}
