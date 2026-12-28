// Storefront data "sell": what selling here costs and how it works, for the Sell with us page
import { readDataCall } from './lib/bridge';
import { sellInfo } from './lib/market';
import { readSettings } from './lib/settings';

export const config: SwellConfig = { description: 'Storefront data: what selling here costs', route: { methods: ['post'], public: true } };

export async function post(req: SwellRequest) {
  readDataCall(req, 'sell');
  const [settings, store] = await Promise.all([req.swell.settings(), req.swell.get('/settings/store')]);
  return sellInfo(readSettings(settings), String(store?.currency ?? 'USD'));
}
