// The app's settings, typed, with their defaults. An unsaved setting reads as its default.
import type { SplitRules } from './split';
import { isNum, isObj, type Obj } from './util';

export interface AppSettings {
  stripe: { key: string; pay_when: 'shipped' | 'paid'; hold_days: number; require_ready: boolean; disputes_by: 'seller' | 'store' };
  rules: SplitRules;
  default_rate: number;
  sellers: {
    applications: boolean;
    auto_approve: boolean;
    terms_url: string;
    listing_review: 'all' | 'new' | 'none';
    trusted_after: number;
    handling_days: number;
    support_email: string;
  };
}

const text = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
const within = (v: unknown, fallback: number, min: number, max: number) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return isNum(n) && n >= min && n <= max ? n : fallback;
};
const whole = (v: unknown, fallback: number, min: number, max: number) => Math.floor(within(v, fallback, min, max));

export function readSettings(raw: unknown): AppSettings {
  const all: Obj = isObj(raw) ? raw : {};
  const s: Obj = isObj(all.stripe) ? all.stripe : {};
  const c: Obj = isObj(all.commission) ? all.commission : {};
  const p: Obj = isObj(all.sellers) ? all.sellers : {};
  return {
    stripe: {
      key: text(s.stripe_key),
      pay_when: pick(s.pay_when, ['shipped', 'paid'], 'shipped'),
      hold_days: whole(s.hold_days, 7, 0, 180),
      require_ready: s.require_ready !== false,
      disputes_by: pick(s.disputes_by, ['seller', 'store'], 'seller'),
    },
    rules: {
      fixed_fee: within(c.fixed_fee, 0, 0, 1_000_000),
      commission_refunded: c.commission_refunded !== false,
      tax_to: pick(c.tax_to, ['store', 'seller'], 'store'),
      shipping_to: pick(c.shipping_to, ['seller', 'store'], 'seller'),
      discounts_by: pick(c.discounts_by, ['store', 'seller'], 'store'),
    },
    default_rate: within(c.default_rate, 10, 0, 100),
    sellers: {
      applications: p.applications !== false,
      auto_approve: p.auto_approve === true,
      terms_url: /^\/(?![/\\])/.test(text(p.terms_url)) || /^https:\/\//.test(text(p.terms_url)) ? text(p.terms_url) : '',
      listing_review: pick(p.listing_review, ['all', 'new', 'none'], 'all'),
      trusted_after: whole(p.trusted_after, 5, 1, 1000),
      handling_days: whole(p.handling_days, 3, 0, 60),
      support_email: /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(text(p.support_email)) ? text(p.support_email) : '',
    },
  };
}

// A test key in the test environment and a live key in live: anything else would pay real people from test orders
export function keyProblem(key: string, environment: string | null | undefined): string | null {
  if (!key) return 'Add your Stripe key first.';
  const m = /^(sk|rk)_(test|live)_[A-Za-z0-9_]{8,}$/.exec(key);
  if (!m) return 'This isn’t a Stripe secret or restricted key. It should start with rk_ or sk_.';
  if (environment === 'test' && m[2] !== 'test') return 'This is a live Stripe key. Use a test key in your test environment.';
  if (environment !== 'test' && m[2] !== 'live') return 'This is a test Stripe key. Use a live key in your live environment.';
  return null;
}
