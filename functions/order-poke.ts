// Swell counts payments, shipments, returns and refunds on the order without an order event, so these ask for the order to be worked
// out again: writing `sync_at` starts functions/order-sync.ts, in the order's own queue.
import { pokeOrder } from './lib/poke';

export const config: SwellConfig = {
  description: 'Works an order out again after a payment, shipment, return, dispute or a refund the store placed',
  model: {
    events: [
      'shipment.created', 'shipment.updated', 'shipment.canceled', 'shipment.deleted',
      'return.created', 'return.updated', 'return.canceled', 'return.received', 'return.deleted',
      'payment.succeeded', 'payment.voided', // refunds are in functions/refund-poke.ts
      'apps/seller_desk/refund-decisions/refund-decision.placed',
      'apps/seller_desk/disputes/dispute.created', 'apps/seller_desk/disputes/dispute.updated',
    ],
  },
};

export default async function (req: SwellRequest) {
  await pokeOrder(req);
}
