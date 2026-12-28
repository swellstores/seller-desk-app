// Storefront data "seller": the shop whose page this category is
import { readDataCall } from './lib/bridge';
import { sellerOfCategory } from './lib/market';
import { readSettings } from './lib/settings';
import { functionsApi } from './lib/write';

export const config: SwellConfig = { description: 'Storefront data: the shop on its own page', route: { methods: ['post'], public: true } };

export async function post(req: SwellRequest) {
  const { page } = readDataCall(req, 'seller');
  const swell = functionsApi(req.swell);
  return { seller: await sellerOfCategory(swell, readSettings(await swell.settings()), page.category_id) };
}
