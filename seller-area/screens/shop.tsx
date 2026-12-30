import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { FORM, send, stale } from '../lib/api';
import { day, theStore } from '../lib/format';
import { useGuard } from '../lib/router';
import type { Errors, Picture, Seller } from '../types';
import { Bones, Button, Confirm, cx, Dialog, Field, FormError, Input, showFirstError, Textarea, useSay } from '../ui/kit';
import { OnePhoto } from '../ui/photos';
import { Title, useArea } from '../app';

interface Form { name: string; email: string; contact_name: string; phone: string; specialty: string; about: string; ships_from: string; handling_days: string; shipping_policy: string; returns_policy: string; logo: Picture | null; banner: Picture | null }
const formOf = (s: Seller): Form => ({ name: s.name, email: s.email, contact_name: s.contact_name, phone: s.phone, specialty: s.specialty, about: s.about, ships_from: s.ships_from, handling_days: String(s.handling_days ?? s.default_handling_days), shipping_policy: s.shipping_policy, returns_policy: s.returns_policy, logo: s.logo, banner: s.banner });
const differ = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).filter((k) => (k === 'logo' || k === 'banner' ? a[k]?.id !== b[k]?.id : a[k] !== b[k]));
const part = (v: Form, keys: (keyof Form)[]) => Object.fromEntries(keys.map((k) => [k, v[k]])) as Partial<Form>;

export function Shop() {
  const { me } = useArea();
  return me.kept ? <><Title>Shop page</Title><Bones rows={7} tall /></> : <Page />;
}

function Page() {
  const { me, seller, setSeller, href } = useArea();
  const say = useSay();
  const [was, setWas] = useState(() => formOf(seller));
  const [v, setV] = useState(was);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const [away, setAway] = useState(false);
  const [sending, setSending] = useState(0); // pictures on their way
  const [leaving, setLeaving] = useState<((yes: boolean) => void) | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const dirty = sending > 0 || differ(was, v).length > 0;
  const leave = useCallback(() => new Promise<boolean>((done) => setLeaving(() => (yes: boolean) => { setLeaving(null); done(yes); })), []);
  useGuard(dirty ? leave : null);
  // changed meanwhile, by the store or in another tab: what isn't touched here follows
  useEffect(() => {
    const next = formOf(seller);
    setV({ ...next, ...part(v, differ(was, v)) });
    setWas(next);
  }, [seller]);
  const on = <K extends keyof Form>(k: K) => (value: Form[K]) => { setV((s) => ({ ...s, [k]: value })); setErrors(({ [k]: _, ...rest }) => rest); };
  const onBusy = (on: boolean) => setSending((n) => n + (on ? 1 : -1));
  const save = async (e?: Event) => {
    e?.preventDefault();
    if (busy || sending) return;
    setBusy(true);
    const sent = v;
    const r = await send<{ seller: Seller }>('profile', part(sent, differ(was, sent)));
    setBusy(false);
    if (r.errors) { setErrors(r.errors); return showFirstError(form.current); }
    // what was typed while it was saved isn't saved yet, and stays
    setWas(sent);
    setSeller(r.seller);
    stale('home');
    say('Your shop page is updated.');
  };
  useEffect(() => {
    const keys = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty) void save(); } };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });
  const open = seller.status === 'active' || seller.status === 'away';
  return (
    <form ref={form} class="editor" noValidate onSubmit={save}>
      <Title side={<>{seller.status === 'active' ? <Button icon="away" onClick={() => setAway(true)}>Go away</Button> : null}{open && seller.slug ? <Button icon="out" href={href(`/categories/${seller.slug}`)} target="_blank">See your page</Button> : null}</>}>Shop page</Title>
      <section class="block"><header><h2>What shoppers see</h2></header>
        <OnePhoto wide label="Banner" hint="Wide pictures work best, like your workshop or your work." picture={v.banner} onPicture={on('banner')} onBusy={onBusy} error={errors.banner} />
        <div class="logoname"><OnePhoto label="Logo" hint="Square, at least 200 pixels." picture={v.logo} onPicture={on('logo')} onBusy={onBusy} error={errors.logo} />
          <div class="stack"><Field label="Shop name" error={errors.name} hint="Your page keeps its address if you change this.">{(a) => <Input {...a} value={v.name} onValue={on('name')} maxLength={80} />}</Field>
            <Field label="Ships from" optional>{(a) => <Input {...a} value={v.ships_from} onValue={on('ships_from')} maxLength={120} placeholder="Rockland, Maine" />}</Field></div></div>
        <Field label="What you sell" optional hint="A few words. The store shows them beside your name.">{(a) => <Input {...a} value={v.specialty} onValue={on('specialty')} maxLength={60} placeholder="Coats and tailoring" />}</Field>
        <Field label="Your story" optional hint="Who you are, what you make and how. A few short paragraphs.">{(a) => <Textarea {...a} rows={5} value={v.about} onValue={on('about')} maxLength={4000} />}</Field>
      </section>
      <section class="block"><header><h2>Shipping and returns</h2></header>
        <Field label="Days to get an order out" error={errors.handling_days} hint="Orders show a ship-by date worked out from this. Shoppers see it before they buy." class="short">{(a) => <Input {...a} value={v.handling_days} onValue={on('handling_days')} inputMode="numeric" suffix="days" />}</Field>
        <Field label="How you ship" optional>{(a) => <Textarea {...a} rows={3} value={v.shipping_policy} onValue={on('shipping_policy')} maxLength={3000} placeholder="Orders leave within two days, tracked." />}</Field>
        <Field label="Returns" optional hint="Also printed on your packing slips.">{(a) => <Textarea {...a} rows={3} value={v.returns_policy} onValue={on('returns_policy')} maxLength={3000} placeholder="Thirty days, unused. We pay return shipping if we got it wrong." />}</Field>
      </section>
      <section class="block"><header><h2>Only for you and {theStore(me)}</h2></header>
        <div class="two"><Field label="Contact name" error={errors.contact_name}>{(a) => <Input {...a} value={v.contact_name} onValue={on('contact_name')} autoComplete="name" />}</Field><Field label="Phone" optional error={errors.phone}>{(a) => <Input {...a} type="tel" value={v.phone} onValue={on('phone')} autoComplete="tel" />}</Field></div>
        <Field label="Email for orders and messages" error={errors.email} hint="Shoppers’ questions come here too. They don’t see the address until you answer.">{(a) => <Input {...a} type="email" value={v.email} onValue={on('email')} autoComplete="email" />}</Field>
      </section>
      <div class={cx('savebar', dirty && 'on')}><p role="status">{errors[FORM] ? <span class="err">{errors[FORM]}</span> : sending ? 'Adding your picture…' : dirty ? 'Not saved yet' : 'All saved'}</p><div class="btns">{dirty ? <Button disabled={busy || sending > 0} onClick={() => { setV(was); setErrors({}); }}>Undo changes</Button> : null}<Button kind="main" type="submit" busy={busy} disabled={!dirty || sending > 0}>Save</Button></div></div>
      {leaving ? <Confirm ask={{ title: 'Leave without saving?', text: 'What you changed here will be lost.', yes: 'Leave', no: 'Keep editing', danger: true }} onAnswer={leaving} /> : null}
      {away ? <GoAway onClose={() => setAway(false)} /> : null}
    </form>
  );
}

function GoAway({ onClose }: { onClose: () => void }) {
  const { setSeller } = useArea();
  const say = useSay();
  const iso = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const [until, setUntil] = useState(iso(7));
  const [message, setMessage] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const save = async () => {
    setBusy(true);
    const back = new Date(`${until}T00:00:00`); // when that day starts here
    const r = await send<{ seller: Seller }>('away', { away: true, until: Number.isNaN(+back) ? '' : back.toISOString(), message });
    setBusy(false);
    if (r.errors) { setErrors(r.errors); return showFirstError(form.current); }
    setSeller(r.seller);
    stale('listings', 'home');
    onClose();
    say(`You’re away until ${day(r.seller.away_until)}.`);
  };
  return (
    <Dialog title="Going away?" onClose={onClose} busy={busy} foot={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button kind="main" busy={busy} onClick={save}>Take my listings off sale</Button></>}>
      <div ref={form} class="stack"><p class="prose">Your listings come off sale now and go back on by themselves the day you return. Orders you already have still need to be sent.</p>
      <Field label="Back on" error={errors.until}>{(a) => <Input {...a} type="date" value={until} min={iso(1)} max={iso(365)} onValue={(v) => { setUntil(v); setErrors({}); }} />}</Field>
      <Field label="Note for shoppers" optional hint="Shown on your page.">{(a) => <Input {...a} value={message} onValue={setMessage} maxLength={300} placeholder="At the boat show. Back soon." />}</Field>
      <FormError errors={errors[FORM] ? { [FORM]: errors[FORM]! } : {}} /></div>
    </Dialog>
  );
}
