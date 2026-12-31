// Asks for an order to be worked out again: writing `sync_at` starts functions/order-sync.ts, in the order's own queue.
import { notesOf } from './orders';
import { APP_ID, isObj, isRecordId } from './util';

export async function pokeOrder(req: SwellRequest) {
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
