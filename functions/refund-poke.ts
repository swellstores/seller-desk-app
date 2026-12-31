// The refund events of functions/order-poke.ts, in a function of their own: a store refuses to install a function that
// listens to a payment and to its refunds ("Invalid event type").
import { pokeOrder } from './lib/poke';

export const config: SwellConfig = {
  description: 'Works an order out again after a refund',
  model: {
    events: ['payment.refund.created', 'payment.refund.updated', 'payment.refund.succeeded', 'payment.refund.voided', 'payment.refund.deleted'],
  },
};

export default async function (req: SwellRequest) {
  await pokeOrder(req);
}
