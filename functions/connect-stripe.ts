// The "Check Stripe" button in the settings
import { checkStripe } from './lib/connect';
import { keyProblem, readSettings } from './lib/settings';
import { stripeClient } from './lib/stripe';
import { functionsApi } from './lib/write';

export const config: SwellConfig = { description: 'Checks the Stripe key and sets up what Stripe tells Seller Desk', action: true };

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  const { key } = readSettings(await swell.settings()).stripe;
  const problem = keyProblem(key, req.environmentId);
  if (problem) throw new SwellError(problem, { status: 400 });
  const store = new URL(req.store.url).hostname.split('.')[0];
  const hook = req.publicKey ? `https://${encodeURIComponent(req.store.id)}:${encodeURIComponent(req.publicKey)}@${store}.swell.store/functions/seller_desk/stripe-webhook` : null;
  const result = await checkStripe(swell, stripeClient(key), hook);
  if (!result.ok) throw new SwellError(result.message, { status: 400 });
  return { message: result.message };
}
