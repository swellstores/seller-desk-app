import { useEffect, useState } from 'preact/hooks';
import { h, type ComponentChildren } from 'preact';
import type { ComponentProps } from '@swell/apps-sdk/components';

// The Sellers card in an order's sidebar: what each seller ships, whether it's on its way and where their money is, and
// anything about the order that waits for the store. Orders without sellers' items show nothing.
export const config = {
  description: 'Each seller’s part of an order, its shipping and its payment, in the order’s sidebar',
  ui: true,
};

interface Money { state: string; reason: string | null; due: number; sent: number; owed: number; date: string | null }
interface Part { id: string; seller: { id: string; name: string }; status: string; late: boolean; ship_by: string | null; date_shipped: string | null; money: Money; attention: boolean; items: number; total: number }
interface Card { marketplace: boolean; currency: string; to_refund: number; cancel_note: string | null; store_items: number; disputed: boolean; to_divide: number; page: string; parts: Part[] }
type Tone = 'success' | 'warning' | 'danger' | undefined;

const CSS = `
.sd{display:grid;gap:12px;font-family:var(--swell-font-family,system-ui,sans-serif);font-size:13px;line-height:1.5;color:var(--swell-color-foreground,inherit)}
.sd p,.sd ul{margin:0;padding:0;list-style:none}
.sd ul{display:grid;gap:12px}
.sd li{display:grid;gap:2px}
.sd li+li{padding-top:12px;border-top:1px solid var(--swell-color-border,#e4e6eb)}
.sd-line{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
.sd-line>:first-child{min-width:0;overflow-wrap:anywhere}
.sd-line>:last-child{flex:none}
.sd b{font-weight:600}
.sd-muted{color:var(--swell-color-muted,#667085)}
.sd-bad{color:var(--swell-color-danger,#c8281e)}
.sd-num{font-variant-numeric:tabular-nums}
.sd a{color:inherit;text-decoration-color:var(--swell-color-border,#e4e6eb);text-underline-offset:2px}
.sd a:hover{text-decoration-color:currentColor}
`;
const Root = ({ children }: { children: ComponentChildren }) => (
  <div class="sd">
    <style>{CSS}</style>
    {children}
  </div>
);

const money = (n: number, currency: string) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(n);
// a ship-by day ends at 23:59 UTC, so it's read there
const day = (iso: string, timeZone?: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone }).format(new Date(iso));

const SHIPPING: Record<string, [Tone, string]> = { to_ship: ['warning', 'To ship'], part_shipped: ['warning', 'Partly shipped'], shipped: ['success', 'Shipped'], canceled: [undefined, 'Canceled'] };
const WAITS: Record<string, string> = {
  order_unpaid: 'the shopper hasn’t paid in full', refund_to_place: 'a refund has to be divided', dispute: 'the shopper disputed the payment', seller_not_ready: 'the seller hasn’t finished with Stripe', seller_suspended: 'the seller is suspended',
  balance_low: 'your Stripe balance is too low', stripe_error: 'Stripe refused the payment',
};

// Where a seller's money is, in one line
function paid(m: Money, currency: string): string {
  const left = money(Math.max(0, m.due - m.sent), currency);
  if (m.state === 'paid') return `Paid ${money(m.sent, currency)}${m.date ? ` on ${day(m.date)}` : ''}`;
  if (m.state === 'owes') return `Owes you ${money(m.owed, currency)}, taken from their next payments`;
  if (m.state === 'held') return `${left} waits: ${WAITS[m.reason ?? ''] ?? 'it’s held'}`;
  if (m.state === 'scheduled') return Date.parse(String(m.date)) <= Date.now() ? `${left} is going out now` : `${left} goes out ${day(String(m.date))}`;
  if (m.state === 'after_shipping') return `${left} goes out after it ships`;
  return 'Nothing is due';
}

export default function OrderSellers({ context, fetch }: ComponentProps<unknown, { record?: { id?: string } }>) {
  const id = context?.record?.id;
  const [card, setCard] = useState<Card | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    if (!id) return;
    setFailed(false);
    fetch(`/app-api/admin/orders/${id}/card`, { headers: { accept: 'application/json' } })
      .then(async (res) => (res.ok ? setCard((await res.json()) as Card) : setFailed(true)))
      .catch(() => setFailed(true));
  };
  useEffect(load, [fetch, id]);

  if (!id) return null;
  if (failed) {
    return (
      <Root>
        <p class="sd-muted">The sellers in this order didn’t load.</p>
        <div>
          {/* the kit's types leave out DOM events */}
          {h('swell-button', { variant: 'secondary', size: 'small', onClick: load } as object, 'Try again')}
        </div>
      </Root>
    );
  }
  if (!card) return <Root><swell-skeleton aria-label="Loading" /></Root>;
  if (!card.marketplace) return null;
  const c = card.currency;
  return (
    <Root>
      {card.disputed && <swell-status type="danger" size="small">The shopper disputed the payment. Sellers are paid once it’s settled.</swell-status>}
      {card.parts.some((p) => p.money.reason === 'order_unpaid') && <swell-status type="warning" size="small">This order isn’t paid in full, so its sellers aren’t paid yet. If the shopper paid another way, record that payment here.</swell-status>}
      {card.to_refund > 0 && <swell-status type="warning" size="small">Refund {money(card.to_refund, c)} for canceled items.{card.cancel_note ? ` ${card.cancel_note}` : ''}</swell-status>}
      {card.to_divide > 0 && <swell-status type="warning" size="small">Choose which sellers a refund of {money(card.to_divide, c)} comes from.</swell-status>}
      <ul>
        {card.parts.map((p) => {
          const [tone, words] = p.late ? (['danger', 'Late'] as const) : SHIPPING[p.status] ?? [undefined, p.status];
          return (
            <li key={p.id}>
              <span class="sd-line">
                <b>{p.seller.name}</b>
                <swell-badge type={tone} size="small">{words}</swell-badge>
              </span>
              {p.status !== 'canceled' && (
                <span class="sd-line sd-muted">
                  <span>
                    {p.items === 1 ? '1 item' : `${p.items} items`}
                    {p.status === 'to_ship' && p.ship_by ? `, due ${day(p.ship_by, 'UTC')}` : p.date_shipped ? `, sent ${day(p.date_shipped)}` : ''}
                  </span>
                  <span class="sd-num">{money(p.total, c)}</span>
                </span>
              )}
              {(p.status !== 'canceled' || p.money.state !== 'none') && <span class={p.attention || p.money.state === 'owes' ? 'sd-bad' : 'sd-muted'}>{paid(p.money, c)}</span>}
            </li>
          );
        })}
      </ul>
      <div class="sd-line sd-muted">
        <a href={card.page} target="_blank" rel="noreferrer">
          Open in Seller Desk
        </a>
        {card.store_items > 0 && <span>{card.store_items === 1 ? '1 item' : `${card.store_items} items`} of your own</span>}
      </div>
    </Root>
  );
}
