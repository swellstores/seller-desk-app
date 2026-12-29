// Stripe as Seller Desk uses it: a platform balance, sellers' accounts with balances, charges, transfers tied to a charge
// (up to its amount), reversals that need money in the account, and idempotency keys. No network.
export interface FakeStripeOptions {
  balance?: number; // the store's available balance, minor units
  charges?: Record<string, { amount: number; currency?: string; settled?: string; rate?: number }>;
  intents?: Record<string, string>;
  accounts?: Record<string, any>; // sellers' accounts as Stripe shows them
  disputes?: Record<string, any>;
  noConnect?: boolean;
  noDisputes?: boolean; // the key may not read them
}

export function fakeStripe(options: FakeStripeOptions = {}) {
  const state = {
    balance: options.balance ?? 0,
    accounts: {} as Record<string, number>,
    transfers: [] as any[],
    reversals: [] as any[],
    profiles: { ...(options.accounts ?? {}) } as Record<string, any>,
    webhooks: [] as any[],
    calls: [] as { method: string; path: string; body: any; key: string | null }[],
    keys: new Map<string, { status: number; body: any }>(),
    // what goes wrong next: 'lost' does the work but the answer never arrives; 'down' does nothing
    next: [] as ('lost' | 'down' | { status: number; code: string; message: string })[],
  };
  const charges = options.charges ?? {};
  const chargeBody = (id: string) => {
    const c = charges[id]!;
    return { id, status: 'succeeded', captured: true, amount: c.amount, amount_captured: c.amount, currency: (c.currency ?? 'usd').toLowerCase(), balance_transaction: { currency: (c.settled ?? c.currency ?? 'usd').toLowerCase(), exchange_rate: c.rate ?? null } };
  };
  const no = (status: number, code: string, message: string) => ({ status, body: { error: { type: 'invalid_request_error', code, message } } });
  const parse = (body: string) => {
    const out: any = {};
    new URLSearchParams(body).forEach((v, k) => {
      const m = /^(\w+)\[(\w+)\](?:\[(\w+)\])?$/.exec(k);
      if (m?.[3]) ((out[m[1]!] ??= {})[m[2]!] ??= {})[m[3]] = v;
      else if (m) (out[m[1]!] ??= {})[m[2]!] = v;
      else out[k] = v;
    });
    return out;
  };

  function act(method: string, path: string, body: any): { status: number; body: any } {
    const [p, query] = path.split('?') as [string, string?];
    let m: RegExpExecArray | null;
    if ((m = /^\/charges\/(\w+)$/.exec(p))) return charges[m[1]!] ? { status: 200, body: chargeBody(m[1]!) } : no(404, 'resource_missing', 'No such charge');
    if ((m = /^\/payment_intents\/(\w+)$/.exec(p))) return { status: 200, body: { id: m[1], latest_charge: chargeBody(options.intents![m[1]!]!) } };
    if (p === '/accounts') {
      if (options.noConnect) return no(400, '', 'You can only create new accounts if you\'ve signed up for Connect');
      if (method === 'GET') return { status: 200, body: { data: Object.values(state.profiles) } };
      if (!body.capabilities?.card_payments) return no(400, '', 'Your platform needs approval for accounts to have requested the `transfers` capability without the `card_payments` capability.');
      const a = { id: `acct_${Object.keys(state.profiles).length + 1}`, country: body.country, email: body.email, details_submitted: false, payouts_enabled: false, capabilities: { transfers: 'inactive' }, requirements: { currently_due: ['external_account'] } };
      state.profiles[a.id] = a;
      return { status: 200, body: a };
    }
    if ((m = /^\/accounts\/(\w+)$/.exec(p))) return state.profiles[m[1]!] ? { status: 200, body: state.profiles[m[1]!] } : no(403, 'account_invalid', 'The provided key does not have access to account');
    if ((m = /^\/accounts\/(\w+)\/login_links$/.exec(p))) return { status: 200, body: { url: `https://connect.stripe.com/express/${m[1]}` } };
    if (p === '/account_links') return { status: 200, body: { url: `https://connect.stripe.com/setup/${body.account}/${state.calls.length}` } };
    if (p === '/disputes') return options.noDisputes ? no(403, '', 'The provided key does not have the required permissions for this endpoint') : { status: 200, body: { data: [] } };
    if ((m = /^\/transfers\/(\w+)$/.exec(p)) && method === 'GET') {
      const t = state.transfers.find((x) => x.id === m![1]);
      return t ? { status: 200, body: { ...t, amount_reversed: state.reversals.filter((r) => r.transfer === t.id).reduce((n, r) => n + r.amount, 0) } } : no(404, 'resource_missing', 'No such transfer');
    }
    if ((m = /^\/disputes\/(\w+)$/.exec(p))) return options.disputes?.[m[1]!] ? { status: 200, body: options.disputes[m[1]!] } : no(404, 'resource_missing', 'No such dispute');
    if (p === '/webhook_endpoints') {
      if (method === 'GET') return { status: 200, body: { data: state.webhooks } };
      state.webhooks.push({ id: `we_${state.webhooks.length + 1}`, status: 'enabled', url: body.url, connect: body.connect === 'true', enabled_events: Object.values(body.enabled_events) });
      return { status: 200, body: state.webhooks.at(-1) };
    }
    if (p === '/transfers' && method === 'GET') {
      const q = new URLSearchParams(query);
      return { status: 200, body: { data: state.transfers.filter((t) => t.destination === q.get('destination')) } };
    }
    if (p === '/transfers') {
      const amount = Number(body.amount);
      if (body.source_transaction) {
        const c = charges[body.source_transaction]!;
        const settled = (c.settled ?? c.currency ?? 'usd').toLowerCase();
        if (body.currency !== settled) return no(400, '', 'The currency of source_transaction must match');
        const used = state.transfers.filter((t) => t.source_transaction === body.source_transaction).reduce((n, t) => n + t.amount, 0);
        if (used + amount > Math.round(c.amount * (c.rate ?? 1))) return no(400, '', 'Transfers using this transaction as a source must not exceed the source amount');
      } else {
        if (amount > state.balance) return no(400, 'balance_insufficient', 'You have insufficient available funds in your Stripe account.');
        state.balance -= amount;
      }
      const t = { id: `tr_${state.transfers.length + 1}`, ...body, amount };
      state.transfers.push(t);
      state.accounts[body.destination] = (state.accounts[body.destination] ?? 0) + amount;
      return { status: 200, body: t };
    }
    if ((m = /^\/transfers\/(\w+)\/reversals$/.exec(p))) {
      const t = state.transfers.find((x) => x.id === m![1]);
      if (method === 'GET') return { status: 200, body: { data: state.reversals.filter((r) => r.transfer === t.id) } };
      const amount = Number(body.amount);
      const already = state.reversals.filter((r) => r.transfer === t.id).reduce((n, r) => n + r.amount, 0);
      if (already + amount > t.amount) return no(400, '', 'Reversal amount is greater than unreversed amount on transfer');
      if ((state.accounts[t.destination] ?? 0) < amount) return no(400, 'balance_insufficient', 'Insufficient funds in Stripe account.');
      state.accounts[t.destination]! -= amount;
      state.balance += amount;
      const r = { id: `trr_${state.reversals.length + 1}`, transfer: t.id, amount, metadata: body.metadata };
      state.reversals.push(r);
      return { status: 200, body: r };
    }
    return no(404, 'unknown', `fake stripe: ${method} ${path}`);
  }

  const handle = async (path: string, init: any = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const body = parse(String(init.body ?? ''));
    const key = new Headers(init.headers).get('Idempotency-Key');
    state.calls.push({ method, path, body, key });
    const trouble = method === 'POST' ? state.next.shift() : undefined;
    if (trouble === 'down') throw new Error('network');
    if (trouble && trouble !== 'lost') return new Response(JSON.stringify({ error: { type: 'api', ...trouble } }), { status: trouble.status });
    const answer = (key && state.keys.get(key)) || act(method, path, body);
    if (key) state.keys.set(key, answer);
    if (trouble === 'lost') throw new Error('timeout');
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  };
  return { state, handle };
}
