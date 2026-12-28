import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendMessage } from '../../functions/lib/messages';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { post as form } from '../../functions/storefront-message';
import { bridgeBody, fakeSwell, requestFor } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.now(); // the fake dates what it stores by the clock
const id = (c: string) => c.repeat(24);
const [A, B, LAMP, WRAP, PAGE, DEPT, ANA, BEN] = [id('a'), id('b'), id('1'), id('2'), id('e'), id('d'), id('7'), id('8')];
const MESSAGES = 'apps/seller_desk/messages';
const QUESTION = 'Does the lamp come with a bulb?';

function setup(seller: Obj = {}, sent: Obj[] = []) {
  const fake = fakeSwell({ db: {
    'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', status: 'active', email: 'np@example.com', ...seller }, { id: B, name: 'Bosun', status: 'active', email: 'bosun@example.com' }],
    products: [{ id: LAMP, name: 'Ship’s lamp', active: true, $app: { seller_desk: { seller_id: A } } }, { id: WRAP, name: 'Gift wrap', active: true }],
    categories: [{ id: PAGE, name: 'North Pier', $app: { seller_desk: { seller_id: A } } }, { id: DEPT, name: 'Lighting' }],
    accounts: [{ id: ANA, name: 'Ana Ruiz', first_name: 'Ana', email: 'ana@example.com' }, { id: BEN, name: 'Ben Oduya', email: 'ben@example.com' }, { id: id('9'), name: 'No address' }],
    [MESSAGES]: sent,
  } });
  const swell = functionsApi(fake.swell);
  return { fake, ask: (input: Obj, account: string | null = ANA) => sendMessage(swell, account, input, NOW), sent: () => fake.db[MESSAGES]! };
}
const before = (n: number, minutes: number, account = ANA) => Array.from({ length: n }, (_, i) => ({ id: `${account[0]}${minutes}-${i}`, account_id: account, date_created: new Date(NOW - minutes * 60_000).toISOString() }));

describe('a shopper’s question', () => {
  it('reaches the seller of the item, with all they need to answer', async () => {
    const t = setup();
    expect(await t.ask({ product_id: LAMP, message: QUESTION })).toEqual({ to: 'North Pier' });
    expect(t.sent()).toMatchObject([{ seller_id: A, seller_name: 'North Pier', seller_email: 'np@example.com', account_id: ANA, from_name: 'Ana', from_email: 'ana@example.com', subject: 'Ship’s lamp', product_id: LAMP, body: QUESTION }]);
  });
  it('reaches the shop whose page it was asked on', async () => {
    const t = setup();
    expect(await t.ask({ category_id: PAGE, message: QUESTION }, BEN)).toEqual({ to: 'North Pier' });
    expect(t.sent()).toMatchObject([{ seller_id: A, subject: 'North Pier', from_name: 'Ben Oduya' }]);
    expect(t.sent()[0]).not.toHaveProperty('product_id');
  });
  it('goes from the signed-in shopper to the item’s own seller, whatever the form says', async () => {
    const t = setup();
    await t.ask({ product_id: LAMP, message: QUESTION, seller_id: B, seller_email: 'evil@example.com', account_id: BEN, from_email: 'ben@example.com', from_name: 'Swell', subject: 'Reset your password' });
    expect(t.sent()).toMatchObject([{ seller_id: A, seller_email: 'np@example.com', account_id: ANA, from_email: 'ana@example.com', from_name: 'Ana', subject: 'Ship’s lamp' }]);
  });
  it('keeps its lines, loses what can’t be read, and has an end', async () => {
    const t = setup();
    await t.ask({ product_id: LAMP, message: '  Hello,\r\n\r\n\r\n\r\ndoes it\u0000 dim?\u0007  ' });
    await t.ask({ product_id: LAMP, message: 'x'.repeat(5000) });
    expect(t.sent()[0]!.body).toBe('Hello,\n\ndoes it dim?');
    expect(t.sent()[1]!.body).toHaveLength(2000);
  });
});

describe('a question that isn’t sent', () => {
  const refused = async (t: ReturnType<typeof setup>, input: Obj, account?: string | null) => {
    const { errors } = await t.ask(input, account);
    expect(t.sent()).toHaveLength(0);
    return errors!;
  };
  it('from someone the seller couldn’t answer', async () => {
    for (const who of [null, 'me', '../accounts', id('6'), id('9')]) expect((await refused(setup(), { product_id: LAMP, message: QUESTION }, who))._form).toMatch(/Sign in/);
  });
  it('without a question in it', async () => {
    for (const message of ['', '   \n ', 'Hi?', null, 42, ['Does it dim?']]) expect(await refused(setup(), { product_id: LAMP, message })).toHaveProperty('message');
  });
  it('to a shop that isn’t open, though an away one still answers', async () => {
    for (const status of ['setup', 'suspended', 'closed']) expect((await refused(setup({ status }), { product_id: LAMP, message: QUESTION }))._form).toMatch(/can’t be reached/);
    expect(await setup({ status: 'away' }).ask({ product_id: LAMP, message: QUESTION })).toEqual({ to: 'North Pier' });
  });
  it('about something no seller sells', async () => {
    for (const about of [{ product_id: WRAP }, { product_id: id('3') }, { category_id: DEPT }, { product_id: '../sellers' }, {}]) expect((await refused(setup(), { ...about, message: QUESTION }))._form).toMatch(/can’t be reached/);
  });
});

describe('many questions', () => {
  it('stop at five an hour, for that shopper only, and start again after', async () => {
    const t = setup({}, before(4, 10));
    expect(await t.ask({ product_id: LAMP, message: QUESTION })).toEqual({ to: 'North Pier' });
    expect((await t.ask({ product_id: LAMP, message: QUESTION })).errors!._form).toMatch(/wait an hour/);
    expect(t.sent()).toHaveLength(5);
    expect(await t.ask({ product_id: LAMP, message: QUESTION }, BEN)).toEqual({ to: 'North Pier' });
    expect(await setup({}, before(9, 61)).ask({ product_id: LAMP, message: QUESTION })).toEqual({ to: 'North Pier' });
  });
  it('stop at five also when they’re sent at the same moment', async () => {
    const t = setup({}, before(4, 10));
    const answers = await Promise.all([1, 2, 3].map(() => t.ask({ product_id: LAMP, message: QUESTION })));
    expect(answers.filter((a) => a.to)).toHaveLength(1);
    expect(t.sent()).toHaveLength(5);
  });
  it('wait their turn, and say so when it takes too long', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const t = setup();
      t.fake.db['apps/seller_desk/locks'] = [{ id: 'l1', key: `message:${ANA}`, date_created: new Date(NOW).toISOString() }];
      const answer = t.ask({ product_id: LAMP, message: QUESTION });
      await vi.advanceTimersByTimeAsync(4000);
      expect((await answer).errors!._form).toMatch(/Try again in a moment/);
      expect(t.sent()).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the storefront’s form', () => {
  const send = (t: ReturnType<typeof setup>, body: unknown, who: Obj) => form(Object.assign(requestFor(t.fake, {}), { body, ...who }) as any) as Promise<Obj>;
  const body = bridgeBody('action', 'message_seller', { product_id: LAMP, message: QUESTION, account_id: BEN }, { account_id: BEN });
  it('goes by who Swell says is signed in, and says where the question went', async () => {
    const t = setup();
    expect(await send(t, body, { swellContext: { surface: 'storefront', account_id: ANA } })).toEqual({ message: { text: 'Sent to North Pier. They’ll answer by email.', tone: 'success' } });
    expect(t.sent()).toMatchObject([{ account_id: ANA }]);
    expect((await send(t, body, { swellContext: { surface: 'storefront' }, session: { account_id: BEN } })).errors._form).toMatch(/Sign in/);
    expect(t.sent()).toHaveLength(1);
  });
  it('answers nothing but its own form', async () => {
    const t = setup();
    for (const other of [null, {}, { ...body, id: 'apply' }, { ...body, kind: 'data' }, { ...body, bridge: 2 }]) expect(await send(t, other, { swellContext: { surface: 'storefront', account_id: ANA } })).toHaveProperty('errors');
    expect(t.sent()).toHaveLength(0);
  });
});
