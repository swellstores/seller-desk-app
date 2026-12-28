// Storefront action "message_seller": a signed-in shopper asks a seller something
import { sendMessage } from './lib/messages';
import { FORM } from './lib/sellers';
import { isObj } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = { description: 'Storefront form: a shopper’s message to a seller', route: { methods: ['post'], public: true } };

export async function post(req: SwellRequest) {
  const body = req.body;
  if (!isObj(body) || body.bridge !== 1 || body.kind !== 'action' || body.id !== 'message_seller') return { errors: { [FORM]: 'This form isn’t available.' } };
  // who is asking comes from Swell, never from the form
  const context = (req as { swellContext?: { surface?: unknown; account_id?: unknown } | null }).swellContext;
  const id = context?.surface === 'storefront' ? context.account_id : (req.session as { account_id?: unknown } | null)?.account_id;
  const result = await sendMessage(functionsApi(req.swell), typeof id === 'string' ? id : null, isObj(body.input) ? body.input : {}, Date.now());
  return result.errors ? { errors: result.errors } : { message: { text: `Sent to ${result.to}. They’ll answer by email.`, tone: 'success' } };
}
