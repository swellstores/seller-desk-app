// Opens an away seller's shop again on the day they said
import { withSeller } from './lib/sellers';
import { SELLERS } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Reopens a shop on the day its seller is back',
  model: {
    events: ['apps/seller_desk/sellers/seller.updated'],
    conditions: { status: 'away', away_until: { $ne: null } },
    schedule: { formula: 'away_until' },
  },
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  await withSeller(swell, String(req.data.id), async (seller) => {
    if (seller?.status !== 'away' || !seller.away_until || Date.parse(seller.away_until) > Date.now()) return;
    await swell.put(`${SELLERS}/${seller.id}`, { status: 'active', away_until: null, away_message: null });
  });
}
