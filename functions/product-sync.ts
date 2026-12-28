// Keeps a seller's product in line with its seller after any change, the store's own edits in the dashboard included
import { syncProduct } from './lib/listings';
import { isObj } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Keeps a seller’s product under their name, on their page, and on sale only when both say so',
  model: {
    events: ['product.created', 'product.updated'],
    // or it was a seller's until just now
    conditions: { $or: [{ '$app.seller_desk.seller_id': { $ne: null } }, { '$app.seller_desk.listing_status': { $ne: null } }] },
  },
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  const product = await swell.get(`/products/${req.data.id}`);
  if (isObj(product) && product.id) await syncProduct(swell, product);
}
