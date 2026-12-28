// Keeps a seller's page and listings in line with their state, and opens the shop once it has all it needs
import { readSettings } from './lib/settings';
import { syncSeller } from './lib/sellers';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Opens and closes shops, and keeps their pages in line',
  model: {
    events: ['apps/seller_desk/sellers/seller.created', 'apps/seller_desk/sellers/seller.updated'],
    // a seller is written after every payment: only these fields matter here
    conditions: { $or: ['name', 'status', 'stripe', 'category_id', 'away_until'].map((f) => ({ $data: { [f]: { $exists: true } } })) },
  },
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  await syncSeller(swell, readSettings(await swell.settings()), String(req.data.id), Date.now());
}
