// Swell counts payments, shipments, returns and refunds on the order without an order event, so these ask for the order to be worked
// out again: writing `sync_at` starts functions/order-sync.ts, in the order's own queue.
import { notesOf } from './lib/orders';
import { APP_ID, isObj, isRecordId } from './lib/util';

export const config: SwellConfig = {
  description: 'Works an order out again after a payment, shipment, return, refund, dispute or a refund the store placed',
  model: {
    events: [
      'shipment.created', 'shipment.updated', 'shipment.canceled', 'shipment.deleted',
      'return.created', 'return.updated', 'return.canceled', 'return.received', 'return.deleted',
      'payment.succeeded', 'payment.voided', 'payment.refund.created', 'payment.refund.updated', 'payment.refund.succeeded', 'payment.refund.voided', 'payment.refund.deleted',
      'apps/seller_desk/refund-decisions/refund-decision.placed',
      'apps/seller_desk/disputes/dispute.created', 'apps/seller_desk/disputes/dispute.updated',
    ],
  },
};

export default async function (req: SwellRequest) {
  let orderId = req.data.order_id;
  if (!isRecordId(orderId) && isRecordId(req.data.parent_id)) orderId = (await req.swell.get(`/payments/${req.data.parent_id}`, { fields: 'order_id' }))?.order_id;
  if (!isRecordId(orderId)) return;
  const order = await req.swell.get(`/orders/${orderId}`, { fields: '$app' });
  if (!isObj(order)) return;
  // An order that isn't divided yet is worked out again too: a refund can land while it's being divided. Its first payment
  // needs no poke, since order.paid follows.
  const { split } = notesOf({ ...order, id: orderId });
  if (split === false || (split !== true && /^payment\.(succeeded|voided)$/.test(String(req.data.$event?.type)))) return;
  await req.swell.put(`/orders/${orderId}`, { $app: { [APP_ID]: { sync_at: new Date().toISOString() } } });
}
