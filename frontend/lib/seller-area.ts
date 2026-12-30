/// <reference types="@swell/app-types" />
// What the seller area (frontend/seller) asks for. Who is asking comes only from Swell's signed context: every read and
// write below starts from the signed-in account's own seller, never from an id in the request.
import type { SwellBackendAPI, SwellRequestContext } from "@swell/apps-sdk";
import { cancelItems, CARRIER_LIST, homeView, listOrders, orderDetail, paymentsCsv, paymentsView, shipOrder } from "../../functions/lib/area";
import { dashboardLink, refreshAccount, startOnboarding } from "../../functions/lib/connect";
import { imageType, MAX_IMAGE_BYTES, NOT_A_PICTURE, uploadImage, usableFiles } from "../../functions/lib/files";
import { departments, editDetail, importRow, listingAction, listListings, needsReview, quickEdit, saveListing } from "../../functions/lib/listings";
import { Busy } from "../../functions/lib/lock";
import { sellInfo } from "../../functions/lib/market";
import { awayOf, FORM, NAME_TAKEN, nameTaken, profileOf, sellerOfAccount, submitApplication, withSeller } from "../../functions/lib/sellers";
import { keyProblem, readSettings, type AppSettings } from "../../functions/lib/settings";
import { stripeClient } from "../../functions/lib/stripe";
import { APPLICATIONS, DAY_MS, isObj, resultsOf, SELLERS, type Obj } from "../../functions/lib/util";
import { backendOf, fail, handle, json, readJson, storefrontContext } from "./swell";

interface Call {
  backend: SwellBackendAPI;
  context: SwellRequestContext;
  settings: AppSettings;
  request: Request;
  query: URLSearchParams;
  body: Obj;
  id: string;
  now: number;
}
type Work = (call: Call, seller: Obj) => Promise<unknown>;

// Requests a minute from one person (per isolate): these can be sent by anyone with an account
const WINDOW_MS = 60_000;
const recent = new Map<string, number[]>();
function limit(key: string, max: number, now: number) {
  const hits = (recent.get(key) ?? []).filter((t) => t > now - WINDOW_MS);
  if (hits.length >= max) fail("That’s a lot at once. Wait a minute and try again.", 429);
  recent.delete(key);
  recent.set(key, [...hits, now]);
  if (recent.size > 5000) recent.delete(recent.keys().next().value as string);
}

const storeOf = async (backend: SwellBackendAPI) => {
  const s = await backend.get("/settings/store");
  return { name: String(s?.name ?? ""), logo: isObj(s?.logo) && s.logo.url ? String(s.logo.url) : null, currency: String(s?.currency ?? "USD"), locale: String(s?.locale ?? "en-US"), weight_unit: String(s?.weight_unit ?? s?.units?.weight ?? "lb") };
};

const stripeOf = (c: Call) => {
  const { key } = c.settings.stripe;
  return keyProblem(key, c.context.environmentId) ? null : stripeClient(key);
};
const NO_STRIPE = { errors: { [FORM]: "The store hasn’t finished setting up payments yet. Try again later, or ask the store." } };

const file = (f: unknown) => (isObj(f) && f.id && f.url ? { id: String(f.id), url: String(f.url), width: f.width ?? null, height: f.height ?? null } : null);
const profile = (s: Obj, settings: AppSettings, page: Obj | null) => ({
  id: String(s.id), name: s.name, status: s.status, slug: page?.slug ?? s.slug, category_id: s.category_id ?? null, email: s.email, contact_name: s.contact_name ?? "", phone: s.phone ?? "", country: s.country ?? "",
  about: s.about ?? "", specialty: s.specialty ?? "", ships_from: s.ships_from ?? "", shipping_policy: s.shipping_policy ?? "", returns_policy: s.returns_policy ?? "", handling_days: s.handling_days ?? null, default_handling_days: settings.sellers.handling_days,
  logo: file(s.logo), banner: file(s.banner), away_until: s.away_until ?? null, away_message: s.away_message ?? "", suspend_reason: s.status === "suspended" ? s.suspend_reason ?? null : null,
  // the seller's own rate counts before a department's, which counts before the default
  own_rate: s.commission_rate ?? null, commission_rate: s.commission_rate ?? settings.default_rate, hold_days: s.hold_days ?? settings.stripe.hold_days, sku_prefix: s.sku_prefix ?? "",
  stripe: { started: Boolean(s.stripe?.account_id) && s.stripe?.disabled_reason !== "disconnected", ready: s.stripe?.ready === true, submitted: s.stripe?.details_submitted === true, payouts: s.stripe?.payouts_enabled === true, due: Array.isArray(s.stripe?.due) ? s.stripe.due.length : 0, required: settings.stripe.require_ready },
});
const profileFor = async (c: Call, s: Obj) => profile(s, c.settings, s.category_id ? await c.backend.get(`/categories/${s.category_id}`, { fields: "slug" }) : null);

// The storefront this visitor is on, as Swell signed it: `store.url` in an email is the store's main storefront, which can be
// another one
const siteOf = (c: Call) => (c.context.storefrontHost ? `https://${c.context.storefrontHost}` : null);

// Keeps the address in a seller's emails up to date, such as after the store gets its own domain. A look at a live store's
// preview doesn't change it.
async function keepSite(c: Call, seller: Obj) {
  const site = siteOf(c);
  if (!site || site === seller.storefront_url || (seller.storefront_url && c.context.mode === "preview" && c.context.environmentId !== "test")) return;
  await c.backend.put(`${SELLERS}/${seller.id}`, { storefront_url: site }).catch((err) => console.error(err));
}

// Where the visitor stands: a guest, someone who can apply, an applicant, or a seller
async function me(c: Call) {
  const id = c.context.accountId ?? null;
  const [store, account, seller, applied] = await Promise.all([
    storeOf(c.backend),
    id ? c.backend.get(`/accounts/${id}`, { fields: "id,name,first_name,email,phone" }) : null,
    sellerOfAccount(c.backend, id),
    id ? c.backend.get(APPLICATIONS, { where: { account_id: id }, sort: "date_created desc", limit: 1, fields: "status,shop_name,date_created,decline_reason" }).then(resultsOf) : [],
  ]);
  const last = applied[0];
  if (seller) await keepSite(c, seller);
  return {
    // approved, and the seller is being made this very moment: shown as under review for the second it takes
    state: !id ? "guest" : seller ? "seller" : last?.status === "new" || last?.status === "approved" ? "review" : last?.status === "declined" ? "declined" : "apply",
    store, sell: sellInfo(c.settings, store.currency), carriers: CARRIER_LIST, now: new Date(c.now).toISOString(),
    account: isObj(account) ? { name: account.name ?? "", first_name: account.first_name ?? "", email: account.email ?? "", phone: account.phone ?? "" } : null,
    application: last ? { shop_name: last.shop_name, email: last.email, date: last.date_created, reason: last.status === "declined" ? last.decline_reason ?? null : null } : null,
    seller: seller ? await profileFor(c, seller) : null,
    // whether what they send in is looked at before it's on sale
    review: seller ? await needsReview(c.backend, c.settings, seller) : null,
  };
}

const page = (c: Call) => Number(c.query.get("page")) || 1;
const found = <T>(v: T | null): T => v ?? fail("This isn’t here any more, or isn’t yours.", 404);

const READS: Record<string, Work> = {
  home: (c, s) => homeView(c.backend, c.settings, s, c.now),
  orders: (c, s) => listOrders(c.backend, s, { tab: c.query.get("tab"), search: c.query.get("search"), page: page(c) }, c.now),
  "orders/:id": async (c, s) => found(await orderDetail(c.backend, s, c.id, c.now)),
  listings: (c, s) => listListings(c.backend, s, { tab: c.query.get("tab"), search: c.query.get("search"), page: page(c) }),
  departments: async (c) => ({ results: await departments(c.backend) }),
  "listings/:id": async (c, s) => found(await editDetail(c.backend, s, c.id)),
  payments: (c, s) => paymentsView(c.backend, s, { tab: c.query.get("tab"), page: page(c) }, c.now),
  "payments.csv": async (c, s) => {
    const day = (name: string, or: number) => {
      const v = c.query.get(name) ?? "";
      const at = /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T00:00:00Z`) : NaN;
      return Number.isNaN(at) ? or : at; // no such day either
    };
    const text = await paymentsCsv(c.backend, s, day("from", c.now - 365 * DAY_MS), day("to", c.now) + DAY_MS);
    if (text === null) return fail("That’s more than 10,000 orders. Choose a shorter time.", 400);
    return new Response(text, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="payments.csv"', "Cache-Control": "private, no-store" } });
  },
};

const WRITES: Record<string, Work> = {
  "orders/:id/ship": (c, s) => shipOrder(c.backend, s, c.id, c.body),
  "orders/:id/cancel": (c, s) => cancelItems(c.backend, s, c.id, c.body),
  listings: async (c, s) => saveListing(c.backend, c.settings, s, null, c.body, (await storeOf(c.backend)).currency, c.now),
  "listings/:id": async (c, s) => saveListing(c.backend, c.settings, s, c.id, c.body, (await storeOf(c.backend)).currency, c.now),
  "listings/:id/quick": async (c, s) => quickEdit(c.backend, s, c.id, c.body, (await storeOf(c.backend)).currency),
  "listings/:id/action": (c, s) => listingAction(c.backend, c.settings, s, c.id, String(c.body.action), c.now),
  // a few rows at a time: the seller area sends the file in pieces and shows how far it is
  import: async (c, s) => {
    const rows = (Array.isArray(c.body.rows) ? c.body.rows : []).filter(isObj).slice(0, 5);
    const [store, all] = await Promise.all([storeOf(c.backend), departments(c.backend)]);
    const results = [];
    for (const row of rows) {
      // one that fails doesn't take the others with it: they'd be sent again
      results.push(await importRow(c.backend, c.settings, s, row, store.currency, all, c.now).catch((err) => {
        console.error(err);
        return { errors: { [FORM]: "Something went wrong with this row. Look for it in your listings before you import it again." } };
      }));
    }
    return { results };
  },
  profile: async (c, s) => {
    const { data, errors } = profileOf(c.body);
    if (!data) return { errors };
    // shoppers know a shop by its name alone. A shop that shares one already can still save the rest of its page.
    if (data.name && data.name !== s.name && (await nameTaken(c.backend, data.name, String(s.id)))) return { errors: { name: NAME_TAKEN } };
    // the old address hears of the change (the seller-email-changed email)
    if (data.email && data.email !== s.email) data.previous_email = s.email;
    for (const k of ["logo", "banner"] as const) {
      const id = data[k]?.id;
      if (id && !(await usableFiles(c.backend, String(s.id), [id], [String(s[k]?.id ?? "")])).has(id)) return { errors: { [k]: "Add the picture again." } };
    }
    return { seller: await profileFor(c, await c.backend.put(`${SELLERS}/${s.id}`, data)) };
  },
  away: async (c, s) => {
    const { data, errors } = awayOf(c.body, c.now);
    if (!data) return { errors };
    try {
      return await withSeller(c.backend, String(s.id), async (shop) => {
        if (shop?.status !== "active" && shop?.status !== "away") return { errors: { [FORM]: "Your shop isn’t open yet." } };
        return { seller: await profileFor(c, await c.backend.put(`${SELLERS}/${s.id}`, data)) };
      });
    } catch (err) {
      if (err instanceof Busy) return { errors: { [FORM]: "Another change to your shop is being saved. Try again in a moment." } };
      throw err;
    }
  },
  stripe: async (c, s) => {
    const stripe = stripeOf(c);
    return stripe ? startOnboarding(c.backend, stripe, s, c.body, c.now) : NO_STRIPE;
  },
  "stripe/dashboard": async (c, s) => {
    const stripe = stripeOf(c);
    return stripe ? dashboardLink(stripe, s) : NO_STRIPE;
  },
  // back from Stripe, before its webhook arrives
  "stripe/refresh": async (c, s) => {
    const stripe = stripeOf(c);
    return stripe ? { seller: await profileFor(c, await refreshAccount(c.backend, stripe, s, c.now)) } : NO_STRIPE;
  },
};
// what a suspended shop can't do; its orders still have to be sent. A closed one can still finish with Stripe, to be paid what
// it's owed.
const OPEN_ONLY = new Set(["listings", "listings/:id", "listings/:id/quick", "listings/:id/action", "import", "stripe"]);

const RECORD = /^[0-9a-f]{24}$/i;

export function sellerRoute(request: Request): Promise<Response> {
  return handle(async () => {
    const context = await storefrontContext(request);
    const url = new URL(request.url);
    const parts = url.pathname.split("/seller/")[1]?.split("/").filter(Boolean) ?? [];
    const path = parts.map((p) => (RECORD.test(p) ? ":id" : p)).join("/");
    const backend = backendOf(context);
    const now = Date.now();
    const who = context.accountId ?? context.clientIp ?? "anonymous";
    const write = request.method === "POST";
    const call: Call = { backend, context, request, query: url.searchParams, body: {}, id: parts.find((p) => RECORD.test(p)) ?? "", settings: readSettings(await backend.settings()), now };

    if (!write && path === "me") return json(await me(call));
    if (write && path === "apply") {
      limit(`apply:${context.clientIp ?? who}`, 5, now);
      return json(await submitApplication(backend, call.settings, context.accountId, await readJson(request), now, siteOf(call)));
    }
    // own entries only: a plain lookup would find JavaScript's own functions (`constructor`), which answer with the call
    // itself, the store's keys included
    const table = write ? WRITES : READS;
    const work = Object.prototype.hasOwnProperty.call(table, path) ? table[path] : undefined;
    if (!work && !(write && path === "image")) fail("Unknown address", 404);
    if (write) limit(`write:${who}`, path === "image" ? 60 : 120, now);

    // before the seller is read: a request can hold its body back for as long as it likes, and be answered as it stood before
    // the store closed the shop
    if (write && path !== "image") call.body = await readJson(request, 200_000);
    const seller = await sellerOfAccount(backend, context.accountId);
    if (!seller) fail(context.accountId ? "You don’t have a shop here." : "Sign in to open your shop.", context.accountId ? 403 : 401);
    if (write && seller.status === "suspended" && (OPEN_ONLY.has(path) || path === "image")) return json({ errors: { [FORM]: "Your shop is closed. Please talk to the store first." } });

    if (path === "image") {
      // the picture's own bytes. A type like image/jpeg can't be sent from another site without the browser asking first.
      if (!/^image\/(jpeg|png|webp|gif|avif)$/.test((request.headers.get("content-type") ?? "").toLowerCase())) fail("Send a JPEG, PNG, WebP or GIF picture.", 415);
      const bytes = new Uint8Array(await request.arrayBuffer());
      if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) fail("That picture is too large.", 413);
      if (!imageType(bytes)) fail(NOT_A_PICTURE, 415);
      const size = (name: string) => Math.min(20_000, Math.max(0, Math.floor(Number(url.searchParams.get(name))) || 0)) || undefined;
      return json({ file: file(await uploadImage(backend, String(seller.id), bytes, { width: size("w"), height: size("h") })) });
    }
    const result = await work!(call, seller);
    return result instanceof Response ? result : json(result);
  });
}
