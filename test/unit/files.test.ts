import { afterEach, describe, expect, it, vi } from 'vitest';
import { base64Of, fileOf, imageType, uploadFrom, uploadImage, usableFiles } from '../../functions/lib/files';
import { functionsApi } from '../../functions/lib/write';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const id = (c: string) => c.repeat(24);
const [A, B] = [id('a'), id('b')];
const FILES = ':files';
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const JPEG = bytes('\xff\xd8\xff\xe0\x00\x10JFIF photo');
const PICTURES = { jpg: JPEG, png: bytes('\x89PNG\r\n\x1a\n....'), webp: bytes('RIFF\x10\x00\x00\x00WEBPVP8 '), avif: bytes('\x00\x00\x00\x1cftypavif....'), gif: bytes('GIF89a....') };

function setup(files: object[] = []) {
  const fake = fakeSwell({ db: { [FILES]: files } });
  return { fake, swell: functionsApi(fake.swell), files: () => fake.db[FILES]! };
}
// what the web answers to the next download
const web = (answer: (url: string) => Response | Promise<Response>) => vi.mocked(fetch).mockImplementation(async (input) => answer(String(input)));

describe('a picture a seller uploads', () => {
  it('is kept as what it is, marked as theirs', async () => {
    for (const [ext, picture] of Object.entries(PICTURES)) {
      const t = setup();
      const made = await uploadImage(t.swell, A, picture, { width: 800, height: 600 });
      expect(made).toEqual({ id: t.files()[0]!.id, url: expect.stringMatching(new RegExp(`photo\\.${ext}$`)), width: 800, height: 600 });
      expect(t.files()).toMatchObject([{ content_type: `image/${ext === 'jpg' ? 'jpeg' : ext}`, seller_desk_seller_id: A }]);
      expect(atob(t.fake.writes('/:files')[0]!.data.data.$base64)).toBe(String.fromCharCode(...picture));
      expect([...await usableFiles(t.swell, A, [made.id])]).toEqual([made.id]);
    }
  });
  it('arrives whole when it’s large', () => {
    const large = Uint8Array.from({ length: 100_001 }, (_, i) => i % 251);
    expect(Uint8Array.from(atob(base64Of(large)), (c) => c.charCodeAt(0))).toEqual(large);
  });
  it('is refused when it isn’t one, whatever it’s called', async () => {
    for (const not of ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', '<!doctype html><script>', '%PDF-1.7', 'RIFF\x10\x00\x00\x00WAVEfmt ', '\x00\x00\x00\x18ftypheic', '\xff\xd8', '']) {
      const t = setup();
      expect(imageType(bytes(not))).toBeNull();
      await expect(uploadImage(t.swell, A, bytes(not))).rejects.toThrow(/isn’t a picture/);
      expect(t.files()).toHaveLength(0);
    }
  });
  it('goes without a size rather than with a wrong one', async () => {
    for (const size of [{}, { width: 800 }, { width: 0, height: 600 }, { width: 800, height: -1 }, { width: 1.5, height: 600 }, { width: 800, height: 1e9 }, { width: '800', height: '600' } as never]) {
      expect(await uploadImage(setup().swell, A, JPEG, size)).toMatchObject({ width: null, height: null });
    }
  });
});

describe('a picture an import names by its address', () => {
  it('is fetched and becomes the seller’s own', async () => {
    const t = setup();
    web((url) => (url === 'https://old-shop.example/lamp%20one.jpg' ? new Response(JPEG) : new Response(null, { status: 404 })));
    expect(await uploadFrom(t.swell, A, 'https://old-shop.example/lamp one.jpg')).toMatchObject({ url: expect.stringMatching(/photo\.jpg$/) });
    expect(t.files()).toMatchObject([{ seller_desk_seller_id: A, content_type: 'image/jpeg' }]);
  });
  it('is only asked for over a safe address', async () => {
    const t = setup();
    web(() => new Response(JPEG));
    for (const [address, why] of [['lamp.jpg', /isn’t a web address/], ['', /isn’t a web address/], ['http://old-shop.example/lamp.jpg', /https:\/\//], ['file:///etc/passwd', /https:\/\//], ['data:image/png;base64,AAAA', /https:\/\//]] as const) await expect(uploadFrom(t.swell, A, address)).rejects.toThrow(why);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('says what went wrong with one it can’t use', async () => {
    const t = setup();
    const from = () => uploadFrom(t.swell, A, 'https://old-shop.example/lamp.jpg');
    web(() => { throw new TypeError('fetch failed'); });
    await expect(from()).rejects.toThrow('The picture couldn’t be downloaded.');
    web(() => new Response('Not here', { status: 404 }));
    await expect(from()).rejects.toThrow('The picture couldn’t be downloaded.');
    web(() => new Response('<html>Please sign in</html>', { headers: { 'content-type': 'image/jpeg' } }));
    await expect(from()).rejects.toThrow(/isn’t a picture/);
    web(() => new Response(JPEG, { headers: { 'content-length': '6000001' } }));
    await expect(from()).rejects.toThrow(/larger than 6 MB/);
    // a server that doesn't say how large it is
    const large = new Uint8Array(6_000_001);
    large.set(JPEG);
    web(() => new Response(new ReadableStream({ start(c) { c.enqueue(large); c.close(); } })));
    await expect(from()).rejects.toThrow(/larger than 6 MB/);
    expect(t.files()).toHaveLength(0);
  });
  it('says the same when the download stops halfway', async () => {
    const t = setup();
    web(() => new Response(new ReadableStream({ start(c) { c.enqueue(JPEG); c.error(new DOMException('The operation was aborted due to timeout', 'TimeoutError')); } })));
    await expect(uploadFrom(t.swell, A, 'https://old-shop.example/lamp.jpg')).rejects.toThrow('The picture couldn’t be downloaded.');
  });
  it('stops reading one that goes on past its limit', async () => {
    const t = setup();
    let sent = 0;
    web(() => new Response(new ReadableStream({ pull(c) { if (sent >= 50) c.close(); else { sent++; c.enqueue(new Uint8Array(1_000_000)); } } })));
    await expect(uploadFrom(t.swell, A, 'https://old-shop.example/huge.jpg')).rejects.toThrow(/larger than 6 MB/);
    expect(sent).toBeLessThan(10);
  });
});

describe('the pictures a seller may use', () => {
  const file = (n: string, seller?: string) => ({ id: id(n), url: `https://cdn/${n}.jpg`, ...(seller ? { seller_desk_seller_id: seller } : {}) });
  it('are their own uploads, and those already on what they’re editing', async () => {
    const t = setup([file('1', A), file('2', B), file('3'), file('4', B)]);
    expect([...await usableFiles(t.swell, A, [id('1'), id('2'), id('3'), id('4'), id('5'), '../files', id('1')], [id('4')])].sort()).toEqual([id('1'), id('4')]);
  });
  it('need no look when they’re all there already', async () => {
    const t = setup([file('1', B)]);
    expect((await usableFiles(t.swell, A, [id('1')], [id('1')])).has(id('1'))).toBe(true);
    expect(t.fake.calls).toHaveLength(0);
  });
  it('are read the same on a product and on their own', () => {
    const shown = { id: id('1'), url: 'https://cdn/1.jpg', width: null, height: null };
    expect(fileOf({ id: 'image', file: file('1') })).toEqual(shown);
    expect(fileOf(file('1'))).toEqual(shown);
    for (const none of [null, undefined, 'x', {}, { file: null }, { file: { id: id('1') } }]) expect(fileOf(none)).toBeNull();
  });
});
