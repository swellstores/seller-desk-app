# Seller Desk

A Swell app that turns a store into a marketplace: other people sell on it, shoppers pay once, and each seller is paid automatically through Stripe Connect. App id `seller_desk`. The Boardwalk theme is built around it, and it works with any Wave theme.

How it works, the payout rules and the hard cases are in [docs/design.md](docs/design.md).

## What it does

- **Applications.** People apply at `/seller` on the storefront with their store account. Staff approve or decline them under **Marketplace** in the dashboard, or they're approved automatically (**Sellers and listings** settings). Approval makes a **seller** and a page for their shop.
- **Seller workspace.** The **Seller area** block, which is the body of the app's page at `/seller`: a setup checklist, orders to ship, listings, payments and the shop page. It takes its fonts, colors and corners from the theme.
- **Listings.** A listing is a Swell product with the seller's id on it. The store reviews every change, a new seller's first listings, or nothing, and can decide otherwise for one seller. Price and stock never wait for review.
- **Orders.** A paid order is split into one **seller order** per seller, with the commission rate of that day on each line. Sellers ship all or part of it with tracking, which makes Swell shipments, or cancel what they can't send.
- **Payouts.** What a seller is due is always worked out again from the order as it stands, less what was already sent. Refunds, returns, cancellations, edits and lost disputes all go through that one calculation. A share that was already paid is taken back from the seller's Stripe balance, or from their next orders.
- **Checkout guard.** The `order-guard` hook refuses an order before any charge when a seller in it is closed or away, or an item isn't on sale anymore.
- **Storefront data.** `sell`, `sellers`, `seller` and `sold_by`, and the `message_seller` form (`swell.json` → `storefront`), let themes build their own sections. Products carry the `sold_by` attribute, for filters and cards.

## Setup

1. **Stripe.** Your store takes cards through Stripe, and [Connect](https://dashboard.stripe.com/connect) is turned on in the same Stripe account.
2. **Key.** In Stripe, make a [restricted key](https://dashboard.stripe.com/apikeys) that can write Connect accounts, account links, login links, transfers and webhook endpoints, and read balance, charges, payment intents and disputes. Enter it in Marketplace › Settings › **Payments to sellers**, then choose **Check Stripe**: it tests the key and sets up the webhook. Use a test key in the test environment.
3. **Commission.** Set your rate in **Commission**. A department (category) or a seller can have its own.
4. **Terms.** Put your seller terms on a page and enter its address in **Sellers and listings**.
5. **Link to it.** Add `/seller` to your storefront's menu or footer.

## Development

```bash
npm install                      # also installs frontend/, which keeps its own node_modules
npm test                         # vitest in workerd: a fake req.swell and a fake Stripe, nothing is called
npm run typecheck                # functions, tests, the seller area and the frontend
node scripts/build-embed.mjs     # builds seller-area/ into frontend/public/embed.js
node scripts/seller-dev.mjs      # the seller area at http://localhost:4177/seller?as=maker, on sample shops
node scripts/seller-flows.mjs    # uses the running seller area as a seller would
node scripts/seller-shots.mjs shots   # a picture of every screen and state
```

- `functions/`: hooks, the money queue, the daily check, the Stripe webhook and the storefront's data and form. `functions/lib/` holds the shared logic: `split.ts` and `payouts.ts` are the money.
- `seller-area/`: the seller workspace (Preact, one script in a shadow root).
- `frontend/`: the managed frontend: the store's own pages and their API (`app/app-api/admin/*`), and the seller workspace's API (`app/app-api/storefront/*`, through the storefront's app proxy).

## License

MIT. See [LICENSE](LICENSE). Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md).
