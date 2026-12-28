// frontend/lib/swell.ts with the store swapped for a made-up one; everything else is the real file
export * from '../../frontend/lib/swell';
import { shopFor } from './seed';
const cookie = (r: Request, name: string) => new RegExp(`(?:^|; )${name}=([^;]*)`).exec(r.headers.get('cookie') ?? '')?.[1] ?? '';
export async function storefrontContext(request: Request): Promise<any> {
  const as = cookie(request, 'as') || 'maker';
  return { appId: 'seller_desk', environmentId: 'test', surface: 'storefront', accountId: as.startsWith('guest') ? null : shopFor(as).account, clientIp: '1.1.1.1', as };
}
export const backendOf = (context: any) => shopFor(context.as).backend;
