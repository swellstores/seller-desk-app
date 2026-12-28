// A storefront's call for one of the app's data sources (swell.json storefront.data). The route is public and its body
// untrusted: these sources answer public facts only, so nothing in it needs proving.
import { isObj, type Obj } from './util';

export function readDataCall(req: Pick<SwellRequest, 'body'>, id: string): { page: Obj; currency: string } {
  const body = req.body;
  if (!isObj(body) || body.bridge !== 1 || body.kind !== 'data' || body.id !== id) throw new SwellError('Not a call for this data source', { status: 400 });
  return { page: isObj(body.page) ? body.page : {}, currency: typeof body.currency === 'string' ? body.currency : 'USD' };
}
