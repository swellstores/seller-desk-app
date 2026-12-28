// Small shared helpers (no Swell calls here).

export type Obj = Record<string, any>;

export const APP_ID = 'seller_desk';
// The app's own collections, by their API path
export const APPLICATIONS = `/apps/${APP_ID}/applications`;
export const LISTING_REVIEWS = `/apps/${APP_ID}/listing-reviews`;
export const SELLERS = `/apps/${APP_ID}/sellers`;
export const SELLER_ORDERS = `/apps/${APP_ID}/seller-orders`;
export const TRANSFERS = `/apps/${APP_ID}/transfers`;
export const REFUND_DECISIONS = `/apps/${APP_ID}/refund-decisions`;
export const DISPUTES = `/apps/${APP_ID}/disputes`;

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

export const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
export const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
export const num = (v: unknown): number => (isNum(v) ? v : 0);

// A Swell record id (24 hex characters): check before putting an id from a request in a URL path
export const isRecordId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{24}$/i.test(v);

// One line of untrusted text: control characters become spaces, runs of space collapse, trimmed, at most `max`
export function oneLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

// For text Swell's own emails print as it is, inside the page: no markup
export const noTags = (v: string): string => v.replace(/[<>]/g, '');

// Multi-line untrusted text: newlines kept (\r\n → \n), other control characters dropped, trimmed, at most `max`
export function multiLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, max).trim();
}

// A Swell list answer's results, or [] for anything else
export const resultsOf = (page: unknown): Obj[] => (isObj(page) && Array.isArray(page.results) ? page.results.filter(isObj) : []);
export const countOf = (page: unknown): number => (isObj(page) ? num(page.count) : 0);

export const appOf = (record: unknown): Obj => (isObj(record) && isObj(record.$app) && isObj(record.$app[APP_ID]) ? record.$app[APP_ID] : {});

// Runs `fn` over `items` with at most `limit` calls in flight; results keep the items' order
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// The message of an error from req.swell (SwellError.body may hold the API's structured errors)
export function errorText(err: unknown): string {
  const e = err as { message?: unknown; status?: unknown } | null;
  const message = typeof e?.message === 'string' ? e.message : String(err);
  return (typeof e?.status === 'number' ? `${e.status} ` : '') + message.slice(0, 300);
}

// A create refused because another record has the unique value: Swell answers 400 with {<field>: {code: 'UNIQUE'}}
export function isDuplicate(err: unknown, field: string): boolean {
  const body = (err as { body?: unknown } | null)?.body;
  const e = isObj(body) ? body[field] : null;
  return isObj(e) && /unique/i.test(String(e.code ?? ''));
}
