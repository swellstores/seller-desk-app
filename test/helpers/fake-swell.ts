// An in-memory stand-in for req.swell: collections by API path, a small Mongo-like `where` (with top-level filters
// copied into it, as Swell does), sort, limit/page, writes with $set and deep-merged objects, and settings. Writes
// with non-ASCII bodies go through lib/write.ts's own fetch: a fetch stub routes them here too, and keeps what was
// sent for assertions. No network.
import { vi } from 'vitest';
import { createMockRequest } from './mock-request';

export type Rec = Record<string, any>;
export interface Call { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; url: string; data?: any; via?: 'fetch'; body?: string; headers?: Record<string, string> }
export interface FakeOptions {
  settings?: Rec;
  db?: Record<string, Rec[]>;
  store?: Rec;
  stripe?: (path: string, init: any) => Promise<Response>;
  // throw for some calls: return an error to throw, or null
  fail?: (method: string, url: string, data?: any) => Error | null;
}

const RESERVED = new Set(['where', 'sort', 'limit', 'page', 'fields', 'expand', 'search', 'include', 'window', 'skip', '$pricing', 'group']);
const isPlain = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
// The unique fields of the app's own models
const UNIQUE: Record<string, string[]> = {
  'apps/seller_desk/sellers': ['slug', 'account_id', 'application_id', 'sku_prefix'],
  'apps/seller_desk/seller-orders': ['key'],
  'apps/seller_desk/transfers': ['key'],
  'apps/seller_desk/locks': ['key'],
  'apps/seller_desk/refund-decisions': ['key'],
  'apps/seller_desk/disputes': ['stripe_id'],
  products: ['slug', 'sku'],
  categories: ['slug'],
  attributes: ['id'],
};
let seq = 0;
export const newId = () => (0x6735c0a1 + seq++).toString(16).padStart(8, '0') + 'e1b2c3d4e5f60000'.slice(0, 16);

export function route(url: string): { coll: string; id?: string } {
  const parts = url.replace(/^\//, '').split('?')[0]!.split('/');
  if (parts[0] === 'apps') return { coll: parts.slice(0, 3).join('/'), id: parts[3] };
  // a record's child collection (/accounts/<id>/addresses[/<id>]) is a collection of its own here
  if (parts.length >= 3) return { coll: parts.slice(0, 3).join('/'), id: parts[3] };
  return { coll: parts[0]!, id: parts[1] };
}

// value(s) at a dotted path; arrays along the way give every element's value
function valuesAt(rec: unknown, path: string): unknown[] {
  let values: unknown[] = [rec];
  for (const key of path.split('.')) {
    values = values.flatMap((v) => {
      if (Array.isArray(v)) return v.map((x) => (isPlain(x) ? x[key] : undefined));
      return isPlain(v) ? [v[key]] : [undefined];
    });
  }
  return values.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
}

// An empty text in a filter is how Swell reads null from an address
function matchOne(values: unknown[], asked: unknown): boolean {
  const cond = asked === '' ? null : isPlain(asked) ? Object.fromEntries(Object.entries(asked).map(([k, v]) => [k, v === '' ? null : v])) : asked;
  const present = values.filter((v) => v !== undefined && v !== null);
  if (isPlain(cond) && Object.keys(cond).some((k) => k.startsWith('$'))) {
    return Object.entries(cond).every(([op, arg]) => {
      switch (op) {
        case '$in': return (arg as unknown[]).some((a) => (a === null ? !present.length : present.some((v) => v === a)));
        case '$nin': return !(arg as unknown[]).some((a) => present.some((v) => v === a));
        case '$ne': return arg === null ? present.length > 0 : !present.some((v) => v === arg);
        case '$gt': return present.some((v) => (v as any) > (arg as any));
        case '$gte': return present.some((v) => (v as any) >= (arg as any));
        case '$lt': return present.some((v) => (v as any) < (arg as any));
        case '$lte': return present.some((v) => (v as any) <= (arg as any));
        case '$exists': return arg ? values.some((v) => v !== undefined) : values.every((v) => v === undefined);
        case '$regex': return present.some((v) => typeof v === 'string' && new RegExp(arg as string, String((cond as Rec).$options ?? '')).test(v));
        case '$options': return true; // read with $regex
        default: throw new Error(`fake swell: unsupported operator ${op}`);
      }
    });
  }
  if (cond === null) return present.length === 0;
  return present.some((v) => v === cond);
}

export function matches(rec: Rec, where: Rec): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (k === '$or') return (cond as Rec[]).some((c) => matches(rec, c));
    if (k === '$and') return (cond as Rec[]).every((c) => matches(rec, c));
    return matchOne(valuesAt(rec, k), cond);
  });
}

const setAt = (rec: Rec, path: string, value: unknown) => {
  const keys = path.split('.');
  let at = rec;
  for (const k of keys.slice(0, -1)) at = isPlain(at[k]) ? at[k] : (at[k] = {});
  at[keys[keys.length - 1]!] = value;
};
// Totals by field, as Swell's `group` answers: `field: true` groups by that path (an app's field comes back nested),
// `{ $sum: 1 | path }` adds up, `{ $min: path }` keeps the lowest, `{ $year | $dayOfYear: path }` groups by a part of a date
function grouped(rows: Rec[], group: Rec): Rec[] {
  const entries = Object.entries(group);
  const day = (d: Date) => Math.round((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  const out = new Map<string, Rec>();
  for (const r of rows) {
    const keys = entries.filter(([, v]) => !isPlain(v) || !('$sum' in v || '$min' in v)).map(([name, v]) => {
      if (v === true) return [name, valuesAt(r, name)[0] ?? null] as const;
      const d = new Date(String(valuesAt(r, String(v.$year ?? v.$dayOfYear))[0]));
      return [name, '$year' in v ? d.getUTCFullYear() : day(d)] as const;
    });
    const id = JSON.stringify(keys);
    if (!out.has(id)) out.set(id, keys.reduce<Rec>((o, [name, v]) => (setAt(o, name, v), o), {}));
    const row = out.get(id)!;
    for (const [name, v] of entries) if (isPlain(v) && '$min' in v) {
      const x = valuesAt(r, String(v.$min))[0] as any;
      if (x != null && (row[name] == null || x < row[name])) row[name] = x;
    }
    for (const [name, v] of entries) if (isPlain(v) && '$sum' in v) row[name] = (row[name] ?? 0) + (typeof v.$sum === 'number' ? v.$sum : Number(valuesAt(r, v.$sum)[0]) || 0);
  }
  return [...out.values()];
}

// objects merge, arrays and scalars replace (Swell's $app writes merge arrays too; this app always $sets arrays)
function deepMerge(target: Rec, source: Rec) {
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    if (isPlain(v) && '$set' in v) {
      target[k] = clone(v.$set);
      continue;
    }
    if (isPlain(v) && isPlain(target[k])) deepMerge(target[k], v);
    else target[k] = clone(v);
  }
}

export function fakeSwell(options: FakeOptions = {}) {
  const db: Record<string, Rec[]> = clone(options.db ?? {});
  const calls: Call[] = [];
  let settings = clone(options.settings ?? {});
  const store = options.store ?? { currency: 'USD', locale: 'en-US' };
  const now = () => new Date().toISOString();
  const coll = (name: string) => (db[name] ??= []);
  const check = (method: string, url: string, data?: any) => {
    const err = options.fail?.(method, url, data);
    if (err) throw err;
  };

  const get = async (url: string, query: Rec = {}) => {
    calls.push({ method: 'GET', url, data: clone(query) });
    check('GET', url, query);
    if (url === '/settings/store') return clone(store);
    const { coll: name, id } = route(url);
    if (id) return clone(coll(name).find((r) => String(r.id) === decodeURIComponent(id)) ?? null);
    const where = { ...(query.where ?? {}) };
    for (const [k, v] of Object.entries(query)) if (!RESERVED.has(k)) where[k] = v;
    let rows = coll(name).filter((r) => matches(r, where));
    if (isPlain(query.group)) {
      const totals = grouped(rows, query.group);
      return { count: totals.length, page: 1, results: clone(totals) };
    }
    if (typeof query.sort === 'string') {
      const [field, dir] = query.sort.split(' ') as [string, string?];
      rows = [...rows].sort((a, b) => {
        const x = valuesAt(a, field)[0] as any;
        const y = valuesAt(b, field)[0] as any;
        // empty values come first, as in MongoDB
        const order = x == null || y == null ? Number(x != null) - Number(y != null) : x > y ? 1 : x < y ? -1 : 0;
        return order * (dir === 'desc' ? -1 : 1);
      });
    }
    const limit = typeof query.limit === 'number' ? query.limit : 15;
    const page = typeof query.page === 'number' ? query.page : 1;
    return { count: rows.length, page, results: clone(rows.slice((page - 1) * limit, page * limit)) };
  };

  const notUnique = (f: string) => Object.assign(new Error('Invalid'), { status: 400, body: { [f]: { code: 'UNIQUE', message: 'Must be unique' } } });

  // What Swell does after a product is saved: ids for options and pictures, a variant per combination, category links
  const productSaved = (rec: Rec, data: Rec) => {
    for (const i of rec.images ?? []) {
      i.id ??= newId();
      if (i.file?.id && !i.file.url) i.file = { ...(coll(':files').find((f) => f.id === i.file.id) ?? {}), id: i.file.id };
    }
    if (data.options) {
      for (const o of rec.options ?? []) {
        o.id ??= newId();
        for (const v of o.values ?? []) v.id ??= newId();
      }
      const combos = (rec.options ?? []).filter((o: Rec) => o.variant).reduce((all: Rec[][], o: Rec) => all.flatMap((c) => o.values.map((v: Rec) => [...c, v])), [[]]).filter((c: Rec[]) => c.length);
      const key = (ids: string[]) => [...ids].sort().join();
      const had: Rec[] = rec.variants?.results ?? [];
      const name = (c: Rec[]) => c.map((x) => x.name).join(', ');
      const now = combos.map((c: Rec[]) => {
        const option_value_ids = c.map((x) => x.id).sort();
        // one found by its name keeps the choices' old ids: checkout, which looks for the new ones, then sells none of it
        const known = had.find((v) => key(v.option_value_ids) === key(option_value_ids));
        if (known) known.name = name(c);
        const old = known ?? had.find((v) => key(v.name.split(', ')) === key(name(c).split(', ')));
        // one that was put away comes back with its stock, and with the new ids
        if (old?.archived) Object.assign(old, { archived: false, option_value_ids, name: name(c), stock_level: old.put_away });
        return old ?? { id: newId(), parent_id: rec.id, name: name(c), option_value_ids, active: true, stock_level: 0 };
      });
      // one that's gone is put away if it ever had stock
      const away = had.filter((v) => !now.includes(v) && (v.archived || coll('products:stock').some((m) => m.variant_id === v.id)));
      for (const v of away) if (!v.archived) Object.assign(v, { archived: true, put_away: v.stock_level, stock_level: 0 });
      rec.variants = { results: [...now, ...away] };
      // a product's own stock goes when it gets versions, and its level is its fullest version's
      const own = coll('products:stock').filter((m) => m.parent_id === rec.id && !m.variant_id).reduce((n, m) => n + m.quantity, 0);
      if (now.length && own && !had.some((v) => !v.archived || away.includes(v))) coll('products:stock').push({ id: newId(), parent_id: rec.id, quantity: -own, reason: 'canceled' });
      if (now.length || had.length) rec.stock_level = now.length ? Math.max(...now.map((v: Rec) => v.stock_level ?? 0)) : own;
      db['products:variants'] = [...(db['products:variants'] ?? []).filter((v) => !had.includes(v)), ...rec.variants.results];
    }
    if (data.categories) throw new Error('Swell refuses categories on a product: link them with /categories:products');
    for (const parent_id of data.category_id ? [data.category_id] : []) {
      if (!coll('categories:products').some((l) => l.product_id === rec.id && l.parent_id === parent_id)) { coll('categories:products').push({ id: newId(), parent_id, product_id: rec.id }); pagesOf(rec.id); }
    }
  };
  // a listing knows the pages it's on
  const pagesOf = (product_id: string) => {
    const p = coll('products').find((x) => x.id === product_id);
    if (p) p.category_index = { ...(p.category_index ?? {}), id: coll('categories:products').filter((l) => l.product_id === product_id).map((l) => l.parent_id) };
  };
  const moveStock = (move: Rec) => {
    const p = coll('products').find((x) => x.id === move.parent_id)!;
    const v = move.variant_id ? p.variants.results.find((x: Rec) => x.id === move.variant_id) : p;
    v.stock_level = (v.stock_level ?? 0) + move.quantity;
    if (v !== p) p.stock_level = Math.max(...p.variants.results.filter((x: Rec) => !x.archived).map((x: Rec) => x.stock_level ?? 0));
  };

  const create = (name: string, data: Rec) => {
    const rec: Rec = { id: newId(), date_created: now(), date_updated: now(), ...clone(data) };
    for (const f of UNIQUE[name] ?? []) {
      if (rec[f] != null && coll(name).some((r) => r[f] === rec[f])) throw notUnique(f);
    }
    if (name === ':files') Object.assign(rec, { data: undefined, url: `https://cdn.example/${rec.id}/${rec.filename}` });
    coll(name).push(rec);
    if (name === 'products:stock') moveStock(rec);
    if (name === 'products') productSaved(rec, data);
    if (name === 'categories:products') pagesOf(rec.product_id);
    return rec;
  };

  const update = (name: string, id: string, data: Rec) => {
    const rec = coll(name).find((r) => String(r.id) === id);
    if (!rec) throw Object.assign(new Error(`fake swell: ${name}/${id} not found`), { status: 404 });
    const { $set, variants, ...rest } = data;
    // Swell keeps only the `$set` when both name the same field
    for (const k of Object.keys($set ?? {})) if (k.split('.')[0]! in rest) throw new Error(`fake swell: ${name} write names ${k.split('.')[0]} in $set and outside it, which loses the second`);
    for (const f of UNIQUE[name] ?? []) if (rest[f] != null && coll(name).some((r) => r !== rec && r[f] === rest[f])) throw notUnique(f);
    if (name === 'orders' && Array.isArray(rest.items)) {
      // elements with an id merge into theirs
      for (const i of rest.items) deepMerge(rec.items.find((x: Rec) => x.id === i.id), i);
      delete rest.items;
    }
    deepMerge(rec, rest);
    // a dotted key sets that path, as Swell's $set does
    if (isPlain($set)) {
      for (const [k, v] of Object.entries($set)) {
        const path = k.split('.');
        let at: Rec = rec;
        for (const part of path.slice(0, -1)) at = isPlain(at[part]) ? at[part] : (at[part] = {});
        at[path[path.length - 1]!] = clone(v);
      }
    }
    if (name === 'products') productSaved(rec, data);
    rec.date_updated = now();
    return rec;
  };

  const write = (method: 'POST' | 'PUT', url: string, data: Rec) => {
    check(method, url, data);
    const { coll: name, id } = route(url);
    // versions and their stock are made after the product is saved: its answer still has the level from before
    const level = name === 'products' && id && data.options ? { stock_level: coll(name).find((x) => x.id === id)?.stock_level } : {};
    return { ...clone(method === 'POST' ? create(name, data) : update(name, String(id), data)), ...level };
  };

  const swell = {
    baseUrl: 'https://fake.swell.test/api',
    basicAuth: 'store:token',
    toBase64: (s: string) => btoa(s),
    request: { id: 'req-test' },
    get,
    post: async (url: string, data: Rec) => {
      calls.push({ method: 'POST', url, data: clone(data) });
      return write('POST', url, data);
    },
    put: async (url: string, data: Rec) => {
      calls.push({ method: 'PUT', url, data: clone(data) });
      return write('PUT', url, data);
    },
    delete: async (url: string) => {
      calls.push({ method: 'DELETE', url });
      check('DELETE', url);
      const { coll: name, id } = route(url);
      const list = coll(name);
      const i = list.findIndex((r) => String(r.id) === String(id));
      if (i < 0) return null;
      const [gone] = list.splice(i, 1);
      if (name === 'categories:products') pagesOf(gone!.product_id);
      return clone(gone);
    },
    settings: async () => {
      check('GET', '/settings/seller_desk');
      return clone(settings);
    },
  };

  // lib/write.ts sends non-ASCII bodies itself, with fetch
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any, init: any = {}) => {
    const href = String(input instanceof Request ? input.url : input);
    if (options.stripe && href.startsWith('https://api.stripe.com/v1')) return options.stripe(href.slice('https://api.stripe.com/v1'.length), init);
    if (!href.startsWith(swell.baseUrl)) throw new Error(`fake swell: unexpected fetch ${href}`);
    const url = href.slice(swell.baseUrl.length);
    const method = String(init.method ?? 'GET').toUpperCase() as 'POST' | 'PUT';
    const body = String(init.body ?? '');
    const data = JSON.parse(body);
    calls.push({ method, url, data: clone(data), via: 'fetch', body, headers: { ...(init.headers ?? {}) } });
    try {
      return new Response(JSON.stringify(write(method, url, data)), { status: 200 });
    } catch (err) {
      return new Response(JSON.stringify((err as any).body ?? { error: { message: (err as Error).message } }), { status: (err as any).status ?? 500 });
    }
  });

  return {
    swell: swell as unknown as SwellAPI,
    db,
    calls,
    setSettings(next: Rec) {
      settings = clone(next);
    },
    // writes (POST/PUT) to a URL prefix
    writes(prefix = '') {
      return calls.filter((c) => c.method !== 'GET' && c.url.startsWith(prefix));
    },
    reads(prefix = '') {
      return calls.filter((c) => c.method === 'GET' && c.url.startsWith(prefix));
    },
    find(name: string, id: unknown) {
      return db[name]?.find((r) => String(r.id) === String(id)) ?? null;
    },
  };
}

export type Fake = ReturnType<typeof fakeSwell>;

// A storefront bridge call's body (bridge-spec §3.1)
export const bridgeBody = (kind: 'data' | 'action', id: string, input?: Rec, extra: Rec = {}) => ({
  bridge: 1, kind, id, ...(input ? { input } : {}), locale: 'en-US', currency: 'USD', ...extra,
});

// A request for a function, with the fake as req.swell
export function requestFor(fake: Fake, data: Rec, session: Rec = {}) {
  return createMockRequest({ data, session, swell: fake.swell as any, appId: 'seller_desk' });
}
