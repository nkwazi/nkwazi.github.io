export function toB64u(buf: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const b of new Uint8Array(buf as ArrayBuffer)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const randomToken = () => toB64u(crypto.getRandomValues(new Uint8Array(32)));

export const sha256 = async (data: string | Uint8Array<ArrayBuffer>) => new Uint8Array(
  await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

/** Tokens are stored only as hashes, so a copy of the database can't be used to sign in. */
export const hashToken = async (token: string) => toB64u(await sha256(token));
