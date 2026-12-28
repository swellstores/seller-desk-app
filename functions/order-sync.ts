// Divides a marketplace order between its sellers, and works it out again after anything changes on it. Runs of one order
// never overlap, so this is the only writer of its sellers' parts (functions/lib/orders.ts).
import { syncOrder } from './lib/orders';
import { readSettings } from './lib/settings';
import { isRecordId } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Divides orders between sellers and keeps their parts up to date',
  model: {
    events: ['order.submitted', 'order.paid', 'order.updated', 'order.refunded', 'order.delivered', 'order.canceled', 'order.deleted'],
    conditions: { draft: { $ne: true } },
  },
};

export default async function (req: SwellRequest) {
  if (!isRecordId(req.data.id)) return;
  // placed and paid at once: order.paid says so too
  if (req.data.$event?.type === 'order.submitted' && req.data.paid === true) return;
  const swell = functionsApi(req.swell);
  await syncOrder({ swell, settings: readSettings(await swell.settings()), now: Date.now() }, req.data.id);
}
