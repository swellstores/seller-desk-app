// An approved application becomes a seller with a page. Safe to run twice: the account and application are unique.
import { createSeller } from './lib/sellers';
import { APPLICATIONS, isObj } from './lib/util';
import { functionsApi } from './lib/write';

export const config: SwellConfig = {
  description: 'Makes the seller and their page when an application is approved',
  model: { events: ['apps/seller_desk/applications/application.approved'] },
};

export default async function (req: SwellRequest) {
  const swell = functionsApi(req.swell);
  const application = await swell.get(`${APPLICATIONS}/${req.data.id}`);
  if (isObj(application) && application.status === 'approved') await createSeller(swell, application);
}
