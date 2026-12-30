// What the app answers (frontend/lib/seller-area.ts). Everything is already this seller's own.
export interface Context {
  props: Record<string, unknown>;
  proxy: string;
  storefront?: { locale?: string; mode?: string };
  page?: { type?: string; body?: boolean };
  href?: (path: string) => string;
  sample?: unknown;
}
export interface Picture { id: string; url: string; width: number | null; height: number | null }
export interface Store { name: string; logo: string | null; currency: string; locale: string; weight_unit: string }
export interface Sell { open: boolean; commission: number; fixed_fee: number; currency: string; pay_when: 'shipped' | 'paid'; hold_days: number; review: boolean; terms_url: string | null; support_email: string | null }
export interface Seller {
  id: string; name: string; status: 'setup' | 'active' | 'away' | 'suspended' | 'closed'; slug: string; category_id: string | null; email: string; contact_name: string; phone: string; country: string;
  about: string; specialty: string; ships_from: string; shipping_policy: string; returns_policy: string; handling_days: number | null; default_handling_days: number;
  logo: Picture | null; banner: Picture | null; away_until: string | null; away_message: string; suspend_reason: string | null;
  own_rate: number | null; commission_rate: number; hold_days: number; sku_prefix: string;
  stripe: { started: boolean; ready: boolean; submitted: boolean; payouts: boolean; due: number; required: boolean };
}
export interface Me {
  state: 'guest' | 'apply' | 'review' | 'declined' | 'seller';
  store: Store; sell: Sell; carriers: { id: string; name: string }[]; now: string;
  account: { name: string; first_name: string; email: string; phone: string } | null;
  application: { shop_name: string; email: string; date: string; reason: string | null } | null;
  seller: Seller | null;
  review: boolean | null;
  kept?: true; // from this tab's own memory: the server hasn't answered yet
}
export type MoneyState = 'none' | 'owes' | 'paid' | 'held' | 'scheduled' | 'after_shipping';
export interface Money { state: MoneyState; reason: string | null; due: number; sent: number; owed: number; date: string | null }
export type OrderStatus = 'to_ship' | 'part_shipped' | 'shipped' | 'canceled';
export interface OrderRow {
  id: string; number: string; date: string; buyer: string; status: OrderStatus; late: boolean; ship_by: string | null; date_shipped: string | null; currency: string; total: number; money: Money;
  items: { name: string; variant: string | null; image: string | null; quantity: number }[];
}
export interface Line { item_id: string; product_id: string | null; name: string; variant: string | null; options: string | null; sku: string | null; image: string | null; price: number; total: number; rate: number; ships: boolean; quantity: number; canceled: number; returned: number; shipped: number; left: number }
export interface Buyer { name?: string; phone?: string; address1?: string; address2?: string; city?: string; state?: string; zip?: string; country?: string; note?: string }
export interface Amounts { items: number; discounts: number; shipping: number; tax: number; commission: number; fee: number; refunds: number; commission_back?: number; net: number; customer_total: number }
export interface Shipment { id: string; date: string; carrier: string | null; tracking_code: string | null; tracking_url: string | null; items: { item_id: string; name: string; variant: string | null; quantity: number | null }[] }
export interface OrderDetail extends Omit<OrderRow, 'buyer'> { buyer: Buyer; lines: Line[]; amounts: Amounts; shipments: Shipment[]; payments: { id: string; kind: 'transfer' | 'reversal' | 'offset'; amount: number; date: string }[] }
export type ListingStatus = 'draft' | 'in_review' | 'live' | 'changes_requested' | 'hidden';
export interface ListingRow {
  id: string; name: string; slug: string; image: string | null; price: number; price_to: number | null; sale_price: number | null; currency: string | null; sku: string; stock: number | null; variants: number;
  status: ListingStatus; pending: boolean; sent_back: boolean; hidden_by: 'store' | null; note: string | null; on_sale: boolean; date_updated: string | null;
}
export interface Photo extends Picture { caption: string }
export interface VariantRow { id: string | null; key: string; values: string[]; price: number | null; sku: string; stock: number | null; active: boolean }
export interface Listing extends Omit<ListingRow, 'price'> {
  price: number | null; description: string; department_id: string | null; images: Photo[]; options: { name: string; values: string[] }[]; weight: number | null; variant_rows: VariantRow[];
  live: { name: string; description: string; department_id: string | null; images: Photo[]; options: { name: string; values: string[] }[]; weight: number | null } | null;
}
export interface Department { id: string; name: string; path: string; rate: number | null }
export interface Page<T> { tab: string; page: number; pages: number; count: number; results: T[] }
export interface Totals { currency: string; upcoming: number; held: number; owed: number; next: { date: string; amount: number } | null }
export interface Home {
  to_ship: number; late: number; orders: OrderRow[]; listings: { changes: number; review: number; live: number; drafts: number; sold_out: number }; totals: Totals[];
  sales: { currency: string | null; total: number; before: number; orders: number; other_currencies: number; days: { date: string; amount: number }[] };
  top: { name: string; image: string | null; quantity: number }[];
  setup: { profile: boolean; payments: boolean; payments_started: boolean; payments_required: boolean; listing: boolean };
}
export interface PaidRow { id: string; kind: 'transfer' | 'reversal' | 'offset'; order_id: string; number: string; amount: number; currency: string; date: string }
export interface UpcomingRow extends OrderRow { amounts: Amounts }
export type Errors = Record<string, string>;
