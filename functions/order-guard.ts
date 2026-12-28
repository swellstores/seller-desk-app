// Refuses a checkout with an item its seller can't sell any more: away, suspended, or taken down while it sat in a cart.
// No order is placed and no money is taken, but Swell has already asked the bank by now: the shopper's card can show a
// hold for a few days, and a coupon that works once counts as used. If the check itself fails, the order goes through: an
// outage must not stop every checkout, and the store can cancel one item.
import { unavailable } from './lib/market';
import { errorText, isObj } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Checkout: refuses items whose seller can’t sell them right now',
  model: { events: ['before:order.created'], conditions: { draft: { $ne: true }, cart_id: { $ne: null } } },
};

export default async function (req: SwellRequest) {
  let names: string[];
  try {
    const items = Array.isArray(req.data.items) ? req.data.items.filter(isObj) : [];
    names = await unavailable(functionsApi(req.swell), items.map((i) => String(i.product_id ?? '')));
  } catch (err) {
    console.error(`seller desk: checkout not checked: ${errorText(err)}`);
    return;
  }
  if (!names.length) return;
  const list = names.slice(0, 3).map((n) => `“${n}”`).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  throw req.reject('seller_unavailable', `${list} can’t be bought right now. Remove ${names.length === 1 ? 'it' : 'them'} from your cart to check out.`, { status: 422 });
}
