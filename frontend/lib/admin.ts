/// <reference types="@swell/app-types" />
// What the store's own pages in the dashboard ask for (functions/lib/admin.ts does the work). Everything here starts from
// a signed-in store user, reads and writes alike: app-api/admin/[...path]/route.ts checks it before any of this runs.
import type { StoreUser, SwellRequestContext } from "@swell/apps-sdk";
import {
  accountFor, applicationContext, checkSeller, countsOf, decideApplication, decideListing, listApplications, listDisputes, listParts, listPayments, listRefunds, listReview, listSellers, orderCard, orderView, overview, placeRefund, retryPayments,
  reviewDetail, sellerDetail, setSellerState, updateSeller, type Query,
} from "../../functions/lib/admin";
import { keyProblem, readSettings } from "../../functions/lib/settings";
import type { StoreApi } from "../../functions/lib/store-api";
import { stripeClient } from "../../functions/lib/stripe";
import { APP_ID, type Obj } from "../../functions/lib/util";

export interface AdminCall { swell: StoreApi; context: SwellRequestContext; user: StoreUser; query: URLSearchParams; body: Obj; now: number }
type Work = (c: AdminCall, id: string) => Promise<unknown>;

const q = (c: AdminCall): Query => ({ tab: c.query.get("tab"), search: c.query.get("search"), seller: c.query.get("seller"), page: Number(c.query.get("page")) || 1 });
const settingsOf = async (c: AdminCall) => readSettings(await c.swell.settings());
const by = (c: AdminCall) => `user:${c.user.userId}`;

const dashboard = (c: AdminCall) => `${c.context.adminUrl.replace(/\/$/, "")}/admin${c.context.environmentId === "test" ? "/test" : ""}`;

// The app's saved settings carry their record's id, which is the address of its settings page
async function session(c: AdminCall) {
  const [counts, raw] = await Promise.all([countsOf(c.swell, c.now), c.swell.settings()]);
  const settings = readSettings(raw);
  const base = dashboard(c);
  return { counts, dashboard: base, settings: raw?.id ? `${base}/apps/${raw.id}` : `${base}/apps`, test: c.context.environmentId === "test", stripe_problem: keyProblem(settings.stripe.key, c.context.environmentId) };
}

const reads: Record<string, Work> = {
  session,
  overview: async (c) => overview(c.swell, await settingsOf(c), c.context.environmentId, c.now),
  applications: (c) => listApplications(c.swell, q(c)),
  "applications/:id": (c, id) => applicationContext(c.swell, id),
  listings: (c) => listReview(c.swell, q(c)),
  "listings/:id": (c, id) => reviewDetail(c.swell, id, c.user.userId),
  account: (c) => accountFor(c.swell, c.query.get("email")),
  sellers: (c) => listSellers(c.swell, q(c), c.now),
  "sellers/:id": async (c, id) => sellerDetail(c.swell, await settingsOf(c), id, c.now),
  orders: (c) => listParts(c.swell, q(c), c.now),
  "orders/:id": (c, id) => orderView(c.swell, id, c.now),
  // the card in an order's sidebar leads to the same order here
  "orders/:id/card": async (c, id) => {
    const card = await orderCard(c.swell, id, c.now);
    return card && { ...card, page: `${dashboard(c)}/app/${APP_ID}/orders/${id}` };
  },
  payments: (c) => listPayments(c.swell, q(c), c.now),
  refunds: (c) => listRefunds(c.swell, q(c)),
  disputes: async (c) => listDisputes(c.swell, await settingsOf(c), q(c)),
};

const writes: Record<string, Work> = {
  "applications/:id": (c, id) => decideApplication(c.swell, id, c.body, by(c), c.now),
  "listings/:id": (c, id) => decideListing(c.swell, id, c.body, c.user.userId, c.now),
  "sellers/:id": (c, id) => updateSeller(c.swell, id, c.body),
  "sellers/:id/state": async (c, id) => setSellerState(c.swell, await settingsOf(c), id, c.body, c.now),
  "sellers/:id/stripe": async (c, id) => {
    const { key } = (await settingsOf(c)).stripe;
    return checkSeller(c.swell, keyProblem(key, c.context.environmentId) ? null : stripeClient(key), id, c.now);
  },
  "payments/retry": (c) => retryPayments(c.swell, c.body, c.now),
  "refunds/:id": (c, id) => placeRefund(c.swell, id, c.body, by(c), c.now),
};

export function workFor(method: "GET" | "POST", path: readonly string[]): { work: Work; id: string } | null {
  const table = method === "GET" ? reads : writes;
  const at = (key: string) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key]! : null);
  const exact = at(path.join("/"));
  if (exact) return { work: exact, id: "" };
  const work = path.length > 1 ? at([path[0], ":id", ...path.slice(2)].join("/")) : null;
  return work ? { work, id: path[1]! } : null;
}
