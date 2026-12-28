// Sellers' pictures. Swell deletes a file when the record that shows it lets go of it, whoever else uses it, so a seller
// may only attach files they uploaded themselves: every upload is marked with its seller.
import type { StoreApi } from './store-api';
import { isObj, isRecordId, resultsOf, type Obj } from './util';

export const MAX_IMAGE_BYTES = 1_000_000; // the app proxy takes 1 MB
const MAX_REMOTE_BYTES = 6_000_000;
export const NOT_A_PICTURE = 'This isn’t a picture we can use. Add a JPG, PNG or WebP.';

// What the bytes are, whatever they claim to be. SVG isn't taken: it can hold scripts.
export function imageType(b: Uint8Array): { type: string; ext: string } | null {
  const at = (i: number, ...v: number[]) => v.every((x, n) => b[i + n] === x);
  const text = (i: number, s: string) => [...s].every((c, n) => b[i + n] === c.charCodeAt(0));
  if (at(0, 0xff, 0xd8, 0xff)) return { type: 'image/jpeg', ext: 'jpg' };
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return { type: 'image/png', ext: 'png' };
  if (text(0, 'RIFF') && text(8, 'WEBP')) return { type: 'image/webp', ext: 'webp' };
  if (text(4, 'ftypavif')) return { type: 'image/avif', ext: 'avif' };
  if (text(0, 'GIF8')) return { type: 'image/gif', ext: 'gif' };
  return null;
}

export function base64Of(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function uploadImage(swell: StoreApi, sellerId: string, bytes: Uint8Array, size: { width?: number; height?: number } = {}): Promise<Obj> {
  const kind = imageType(bytes);
  if (!kind) throw new Error(NOT_A_PICTURE);
  const side = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 20000 ? v : undefined);
  const file = await swell.post('/:files', {
    data: { $base64: base64Of(bytes) }, content_type: kind.type, filename: `photo.${kind.ext}`, seller_desk_seller_id: sellerId,
    ...(side(size.width) && side(size.height) ? { width: size.width, height: size.height } : {}),
  });
  return { id: String(file.id), url: String(file.url), width: file.width ?? null, height: file.height ?? null };
}

// What a server sends, up to the size a picture may have: it needn't say how large it is, and may never end
async function bytesOf(response: Response): Promise<Uint8Array | null> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array<ArrayBuffer>>) {
    size += part.length;
    if (size > MAX_REMOTE_BYTES) return null; // leaving the loop ends the download
    parts.push(part);
  }
  return new Uint8Array(await new Blob(parts).arrayBuffer());
}

// A picture by its address, for an import
export async function uploadFrom(swell: StoreApi, sellerId: string, address: string): Promise<Obj> {
  let url: URL;
  try { url = new URL(address); } catch { throw new Error('The picture’s address isn’t a web address.'); }
  if (url.protocol !== 'https:') throw new Error('The picture’s address must start with https://.');
  let bytes: Uint8Array | null;
  try {
    const response = await fetch(url.href, { signal: AbortSignal.timeout(8000), headers: { Accept: 'image/*' } });
    if (!response.ok) throw new Error(String(response.status));
    bytes = Number(response.headers.get('content-length')) > MAX_REMOTE_BYTES ? null : await bytesOf(response);
  } catch {
    // also when it stops halfway
    throw new Error('The picture couldn’t be downloaded.');
  }
  if (!bytes) throw new Error('The picture is larger than 6 MB.');
  return uploadImage(swell, sellerId, bytes);
}

// The files a seller may attach, by id: their own uploads, and those already on the record they edit
export async function usableFiles(swell: StoreApi, sellerId: string, ids: readonly string[], already: readonly string[] = []): Promise<Set<string>> {
  const ok = new Set(already);
  const ask = [...new Set(ids)].filter((id) => isRecordId(id) && !ok.has(id));
  if (ask.length) {
    for (const f of resultsOf(await swell.get('/:files', { where: { id: { $in: ask } }, limit: 100 }))) if (f.seller_desk_seller_id === sellerId) ok.add(String(f.id));
  }
  return ok;
}

export const fileOf = (image: unknown): { id: string; url: string; width: number | null; height: number | null } | null => {
  const f = isObj(image) ? (isObj(image.file) ? image.file : image) : null;
  return f && f.id && f.url ? { id: String(f.id), url: String(f.url), width: f.width ?? null, height: f.height ?? null } : null;
};
