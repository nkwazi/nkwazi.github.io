import { readFileSync, readdirSync } from 'node:fs';
import { verifyAuthenticationResponse } from '@simplewebauthn/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import app from '../src/index';
import { hashToken, sha256, toB64u, fromB64u } from '../src/core/crypto';
import type { Env, Role } from '../src/core/types';
import { modules } from '../src/modules';
// @ts-expect-error plain browser module
import { parseCsv, toCsv } from '../public/assets/csv.js';

const ORIGIN = 'https://tools.test';
let env: Env, dispose: () => Promise<void>;

beforeAll(async () => {
  const p = await getPlatformProxy<{ DB: D1Database }>({ persist: false, configPath: 'wrangler.jsonc' });
  env = { DB: p.env.DB, ORIGIN };
  dispose = p.dispose;
  for (const f of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${f}`, 'utf8').replace(/--.*$/gm, '');
    for (const s of sql.split(';').map((x) => x.trim()).filter(Boolean)) await env.DB.prepare(s).run();
  }
}, 60_000);
afterAll(() => dispose());
beforeEach(async () => {
  for (const t of ['sessions', 'invites', 'credentials', 'grants', 'users', 'challenges', 'api_keys', 'finance_transactions', 'finance_meta']) {
    await env.DB.prepare(`DELETE FROM ${t}`).run();
  }
});

type Opts = { cookie?: string; origin?: string | null; bearer?: string };
const call = (method: string, path: string, body?: unknown, o: Opts = {}) => {
  const h = new Headers();
  if (o.cookie) h.set('Cookie', o.cookie);
  if (o.origin !== null) h.set('Origin', o.origin ?? ORIGIN);
  if (o.bearer) h.set('Authorization', `Bearer ${o.bearer}`);
  return app.fetch(new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
};

async function signedIn(name: string, isAdmin: boolean, grants: Record<string, Role> = {}) {
  await env.DB.prepare('INSERT INTO users VALUES (?, ?, ?, 0)').bind(name, name, isAdmin ? 1 : 0).run();
  for (const [m, r] of Object.entries(grants)) await env.DB.prepare('INSERT INTO grants VALUES (?, ?, ?)').bind(name, m, r).run();
  await env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await hashToken(name), name, Date.now() + 1e6).run();
  return `__Host-session=${name}`;
}

/** A software passkey. */
async function passkey() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']) as CryptoKeyPair;
  const rawId = crypto.getRandomValues(new Uint8Array(32));
  const id = toB64u(rawId);
  const client = (type: string, challenge: string, origin = ORIGIN) =>
    toB64u(new TextEncoder().encode(JSON.stringify({ type, challenge, origin, crossOrigin: false })));
  const auth = async (flags: number, counter: number, extra = new Uint8Array(0), host = 'tools.test') => {
    const d = new Uint8Array(37 + extra.length);
    d.set(await sha256(host)); d[32] = flags; new DataView(d.buffer).setUint32(33, counter); d.set(extra, 37);
    return d;
  };
  const der = (raw: Uint8Array) => {
    const int = (b: Uint8Array) => { let i = 0; while (i < 31 && !b[i]) i++; const v = [...b.slice(i)]; if (v[0]! & 0x80) v.unshift(0); return [2, v.length, ...v]; };
    const c = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
    return new Uint8Array([0x30, c.length, ...c]);
  };
  return {
    id, kp,
    register: async (challenge: string, o: { flags?: number; origin?: string } = {}) => ({
      id, clientDataJSON: client('webauthn.create', challenge, o.origin),
      authenticatorData: toB64u(await auth(o.flags ?? 0x45, 0, new Uint8Array([...new Uint8Array(16), 0, 32, ...rawId, 0xa0]))),
      publicKey: toB64u(await crypto.subtle.exportKey('spki', kp.publicKey) as ArrayBuffer), alg: -7,
    }),
    login: async (challenge: string, o: { flags?: number; origin?: string; host?: string; counter?: number } = {}) => {
      const clientDataJSON = client('webauthn.get', challenge, o.origin);
      const a = await auth(o.flags ?? 0x05, o.counter ?? 0, undefined, o.host);
      const signed = new Uint8Array([...a, ...await sha256(fromB64u(clientDataJSON))]);
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, kp.privateKey, signed));
      return { id, clientDataJSON, authenticatorData: toB64u(a), signature: toB64u(der(sig)) };
    },
  };
}

const body = async (r: Response) => await r.json() as any;
const loginChallenge = async () => (await body(await call('POST', '/api/auth/login/options', {}))).challenge as string;

async function enrol(name = 'Ana') {
  const admin = await signedIn(`admin-for-${name}`, true);
  const { invite, id } = await body(await call('POST', '/api/people', { name, grants: { finance: 'read' } }, { cookie: admin }));
  const token = invite.split('#')[1];
  const pk = await passkey();
  const o = await body(await call('POST', '/api/auth/register/options', { invite: token }));
  const res = await call('POST', '/api/auth/register/verify', { invite: token, ...await pk.register(o.challenge) });
  return { pk, token, res, id, admin };
}

describe('sign-in', () => {
  it('turns an invite into a passkey and a session, once', async () => {
    const { res, token, pk } = await enrol();
    expect(res.status).toBe(200);
    const set = res.headers.get('Set-Cookie')!;
    expect(set).toMatch(/^__Host-session=.+HttpOnly; Secure; SameSite=Lax$/);
    expect((await call('GET', '/', undefined, { cookie: set.split(';')[0] })).status).toBe(200);
    expect((await call('POST', '/api/auth/register/options', { invite: token })).status).toBe(403);
    const ok = await call('POST', '/api/auth/login/verify', await pk.login(await loginChallenge()));
    expect(ok.status).toBe(200);
  });

  it('agrees with @simplewebauthn/server on a valid login', async () => {
    const { pk } = await enrol();
    const challenge = await loginChallenge();
    const r = await pk.login(challenge);
    const jwk = await crypto.subtle.exportKey('jwk', pk.kp.publicKey) as JsonWebKey;
    const cose = new Uint8Array([0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32, ...fromB64u(jwk.x!), 0x22, 0x58, 32, ...fromB64u(jwk.y!)]);
    const lib = await verifyAuthenticationResponse({
      response: { id: r.id, rawId: r.id, type: 'public-key', clientExtensionResults: {}, response: r },
      expectedChallenge: challenge, expectedOrigin: ORIGIN, expectedRPID: 'tools.test',
      credential: { id: r.id, publicKey: cose, counter: 0 }, requireUserVerification: true,
    });
    expect(lib.verified).toBe(true);
    expect((await call('POST', '/api/auth/login/verify', r)).status).toBe(200);
  });

  it('refuses replays, other sites, no PIN or fingerprint, bad signatures and unknown keys', async () => {
    const { pk } = await enrol();
    const tryIt = async (r: unknown) => (await call('POST', '/api/auth/login/verify', r)).status;
    const once = await pk.login(await loginChallenge());
    expect(await tryIt(once)).toBe(200);
    expect(await tryIt(once)).toBe(401);
    expect(await tryIt(await pk.login('made-up'))).toBe(401);
    expect(await tryIt(await pk.login(await loginChallenge(), { origin: 'https://evil.test' }))).toBe(401);
    expect(await tryIt(await pk.login(await loginChallenge(), { host: 'evil.test' }))).toBe(401);
    expect(await tryIt(await pk.login(await loginChallenge(), { flags: 0x01 }))).toBe(401);
    const c = await loginChallenge();
    expect(await tryIt({ ...await (await passkey()).login(c), id: pk.id })).toBe(401);
    expect(await tryIt(await (await passkey()).login(await loginChallenge()))).toBe(401);
  });

  it('refuses a counter that goes backwards', async () => {
    const { pk } = await enrol();
    const tryIt = async (counter: number) => (await call('POST', '/api/auth/login/verify', await pk.login(await loginChallenge(), { counter }))).status;
    expect(await tryIt(5)).toBe(200);
    expect(await tryIt(5)).toBe(401);
    expect(await tryIt(0)).toBe(401);
    expect(await tryIt(6)).toBe(200);
  });

  it('refuses a login challenge used for registration and expired sessions', async () => {
    const admin = await signedIn('boss', true);
    const { invite } = await body(await call('POST', '/api/people', { name: 'Bo' }, { cookie: admin }));
    const r = await (await passkey()).register(await loginChallenge());
    expect((await call('POST', '/api/auth/register/verify', { invite: invite.split('#')[1], ...r })).status).toBe(400);
    await env.DB.prepare('UPDATE sessions SET expires_at = 1').run();
    expect((await call('GET', '/api/people', undefined, { cookie: admin })).status).toBe(401);
  });
});

describe('roles', () => {
  const row = { date: '2026-01-02', amount: '-5.50', currency: 'EUR', amount_base: '-5.50', merchant: '<b>Cafe</b>', category: 'Food', is_travel: 'TRUE', secret: 'x' };

  it('checks every tool route for every kind of visitor', async () => {
    const who = {
      nobody: undefined, stranger: await signedIn('stranger', false),
      reader: await signedIn('reader', false, { finance: 'read' }),
      toolAdmin: await signedIn('toolAdmin', false, { finance: 'admin' }), siteAdmin: await signedIn('siteAdmin', true),
    };
    for (const m of modules) for (const r of [...m.routes, { method: 'POST', path: '/key', role: 'admin' }]) {
      if (r.method !== 'GET') expect(r.role, `${r.method} ${r.path} changes data`).toBe('admin');
      const status = async (cookie?: string) => (await call(r.method, `/api/m/${m.id}${r.path}`, r.method === 'GET' ? undefined : {}, { cookie })).status;
      expect(await status(who.nobody)).toBe(401);
      expect(await status(who.stranger)).toBe(404);
      const reader = await status(who.reader);
      if (r.role === 'admin') expect(reader).toBe(403); else expect(reader).toBe(200);
      for (const c of [who.toolAdmin, who.siteAdmin]) expect([401, 403, 404]).not.toContain(await status(c));
    }
  });

  it('hides pages people have no role on, and the import controls from readers', async () => {
    const stranger = await signedIn('s', false), reader = await signedIn('r', false, { finance: 'read' }), admin = await signedIn('a', true);
    expect((await call('GET', '/m/finance')).headers.get('Location')).toBe('/login');
    expect((await call('GET', '/m/finance', undefined, { cookie: stranger })).status).toBe(404);
    expect(await (await call('GET', '/', undefined, { cookie: stranger })).text()).not.toContain('Finance');
    expect(await (await call('GET', '/m/finance', undefined, { cookie: reader })).text()).not.toContain('Upload CSV');
    expect(await (await call('GET', '/m/finance', undefined, { cookie: admin })).text()).toContain('Upload CSV');
    expect((await call('GET', '/people', undefined, { cookie: reader })).status).toBe(404);
    expect((await call('GET', '/people', undefined, { cookie: admin })).status).toBe(200);
  });

  it('keeps people management to site admins, and applies changes at once', async () => {
    const admin = await signedIn('a', true), u = await signedIn('u', false, { finance: 'admin' });
    expect((await call('GET', '/api/people', undefined, { cookie: u })).status).toBe(403);
    expect((await call('PATCH', '/api/people/u', { isAdmin: true }, { cookie: u })).status).toBe(403);
    expect((await call('PATCH', '/api/people/a', { isAdmin: false }, { cookie: admin })).status).toBe(400);
    expect((await call('DELETE', '/api/people/a', undefined, { cookie: admin })).status).toBe(400);
    expect((await call('PATCH', '/api/people/u', { grants: { finance: 'read' } }, { cookie: admin })).status).toBe(200);
    expect((await call('POST', '/api/m/finance/import', { rows: [row] }, { cookie: u })).status).toBe(403);
    expect((await call('DELETE', '/api/people/u', undefined, { cookie: admin })).status).toBe(200);
    expect((await call('GET', '/api/m/finance/transactions', undefined, { cookie: u })).status).toBe(401);
  });

  it('refuses changes sent from another site', async () => {
    const admin = await signedIn('a', true);
    for (const origin of ['https://evil.test', null]) {
      expect((await call('POST', '/api/m/finance/import', { rows: [row] }, { cookie: admin, origin })).status).toBe(403);
    }
  });

  it('lets a script key import and nothing else', async () => {
    const admin = await signedIn('a', true);
    const { key } = await body(await call('POST', '/api/m/finance/key', {}, { cookie: admin }));
    const o = { bearer: key, origin: null };
    expect((await call('POST', '/api/m/finance/import', { mode: 'all', rows: [row] }, o)).status).toBe(200);
    expect((await call('GET', '/api/m/finance/transactions', undefined, o)).status).toBe(403);
    expect((await call('POST', '/api/m/finance/key', {}, o)).status).toBe(403);
    expect((await call('GET', '/api/people', undefined, o)).status).toBe(401);
    expect((await call('POST', '/api/m/finance/import', { rows: [row] }, { ...o, bearer: 'wrong' })).status).toBe(401);
  });

  it('imports by date range without duplicates, and keeps old data when a file is bad', async () => {
    const cookie = await signedIn('a', true);
    const imp = (rows: unknown[], mode?: string) => call('POST', '/api/m/finance/import', { rows, mode }, { cookie });
    const get = async () => (await body(await call('GET', '/api/m/finance/transactions', undefined, { cookie })));
    await imp([row, { ...row, date: '2026-02-01', amount_base: '' }]);
    await imp([{ ...row, date: '2026-02-01' }]);
    let d = await get();
    expect(d.rows.length).toBe(2);
    expect(d.columns).not.toContain('secret');
    const r = Object.fromEntries(d.columns.map((c: string, i: number) => [c, d.rows[1][i]]));
    expect(r).toMatchObject({ date: '2026-01-02', amount: -5.5, amount_base: -5.5, is_travel: 1, is_transfer: 0, merchant: '<b>Cafe</b>' });
    expect((await imp([row, { date: 'x' }], 'all')).status).toBe(400);
    expect((await get()).rows.length).toBe(2);
    expect((await imp(Array.from({ length: 2500 }, () => row), 'all')).status).toBe(200);
    expect((await get()).rows.length).toBe(2500);
  });

  it('sends security headers on pages, errors and redirects', async () => {
    for (const p of ['/login', '/', '/api/nope', '/api/m/finance/transactions']) {
      const h = (await call('GET', p)).headers;
      expect(h.get('Content-Security-Policy')).toContain("default-src 'none'");
      expect(h.get('Cache-Control')).toBe('no-store');
    }
  });
});

it('reads and writes CSV', () => {
  const rows = parseCsv('\uFEFFdate,amount,merchant\r\n2026-01-01,-1,"A ""b"", c\nd"\r\n');
  expect(rows).toEqual([{ date: '2026-01-01', amount: '-1', merchant: 'A "b", c\nd' }]);
  expect(toCsv(['a', 'b'], [[-1, '=1+1']])).toBe("a,b\r\n-1,'=1+1");
  expect(() => parseCsv('foo,bar\n1,2')).toThrow(/not the AI export/);
});
