/**
 * Passkey checks (WebAuthn level 2) for ES256 and RS256 with attestation "none".
 * test/app.test.ts also runs a login through @simplewebauthn/server.
 */
import { fromB64u, sha256, toB64u } from './crypto';

const UP = 0x01, UV = 0x04, AT = 0x40;

export interface Expected { challenge: string; origin: string }

const need = (ok: unknown, why: string): void => { if (!ok) throw new Error(`Passkey check failed: ${why}`); };
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The challenge the browser says it signed. Only a lookup key until the checks below pass. */
export function challengeOf(clientDataJSON: string): string {
  const c = JSON.parse(new TextDecoder().decode(fromB64u(clientDataJSON)));
  return String(c.challenge);
}

function checkClientData(clientDataJSON: string, type: string, exp: Expected) {
  const c = JSON.parse(new TextDecoder().decode(fromB64u(clientDataJSON)));
  need(c.type === type, 'type');
  need(c.challenge === exp.challenge, 'challenge');
  need(c.origin === exp.origin, 'origin');
  need(c.crossOrigin !== true, 'cross-origin');
}

async function checkAuthData(data: Uint8Array, exp: Expected) {
  need(data.length >= 37, 'authenticator data');
  need(same(data.slice(0, 32), await sha256(new URL(exp.origin).hostname)), 'site');
  const flags = data[32]!;
  need(flags & UP, 'user presence');
  need(flags & UV, 'user verification');
  return { flags, counter: new DataView(data.buffer, data.byteOffset).getUint32(33) };
}

const importKey = (alg: number, spki: Uint8Array<ArrayBuffer>) => {
  if (alg === -7) return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  if (alg === -257) return crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  throw new Error('Passkey check failed: algorithm');
};

/** ECDSA signatures arrive as DER; WebCrypto wants r and s as 32 bytes each. */
export function derToRaw(der: Uint8Array): Uint8Array<ArrayBuffer> {
  need(der[0] === 0x30 && der[1] === der.length - 2, 'signature format');
  const out = new Uint8Array(64);
  let p = 2;
  for (const end of [32, 64]) {
    need(der[p] === 0x02, 'signature format');
    const len = der[p + 1]!;
    let v = der.slice(p + 2, p + 2 + len);
    need(len > 0 && v.length === len, 'signature format');
    while (v.length > 1 && v[0] === 0) v = v.slice(1);
    need(v.length <= 32, 'signature format');
    out.set(v, end - v.length);
    p += 2 + len;
  }
  need(p === der.length, 'signature format');
  return out;
}

export interface RegistrationResponse {
  id: string; clientDataJSON: string; authenticatorData: string; publicKey: string; alg: number;
}

/**
 * The public key comes from the browser's getPublicKey(). With attestation "none" nothing vouches for
 * the key either way: the one-time invite is what authorizes adding it.
 */
export async function verifyRegistration(r: RegistrationResponse, exp: Expected) {
  checkClientData(r.clientDataJSON, 'webauthn.create', exp);
  const data = fromB64u(r.authenticatorData);
  const { flags, counter } = await checkAuthData(data, exp);
  need(flags & AT && data.length > 55, 'credential data');
  const idLen = (data[53]! << 8) | data[54]!;
  need(idLen > 0 && toB64u(data.slice(55, 55 + idLen)) === r.id, 'credential id');
  await importKey(r.alg, fromB64u(r.publicKey));
  return { counter };
}

export interface LoginResponse { id: string; clientDataJSON: string; authenticatorData: string; signature: string }

export async function verifyLogin(
  r: LoginResponse, cred: { public_key: string; alg: number; counter: number }, exp: Expected,
) {
  checkClientData(r.clientDataJSON, 'webauthn.get', exp);
  const data = fromB64u(r.authenticatorData);
  const { counter } = await checkAuthData(data, exp);
  const hash = await sha256(fromB64u(r.clientDataJSON));
  const signed = new Uint8Array(data.length + hash.length);
  signed.set(data); signed.set(hash, data.length);
  const key = await importKey(cred.alg, fromB64u(cred.public_key));
  const sig = fromB64u(r.signature);
  const ok = cred.alg === -7
    ? await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(sig), signed)
    : await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signed);
  need(ok, 'signature');
  // Synced passkeys always report 0. For the rest, a counter that doesn't grow means a cloned key.
  need((counter === 0 && cred.counter === 0) || counter > cred.counter, 'counter');
  return { counter };
}
