// Once a day, picks up what a lost event left behind (a payment past its day, a paid order nobody divided, a cancellation
// or a refund nobody heard of), marks orders that should have shipped by now, opens approved shops that a changed setting
// lets sell, and makes shop pages again that the store deleted
import { LATE_GRACE_MS } from './lib/orders';
import { openWaiting, remakePages } from './lib/sellers';
import { readSettings } from './lib/settings';
import { appOf, DAY_MS, HOUR_MS, mapLimit, MINUTE_MS, resultsOf, SELLER_ORDERS, SELLERS, type Obj } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Daily check for orders and payments that were missed',
  cron: { schedule: '20 12 * * *' }, // just after yesterday's ship-by day has ended everywhere
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  const now = Date.now();
  const at = (ms: number) => new Date(ms).toISOString();
  const week = { $gte: at(now - 7 * DAY_MS), $lte: at(now - HOUR_MS) };
  const [late, missed, unheard, unsent] = await Promise.all([
    swell.get(SELLER_ORDERS, {
      where: {
        $or: [
          { needs_settle: true, $or: [{ retry_at: null }, { retry_at: { $lte: at(now - HOUR_MS) } }] },
          { claimed_at: { $lte: at(now - HOUR_MS) } }, // a run that failed on it, and wasn't tried again
          { pay_status: 'waiting', payable_at: { $ne: null, $lte: at(now - HOUR_MS) } },
        ],
      },
      limit: 500, fields: 'id,seller_id,order_id,needs_settle,claimed_at',
    }),
    swell.get('/orders', {
      where: {
        // A payment updates the order, whenever it comes. A free order is never marked as paid: one that isn't for a
        // seller to send would come back every day by its date_updated, which this check renews.
        $or: [{ paid: true, date_updated: week }, { grand_total: 0, canceled: { $ne: true }, trial: { $ne: true }, date_created: week }],
        draft: { $ne: true }, '$app.seller_desk.split': null,
      },
      limit: 200, fields: 'id',
    }),
    // Divided orders canceled or refunded lately. Working one out again changes nothing when it was heard of.
    swell.get('/orders', {
      where: { '$app.seller_desk.split': true, date_updated: { $gte: at(now - 2 * DAY_MS), $lte: at(now - HOUR_MS) }, $or: [{ canceled: true }, { refund_total: { $gt: 0 } }] },
      sort: 'date_updated asc', limit: 500, fields: 'id,date_updated,$app',
    }),
    // sellers hear once that an order should have gone out
    swell.get(SELLER_ORDERS, { where: { status: { $in: ['to_ship', 'part_shipped'] }, ship_by: { $lt: at(now - LATE_GRACE_MS) }, late_at: null }, limit: 500, fields: 'id' }),
  ]);
  // a payment that only waits goes through its order first, like on its day (functions/seller-order-due.ts)
  const queued = resultsOf(late).filter((o) => o.needs_settle === true || o.claimed_at);
  const waiting = resultsOf(late).filter((o) => !queued.includes(o));
  await mapLimit(queued.filter((o) => o.needs_settle !== true), 5, (o) => swell.put(`${SELLER_ORDERS}/${o.id}`, { needs_settle: true }));
  await mapLimit([...new Set(queued.map((o) => String(o.seller_id)))], 5, (id) => swell.put(`${SELLERS}/${id}`, { settle_at: at(now) }));
  await mapLimit(resultsOf(unsent), 5, (o) => swell.put(`${SELLER_ORDERS}/${o.id}`, { late_at: at(now) }));
  // this check's own write renews `date_updated`: an order it woke last time, with nothing new since, is left alone
  const heard = (o: Obj) => Date.parse(String(o.date_updated)) - Date.parse(String(appOf(o).sync_at)) < 5 * MINUTE_MS;
  const again = new Set([...resultsOf(missed), ...resultsOf(unheard).filter((o) => !heard(o))].map((o) => String(o.id)).concat(waiting.map((o) => String(o.order_id))));
  // one that fails (an order deleted since) doesn't stop the rest
  await mapLimit([...again], 5, (id) => swell.put(`/orders/${id}`, { $app: { seller_desk: { sync_at: at(now) } } }).catch((err: unknown) => console.error(`Order ${id}:`, err)));
  const settings = readSettings(await swell.settings());
  await openWaiting(swell, settings, now);
  await remakePages(swell, settings, now);
}
