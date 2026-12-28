// The carrier a tracking number belongs to, where its shape leaves no doubt. Anything else is the seller's to choose.
const digit = (code: string, n: number) => new RegExp(`^\\d{${n}}$`).test(code);
export function carrierOf(typed: string): string | null {
  const c = typed.replace(/[\s-]/g, '').toUpperCase();
  if (/^1Z[0-9A-Z]{16}$/.test(c)) return 'ups';
  if (/^9[1-5]\d{18,20}$/.test(c) || /^420\d{5,9}9[1-5]\d{18,20}$/.test(c) || /^[A-Z]{2}\d{9}US$/.test(c)) return 'usps';
  if (/^[A-Z]{2}\d{9}GB$/.test(c)) return 'royal_mail';
  if (/^[A-Z]{2}\d{9}CA$/.test(c)) return 'canada_post';
  if (/^[A-Z]{2}\d{9}AU$/.test(c)) return 'australia_post';
  if (/^JJ?D\d{16,20}$/.test(c) || digit(c, 10)) return 'dhl';
  if (digit(c, 12) || digit(c, 15)) return 'fedex';
  return null;
}
