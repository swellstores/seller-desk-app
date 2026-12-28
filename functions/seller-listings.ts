// Takes a shop's listings off sale or back on, and renames them, a batch at a time
import { listingsState, syncListings } from './lib/sellers';
import { isObj, SELLERS } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Brings a seller’s listings in line with their shop',
  model: {
    events: ['apps/seller_desk/sellers/seller.created', 'apps/seller_desk/sellers/seller.updated'],
    conditions: { listings_sync_at: { $ne: null } },
    schedule: { formula: 'listings_sync_at' },
  },
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  const seller = await swell.get(`${SELLERS}/${req.data.id}`);
  if (!isObj(seller) || !seller.id || seller.listings_state === listingsState(seller)) return;
  const { more } = await syncListings(swell, seller);
  if (more) await swell.put(`${SELLERS}/${seller.id}`, { listings_sync_at: new Date(Date.now() + 1000).toISOString() });
}
