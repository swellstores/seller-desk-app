// A seller's photo, made small enough to send and free of what a phone writes into it (where it was taken)
const MAX_SIDE = 2400;
const MAX_BYTES = 950_000;

const canvasOf = (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: w, height: h });
const blobOf = (c: HTMLCanvasElement, type: string, quality: number) => new Promise<Blob | null>((done) => c.toBlob(done, type, quality));

export interface Shrunk { blob: Blob; width: number; height: number; preview: string }

export async function shrink(file: File): Promise<Shrunk> {
  if (/svg/i.test(file.type) || /\.svg$/i.test(file.name)) throw new Error('Drawings (SVG) can’t be used. Save it as a PNG.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error(/hei[cf]/i.test(`${file.type} ${file.name}`) ? 'This browser can’t open HEIC photos. Save it as a JPEG first.' : 'This file isn’t a photo we can open. Use a JPEG, PNG or WebP.');
  }
  try {
    if (Math.min(bitmap.width, bitmap.height) < 40) throw new Error('This picture is too small.');
    const t = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height));
    const small = canvasOf(Math.max(1, Math.round(bitmap.width * t)), Math.max(1, Math.round(bitmap.height * t)));
    small.getContext('2d')!.drawImage(bitmap, 0, 0, small.width, small.height);
    const preview = small.toDataURL('image/webp', 0.7);
    // a moving picture would stop moving
    if (file.type === 'image/gif' && file.size <= MAX_BYTES) return { blob: file, width: bitmap.width, height: bitmap.height, preview };
    let side = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    for (let round = 0; round < 6; round++, side *= 0.8) {
      const c = canvasOf(Math.round(bitmap.width * side), Math.round(bitmap.height * side));
      const pen = c.getContext('2d')!;
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(bitmap, 0, 0, c.width, c.height);
      for (const quality of [0.88, 0.78, 0.66]) {
        let blob = await blobOf(c, 'image/webp', quality);
        if (blob?.type !== 'image/webp') {
          // Safari can't write WebP: a JPEG, on white where the picture is see-through
          pen.globalCompositeOperation = 'destination-over';
          pen.fillStyle = '#fff';
          pen.fillRect(0, 0, c.width, c.height);
          blob = await blobOf(c, 'image/jpeg', quality);
        }
        if (blob && blob.size <= MAX_BYTES) return { blob, width: c.width, height: c.height, preview };
      }
    }
    throw new Error('This picture is too large. Try a smaller one.');
  } finally {
    bitmap.close();
  }
}
