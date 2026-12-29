// Before someone has a shop: what selling here costs, the application, and where it stands
import { useEffect, useRef, useState } from 'preact/hooks';
import { send, stale } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import { countryName, day, money, percent, TheStore, sellOn } from '../lib/format';
import type { Errors, Me } from '../types';
import { Button, Check, Field, FormError, Input, Select, showFirstError, Textarea } from '../ui/kit';
import { Title } from '../app';

const Terms = ({ me }: { me: Me }) => {
  const { sell } = me;
  return (
    <dl class="terms">
      <div><dt>{percent(sell.commission)}{sell.fixed_fee > 0 ? ` + ${money(sell.fixed_fee, sell.currency)}` : ''}</dt><dd>{sell.fixed_fee > 0 ? 'Commission on what sells, and a fee for each order. Listing is free.' : 'Commission on what sells. Listing is free.'}</dd></div>
      <div><dt>{sell.hold_days ? `${sell.hold_days} ${sell.hold_days === 1 ? 'day' : 'days'}` : 'Right away'}</dt><dd>{sell.pay_when === 'paid' ? 'From payment until your share is on its way to your bank.' : 'From shipping until your share is on its way to your bank.'}</dd></div>
      <div><dt>{sell.review ? 'Reviewed' : 'Instant'}</dt><dd>{sell.review ? `${TheStore(me)} looks at new listings before they go on sale.` : 'Your listings go on sale as soon as you publish them.'}</dd></div>
    </dl>
  );
};

export function Guest({ me, signIn }: { me: Me | undefined; signIn: (path: string) => void }) {
  if (me && !me.sell.open) return <div class="door"><Title>Seller area</Title><p class="lead">{TheStore(me)} isn’t taking new sellers right now. If you already have a shop, sign in.</p><div class="btns"><Button kind="main" onClick={() => signIn('/account/login')}>Sign in</Button></div></div>;
  return (
    <div class="door">
      <Title>{sellOn(me)}</Title>
      <p class="lead">Open a shop, list what you make, and ship your orders. Shoppers pay the store, and your share goes to your bank.</p>
      <div class="btns"><Button kind="main" onClick={() => signIn('/account/signup')}>Create an account</Button><Button onClick={() => signIn('/account/login')}>Sign in</Button></div>
      {me ? <Terms me={me} /> : null}
    </div>
  );
}

export function Review({ me }: { me: Me }) {
  // left open, it moves on by itself once the store has decided
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') stale('me'); }, 60_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div class="door">
      <Title>We’re reading your application</Title>
      <p class="lead">You applied as <strong>{me.application?.shop_name}</strong>{me.application?.date ? ` on ${day(me.application.date, { long: true })}` : ''}. There’s nothing more to do for now. We’ll email {me.application?.email ? <strong>{me.application.email}</strong> : 'you'} when we’ve decided.</p>
      <ol class="next"><li aria-current="step"><strong>We read it</strong><span>And look at what you sell. This is happening now.</span></li><li><strong>You get an email</strong><span>With a link back to this page.</span></li><li><strong>You set up your shop</strong><span>Payments with Stripe, then your first listing.</span></li></ol>
    </div>
  );
}

export function Declined({ me, done }: { me: Me; done: () => void }) {
  const [again, setAgain] = useState(false);
  if (again) return <Apply me={me} done={done} />;
  return (
    <div class="door">
      <Title>About your application</Title>
      <p class="lead">{TheStore(me)} can’t offer <strong>{me.application?.shop_name}</strong> a shop right now.</p>
      {me.application?.reason ? <blockquote>{me.application.reason}</blockquote> : null}
      {me.sell.open ? <div class="btns"><Button onClick={() => setAgain(true)}>Apply again</Button></div> : null}
    </div>
  );
}

export function Apply({ me, done }: { me: Me; done: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const region = (() => { try { return new Intl.Locale(navigator.language).region ?? ''; } catch { return ''; } })();
  const [v, set] = useState({ shop_name: '', contact_name: me.account?.name ?? '', email: me.account?.email ?? '', phone: me.account?.phone ?? '', website: '', country: COUNTRIES.includes(region) ? region : '', ships_from: '', sells: '', terms: false });
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const on = (k: keyof typeof v) => (value: string | boolean) => { set((s) => ({ ...s, [k]: value })); setErrors(({ [k]: _, ...rest }) => rest); };
  if (!me.sell.open) return <div class="door"><Title>{sellOn(me)}</Title><p class="lead">{TheStore(me)} isn’t taking new sellers right now.</p></div>;
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    const r = await send<{ status: string }>('apply', v);
    setBusy(false);
    if (r.errors) { setErrors(r.errors); showFirstError(form.current); return; }
    done();
    window.scrollTo({ top: Math.max(0, (form.current?.getBoundingClientRect().top ?? 0) + scrollY - 160) });
  };
  const countries = [{ id: '', name: 'Choose a country' }, ...COUNTRIES.map((id) => ({ id, name: countryName(id) })).sort((a, b) => a.name.localeCompare(b.name))];
  return (
    <div class="door wide">
      <Title>{sellOn(me)}</Title>
      <p class="lead">Tell us about your shop. We read every application and answer by email.</p>
      <div class="apply">
        <form ref={form} onSubmit={submit} noValidate>
          <Field label="Shop name" error={errors.shop_name} hint="Shoppers see this. You can change it later.">{(a) => <Input {...a} value={v.shop_name} onValue={on('shop_name')} maxLength={80} autoComplete="organization" />}</Field>
          <Field label="What do you sell?" error={errors.sells} hint="What it is, who makes it, and roughly how many items.">{(a) => <Textarea {...a} value={v.sells} onValue={on('sells')} rows={4} maxLength={2000} />}</Field>
          <Field label="Website or social page" optional error={errors.website}>{(a) => <Input {...a} value={v.website} onValue={on('website')} inputMode="url" autoComplete="url" placeholder="example.com" />}</Field>
          <div class="two">
            <Field label="Country you’re paid in" error={errors.country}>{(a) => <Select {...a} value={v.country} onValue={on('country')} options={countries} />}</Field>
            <Field label="Ships from" optional error={errors.ships_from}>{(a) => <Input {...a} value={v.ships_from} onValue={on('ships_from')} placeholder="City, state" maxLength={120} />}</Field>
          </div>
          <div class="two">
            <Field label="Your name" error={errors.contact_name}>{(a) => <Input {...a} value={v.contact_name} onValue={on('contact_name')} autoComplete="name" />}</Field>
            <Field label="Phone" optional error={errors.phone}>{(a) => <Input {...a} value={v.phone} onValue={on('phone')} type="tel" autoComplete="tel" />}</Field>
          </div>
          <Field label="Email" error={errors.email} hint="For your orders and our answer. Shoppers don’t see it.">{(a) => <Input {...a} value={v.email} onValue={on('email')} type="email" autoComplete="email" />}</Field>
          {me.sell.terms_url ? <div class={errors.terms ? 'field bad' : 'field'}><Check checked={v.terms} onValue={on('terms')} aria-invalid={errors.terms ? true : undefined} aria-describedby={errors.terms ? 'terms-error' : undefined}>I agree to the <a href={me.sell.terms_url} target="_blank" rel="noopener">seller terms</a></Check>{errors.terms ? <p class="err" id="terms-error">{errors.terms}</p> : null}</div> : null}
          <FormError errors={errors} />
          <div class="btns"><Button kind="main" type="submit" busy={busy}>Send application</Button></div>
        </form>
        <aside><Terms me={me} /></aside>
      </div>
    </div>
  );
}
