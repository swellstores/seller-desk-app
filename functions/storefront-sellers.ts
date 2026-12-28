// Storefront data "sellers": the shops that are open and have something to buy
import { readDataCall } from './lib/bridge';
import { openSellers } from './lib/market';
import { functionsApi } from './lib/write';

export const config: SwellConfig = { description: 'Storefront data: the open shops', route: { methods: ['post'], public: true } };

export async function post(req: SwellRequest) {
  readDataCall(req, 'sellers');
  return openSellers(functionsApi(req.swell));
}
