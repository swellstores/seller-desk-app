// The day a seller can be paid for an order: the order is worked out once more, and functions/lib/orders.ts then puts it in
// the seller's queue. A cancellation or a refund can go by without an event, and nothing may be paid for those.
import { APP_ID, isRecordId, SELLER_ORDERS } from './lib/util';

export const config: SwellConfig = {
  description: 'Queues a seller’s payment on the day it’s due',
  model: {
    events: ['apps/seller_desk/seller-orders/seller-order.created', 'apps/seller_desk/seller-orders/seller-order.updated'],
    conditions: { payable_at: { $ne: null }, pay_status: { $in: ['waiting', 'held'] } },
    schedule: { formula: 'payable_at' },
  },
};

export default async function (req: SwellRequest) {
  const so = await req.swell.get(`${SELLER_ORDERS}/${req.data.id}`);
  if (!so || !isRecordId(so.order_id) || !so.payable_at || Date.parse(so.payable_at) > Date.now() || !['waiting', 'held'].includes(so.pay_status)) return;
  if (so.needs_settle === true && !so.retry_at) return; // in the queue already
  await req.swell.put(`/orders/${so.order_id}`, { $app: { [APP_ID]: { sync_at: new Date().toISOString() } } });
}
