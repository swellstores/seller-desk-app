# Seller Desk and Boardwalk

Seller Desk is a Swell app that turns a store into a marketplace: many sellers, one checkout, and each seller paid
automatically. Boardwalk is the Wave theme built around it. Seller Desk also works with other themes; Boardwalk requires it.

## Who does what

| Person | Where | What they do |
| --- | --- | --- |
| Shopper | The storefront | Searches everything, sees who sells and ships each item, pays once |
| Seller | `/seller` on the storefront, signed in with their store account | Applies, sets up payments, lists products, ships orders, sees what they're paid |
| Store | Seller Desk in the Swell dashboard | Approves sellers and listings, sets commission, decides unclear refunds, watches payouts |

## Principles

1. **The seller's money is worked out from the order as it stands, never added up from events.** Refunds, returns,
   cancellations and edits all lead to one calculation. An event that is missed or arrives twice can't change the answer.
2. **One queue per seller for anything that moves money.** Two runs can't pay the same order.
3. **Write it down, then call Stripe.** Every movement is a record with a unique key before the request, and that key is
   Stripe's idempotency key. A crash halfway is picked up, not repeated.
4. **When it's unclear who should pay, ask the store.** Money waits; nobody is charged by a guess.
5. **Sellers never see each other's data, or more of the shopper's than they need to ship.**
6. **Speed is a feature.** Storefront pages under 0.5 s, the seller area interactive in under 1 s, and every action in it
   answers at once.

## Records

App collections (paths under `/apps/seller_desk/`):

- **applications**: someone asking to sell. `status`: new, approved, declined.
- **sellers**: one shop. `status`: `setup` (approved, not ready), `active`, `away`, `suspended`, `closed`. Holds the shop's
  page (name, slug, logo, banner, about, policies, ships from, handling days), overrides (commission, days held), its Stripe
  account's state, and `settle_at`, the time its money queue runs next.
- **seller-orders**: one seller's part of one order. Unique on `order_id:seller_id`. Lines are frozen at purchase with the
  commission rate that applied. Holds what the seller is due (`amounts`), what has been sent (`transferred`), what they owe
  back (`owed`), and two states: shipping (`status`) and money (`pay_status`).
- **listing-reviews**: what the store said about a listing, and when. One record per answer; it also sends the email.
- **transfers**: every movement of money. `kind`: `transfer` (to the seller), `reversal` (back from the seller) or `offset`
  (a debt taken out of a later order). Unique `key`.
- **refund-decisions**: a refund on an order with several sellers that Seller Desk can't place. The store splits it.
- **disputes**: card disputes on marketplace orders.

Fields on Swell's own records, under `$app.seller_desk`:

- **products**: `seller_id`, `listing_status` (draft, in_review, live, changes_requested, hidden), `review_note`,
  `pending_changes` (edits to a live listing that wait for review while the current one stays on sale).
- **categories**: `seller_id` (a seller's page), `commission_rate` (a department's rate).
- **orders**: `split`, `sync_at`, `attention`, `to_refund`, the `rules` of the day of purchase, `bought` (each item's seller
  and rate, kept from the day the order is placed until it's paid), `marked_paid` (what the store marked as paid by hand),
  `paid_for` (what of each item has been paid so far) and `refund_shares` (who gives back a refund nobody had to be asked
  about). They carry the `order_id`: Swell copies an order's app fields to its subscription's renewals, where they don't count.

A product also gets the Swell attribute `sold_by` (the seller's name), visible and filterable. Cards, the product page,
the cart, orders and the "Sold by" filter all read it, so they need no call to the app.

A seller's page is a Swell category under `Sellers`, with the theme's `collection.seller` template. Filters, sorting,
paging, search engines and caching work as on any department page.

## What a seller is due

For each of the seller's lines, counting only what is kept (ordered, less canceled, less returned):

```
  items       price × kept quantity
- discounts   only when the seller pays for discounts (setting)
+ shipping    the seller's share, when shipping goes to sellers (setting)
+ tax         only when tax goes to sellers (setting; the store remits it by default)
- commission  items less seller-paid discounts, before tax, at the line's rate
- fee         a fixed amount per order (setting)
- refunds     refunds beyond the kept quantities, by the store's or the automatic split
= due
```

- The rate is the seller's own, else the closest department's, else the default.
- Shipping is split between sellers whose items ship, in proportion to the value first bought, so canceling one seller's
  items doesn't move shipping to another. Digital items take none. The share of a seller with nothing left to ship is the
  store's.
- Amounts are whole cents throughout (or yen, or fils). What's left from rounding goes to the largest shares, so the parts
  always add up to the order.
- `due` can go below zero: a full refund when the store keeps its commission.

### Refunds beyond the kept quantities

`extra = (order total − returns) − (paid − refunded)`, when above zero and explained by refunds.

1. One seller in the order: it's theirs.
2. The refund equals everything left: each seller gives back their part.
3. Otherwise the store decides, in **Refunds to place**. Until then, that order's unpaid sellers wait, and nothing is
   taken back from sellers already paid.

Every answer is kept as it was given, with what of it still counts. A share stops counting:

- **by what came back since:** a return or a cancellation has its own refund, so it lowers what its own seller gave before it,
  the newest first, and nobody else's.
- **when its refund fails** and isn't made again. When everything had been refunded and now only a part is, nobody said who
  gives back that part, so the store is asked.
- **above what the seller's part is worth by now.** The rest is asked about again.

A refund of canceled or returned items is recognized by what had been paid for them (`paid_for`). What refunds don't
account for is what the shopper still has to pay.

Two kinds of money stay out of it: a restocking fee is the store's, and what a return adds for the shopper is shared like
any other refund.

An order that is short because a payment failed, was voided, or an item was added later is held for every unpaid seller until
it's paid. Swell keeps an order marked as paid once it was, so Seller Desk compares the payments themselves.

### Moving the money

`difference = due − transferred`

- **Above zero** and the order is payable: take what the seller owes from other orders first (an `offset`), then send the
  rest as a Stripe transfer tied to the order's charge.
- **Below zero:** reverse the order's transfers, newest first. When Stripe refuses because the seller's balance is too low,
  the rest is recorded as owed and comes out of their next orders.
- **Zero:** nothing.

An order is payable `hold_days` after all its kept items have shipped (default 7), or after payment when the store chooses
that. Digital-only orders count as shipped when paid.

## Hard cases

| Case | What happens |
| --- | --- |
| Refund after the seller was paid | Their transfer is reversed. If their Stripe balance is too low, they owe it and it comes out of later orders |
| Part of a seller's order ships | They're paid once everything kept has shipped. Canceling the rest settles it |
| One seller ships late, another on time | Each is paid on their own dates |
| Seller hasn't finished Stripe setup | Their products can't go live until they have (setting). If Stripe restricts them later, orders continue and payment waits with the reason |
| Seller leaves | `closed`: products come down, open orders still ship and pay out. Can't be deleted while money is outstanding |
| Seller suspended | Products come down and payments stop until the store decides |
| Seller away | Products come down until the date they set, then come back as they were |
| Item sells out, or its seller is suspended, while in a cart | Checkout refuses the order, takes no money and names the item. The card may show a hold for a few days, and a coupon that works once counts as used |
| Two shoppers buy the last one | Swell's own stock check; the seller cancels the part they can't fill |
| Discount or gift card makes the charge smaller than what sellers are due | The transfer uses the charge up to its amount; the rest comes from the store's Stripe balance |
| Order paid without Stripe | Paid from the store's Stripe balance |
| Order with nothing to pay (a full discount, free items) | Divided when it's placed: the seller still has to ship it |
| Order paid days after it's placed | Seller, rate and rules are those of the day it was placed |
| Order from before the seller joined | The store's own sale, also when the product is given to the seller later |
| A bundle | Sent once everything in it is sent. The seller ships it as one item |
| Order refunded in full before it shipped | The part is canceled: the seller isn't asked to ship it |
| Store reverses a transfer in Stripe itself | Counted, not taken back a second time |
| Store's Stripe balance too low | The payment waits, retries, and the store is told how much is missing |
| Shopper paid in another currency | Converted at the charge's own rate |
| Transfer fails | Kept with Stripe's reason, retried after 1 h, 6 h and 24 h, then flagged to the store |
| Same event twice, or a crash between Stripe and Swell | The record's key is Stripe's idempotency key. One that got no answer is sent again with it, and looked up in Stripe before it's called failed. Until it's known, nothing else is sent for that order |
| An event that never comes | On its day an order is worked out again before it's paid. Once a day, orders paid, canceled or refunded lately are checked too |
| Bank-style payment still clearing | The order is split when it's paid, not before |
| Card dispute | Unpaid sellers in that order wait. Won: released. Lost: what the bank took counts as a refund, or the store carries it (setting) |
| Refund that fails after it was divided | What was given for it stops counting, and the sellers are paid what they were due before |
| Order marked as paid by hand | What the payments leave open then counts as paid, once. Something added later still has to be paid, and unmarking it takes it back |
| Subscription renewal | An order of its own: divided when it's paid, by the rules of that day. A plan paid ahead with a separate schedule of orders isn't supported on a seller's product |
| Seller can't send something | They cancel it with a reason. They aren't paid for it, it doesn't go back into stock, and the store is told what to refund (`to_refund`) |
| Seller hasn't shipped by their own date | One reminder to the seller, then it shows as late to both. A day ends 12 hours after midnight UTC, when it's over everywhere |
| Order edited after payment | Recalculated; new items join the seller's part, with a new ship-by day if the rest had gone |
| Product moved to another seller, or deleted | Orders keep the seller and rate from the day of purchase |
| Seller changes their shop's name | The page and "Sold by" follow. The page keeps its address, so links and search results still work |
| Commission changed | New orders only |
| Fixed fee, and an order in another currency | Converted at the order's own rate on the day of purchase |
| Two people approve the same application | One seller: the application id is unique on the seller |
| The store and the seller change one order or one shop at the same moment | A short lock per order and per seller: the second waits, then works from what the first left |
| Seller sets up Stripe in the wrong country | They can change it until the Stripe account exists. After that Stripe doesn't allow it |
| Stripe key swapped for another account | Refused when it can't see the store's own charges |

## Seller area (`/seller`)

One block on an app page, full screen, on the store's own domain and login. The store's font and accent color, its own
calm workspace otherwise.

- **Apply:** a short form, then "under review", then approved or declined with the reason.
- **Set up:** shop details, payments with Stripe, first listing. A checklist until all are done.
- **Home:** what needs doing now (ship today, fix a listing, finish Stripe), next payment, 30 days of sales.
- **Orders:** To ship, Shipped, All. Ship all or part with tracking; packing slip; what they'll be paid and when.
- **Listings:** search, filters, price and stock edited in place, full editor with photos, options and variants, CSV import.
- **Payments:** upcoming, paid, owed; how each amount was worked out; CSV; link to Stripe.
- **Shop page:** logo, banner, about, policies, handling time, away dates, preview.
- **Changes to a live listing:** price and stock apply at once, because a wrong price or a sold-out item can't wait. Words,
  photos and options wait for the store while the current listing stays on sale. New versions wait together with their price
  and stock. One sale price covers all versions, and only when they share one price.
- **Deleting** a listing archives it, so past orders keep their product.
- **Messages:** signed-in shoppers can write to a seller from a product or a seller's page. It goes out by email, and the
  seller replies from their own mailbox.
- **Emails sellers get:** application received and answered, first listing on sale, listing sent back or taken down, new
  order, one reminder for a late order, order canceled, a shopper's question, Stripe needs something, shop closed, email
  address changed (to the old address). None per
  approved listing or per payout, so the ones that arrive get read.

Built with Preact as one script (about 52 KB sent), in a shadow root so the theme's styles can't break it. It takes its
colors, fonts and corners from the theme. `node scripts/seller-dev.mjs` runs it locally on the app's real server code with
sample shops; `scripts/seller-flows.mjs` uses it like a seller would, and `scripts/seller-shots.mjs` takes every screen.

Requests go through the app proxy; the shopper's account comes only from Swell's signed context. Every read and write is
filtered by that account's seller id on the server.

## Dashboard

Overview (what needs the store), Sellers, Applications, Listings to review, Orders, Payouts, Refunds to place, Settings.

## Boardwalk, the theme

- **Idea:** every seller flies a flag. A geometric flag in signal colors is drawn from the seller's name, used as their
  mark wherever they have no logo. A string of the store's real sellers' flags opens the home page.
- **Look:** white and cool gray, deep navy ink, signal red for the one main action, yellow and blue only in flags and small
  marks. A sturdy sans with a condensed cut for headings and prices. Square corners, thin rules, dense but aligned.
- **Pages:** search-first header with departments; home (flags, departments, new, sellers); department (filters, dense
  grid, list view); seller page; product (buy box with who sells and ships it, then other items from the seller); cart
  grouped by seller; order page grouped by seller with each one's tracking; Sell with us (rates from the app).
- **Nothing invented:** no fake ratings, counts or urgency. A seller's on-time rate shows after 10 shipped orders.

## Later, and why

- **Several sellers on one listing** ("buy box"): needs product matching across sellers and a rule for who wins.
- **Shipping rates per seller at checkout:** Swell's checkout has one shipping choice per order. v1 splits what was paid.
- **More than one login per seller:** needs invitations tied to a proven email address.
- **The seller area in other languages:** the first version is in English. Dates and prices follow the store's own format.
- **Downloads as listings:** sellers list things that ship. A store can still sell its own downloads next to them.
- **Seller ads.**
