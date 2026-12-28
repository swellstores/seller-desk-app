// A shopper's question to a seller. The seller gets it by email and answers from there.
import { Busy, withLock } from './lock';
import { FORM, type Answer } from './sellers';
import type { StoreApi } from './store-api';
import { APP_ID, appOf, countOf, isObj, isRecordId, MINUTE_MS, multiLine, oneLine, SELLERS, type Obj } from './util';

export const MESSAGES = `/apps/${APP_ID}/messages`;
const PER_HOUR = 5;

export async function sendMessage(swell: StoreApi, accountId: string | null, input: Obj, now: number): Promise<Answer<{ to: string }>> {
  if (!isRecordId(accountId)) return { errors: { [FORM]: 'Sign in first, so the seller can answer you.' } };
  const body = multiLine(input.message, 2000);
  if (body.length < 5) return { errors: { message: 'Write your question.' } };
  // from a product's page, or the seller's own
  const product = isRecordId(input.product_id) ? await swell.get(`/products/${input.product_id}`, { fields: 'id,name,$app' }) : null;
  const page = isRecordId(input.category_id) ? await swell.get(`/categories/${input.category_id}`, { fields: 'id,$app' }) : null;
  const sellerId = appOf(product).seller_id ?? appOf(page).seller_id;
  const [seller, account] = await Promise.all([
    isRecordId(sellerId) ? swell.get(`${SELLERS}/${sellerId}`) : null,
    swell.get(`/accounts/${accountId}`, { fields: 'id,name,first_name,email' }),
  ]);
  if (!isObj(seller) || !['active', 'away'].includes(seller.status)) return { errors: { [FORM]: 'This seller can’t be reached right now.' } };
  if (!isObj(account) || !account.email) return { errors: { [FORM]: 'Sign in first, so the seller can answer you.' } };
  try {
    // one at a time for each shopper, so messages sent at once count each other
    return await withLock(swell, `message:${accountId}`, async () => {
      const sent = countOf(await swell.get(MESSAGES, { where: { account_id: accountId, date_created: { $gte: new Date(now - 60 * MINUTE_MS).toISOString() } }, limit: 1, fields: 'id' }));
      if (sent >= PER_HOUR) return { errors: { [FORM]: 'You’ve sent several messages already. Please wait an hour before the next one.' } };
      await swell.post(MESSAGES, {
        seller_id: seller.id, seller_name: seller.name, seller_email: seller.email, account_id: accountId, from_name: oneLine(account.first_name || account.name, 80) || null, from_email: account.email,
        subject: product ? oneLine(product.name, 150) : String(seller.name), ...(product ? { product_id: product.id } : {}), body,
      });
      return { to: String(seller.name) };
    });
  } catch (err) {
    if (err instanceof Busy) return { errors: { [FORM]: 'Another message of yours is being sent. Try again in a moment.' } };
    throw err;
  }
}
