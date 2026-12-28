// Storefront data "sold_by": who sells and ships the product on its page
import { readDataCall } from './lib/bridge';
import { sellerOfProduct } from './lib/market';
import { readSettings } from './lib/settings';
import { functionsApi } from './lib/write';

export const config: SwellConfig = { description: 'Storefront data: who sells a product', route: { methods: ['post'], public: true } };

export async function post(req: SwellRequest) {
  const { page } = readDataCall(req, 'sold_by');
  const swell = functionsApi(req.swell);
  return { seller: await sellerOfProduct(swell, readSettings(await swell.settings()), page.product_id) };
}
