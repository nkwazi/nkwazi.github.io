import { hashToken, randomToken } from './crypto';
import { HttpError, json, readJson } from './http';
import type { Env, Role, User } from './types';
import { challengeOf, verifyLogin, verifyRegistration, type LoginResponse, type RegistrationResponse } from './webauthn';

const COOKIE = '__Host-session';
const SESSION_MS = 14 * 86400_000;
const CHALLENGE_MS = 5 * 60_000;
export const INVITE_MS = 48 * 3600_000;

const str = (v: unknown, max = 8192): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new HttpError(400, 'Missing or invalid field.');
  return v;
};

const sessionToken = (req: Request) =>
  (req.headers.get('Cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

/** Roles are read from the database on every request, so a change applies at once. */
export async function currentUser(req: Request, env: Env): Promise<User | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.name, u.is_admin,
       (SELECT json_group_object(module, role) FROM grants WHERE user_id = u.id) AS grants
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(await hashToken(token), Date.now())
    .first<{ id: string; name: string; is_admin: number; grants: string }>();
  return row && { id: row.id, name: row.name, isAdmin: row.is_admin === 1, grants: JSON.parse(row.grants) };
}

export const roleFor = (user: User, module: string): Role | null =>
  user.isAdmin ? 'admin' : user.grants[module] ?? null;

export const allows = (have: Role | null, needed: Role) => have === 'admin' || (have !== null && have === needed);

async function newChallenge(env: Env, purpose: string) {
  const challenge = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM challenges WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO challenges VALUES (?, ?, ?)').bind(challenge, purpose, now + CHALLENGE_MS),
  ]);
  return challenge;
}

/** Each challenge works once: it is deleted as it is read. */
async function takeChallenge(env: Env, clientDataJSON: string, purpose: string) {
  const row = await env.DB.prepare(
    'DELETE FROM challenges WHERE challenge = ? AND purpose = ? AND expires_at > ? RETURNING challenge',
  ).bind(challengeOf(clientDataJSON), purpose, Date.now()).first<{ challenge: string }>();
  if (!row) throw new Error('unknown challenge');
  return row.challenge;
}

async function startSession(env: Env, userId: string) {
  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(await hashToken(token), userId, now + SESSION_MS),
  ]);
  return cookie(token, SESSION_MS / 1000);
}

export async function createInvite(env: Env, userId: string) {
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM invites WHERE user_id = ? OR expires_at < ?').bind(userId, Date.now()),
    env.DB.prepare('INSERT INTO invites VALUES (?, ?, ?)').bind(await hashToken(token), userId, Date.now() + INVITE_MS),
  ]);
  // After "#", so the token never reaches server logs or a Referer header.
  return `${env.ORIGIN}/invite#${token}`;
}

/** Who may add a passkey: the holder of an unused invite, or someone already signed in. */
async function registrant(req: Request, env: Env, invite: unknown) {
  if (invite !== undefined) {
    const row = await env.DB.prepare(
      'SELECT u.id, u.name FROM invites i JOIN users u ON u.id = i.user_id WHERE i.token_hash = ? AND i.expires_at > ?',
    ).bind(await hashToken(str(invite, 100)), Date.now()).first<{ id: string; name: string }>();
    if (!row) throw new HttpError(403, 'This invite link has expired or was already used.');
    return row;
  }
  const user = await currentUser(req, env);
  if (!user) throw new HttpError(401, 'Sign in first.');
  return user;
}

export async function authApi(req: Request, env: Env, path: string): Promise<Response> {
  if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
  const ip = req.headers.get('CF-Connecting-IP') ?? 'local';
  if (env.AUTH_LIMIT && !(await env.AUTH_LIMIT.limit({ key: ip })).success) {
    throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
  }
  const body = await readJson(req);
  const rpId = new URL(env.ORIGIN).hostname;

  switch (path) {
    case '/login/options':
      return json({ challenge: await newChallenge(env, 'login'), rpId });

    case '/login/verify': {
      try {
        const r: LoginResponse = {
          id: str(body.id), clientDataJSON: str(body.clientDataJSON),
          authenticatorData: str(body.authenticatorData), signature: str(body.signature),
        };
        const challenge = await takeChallenge(env, r.clientDataJSON, 'login');
        const cred = await env.DB.prepare('SELECT * FROM credentials WHERE id = ?').bind(r.id)
          .first<{ user_id: string; public_key: string; alg: number; counter: number }>();
        if (!cred) throw new Error('unknown credential');
        const { counter } = await verifyLogin(r, cred, { challenge, origin: env.ORIGIN });
        await env.DB.prepare('UPDATE credentials SET counter = ?, last_used_at = ? WHERE id = ?')
          .bind(counter, Date.now(), r.id).run();
        return json({ ok: true }, 200, { 'Set-Cookie': await startSession(env, cred.user_id) });
      } catch (e) {
        console.warn('login refused:', (e as Error).message);
        throw new HttpError(401, 'That passkey was not accepted.');
      }
    }

    case '/register/options': {
      const who = await registrant(req, env, body.invite);
      const have = await env.DB.prepare('SELECT id FROM credentials WHERE user_id = ?').bind(who.id).all<{ id: string }>();
      return json({
        challenge: await newChallenge(env, `register:${who.id}`), rpId,
        user: { id: who.id, name: who.name }, exclude: have.results.map((c) => c.id),
      });
    }

    case '/register/verify': {
      const who = await registrant(req, env, body.invite);
      const r: RegistrationResponse = {
        id: str(body.id), clientDataJSON: str(body.clientDataJSON),
        authenticatorData: str(body.authenticatorData), publicKey: str(body.publicKey), alg: Number(body.alg),
      };
      let counter: number;
      try {
        const challenge = await takeChallenge(env, r.clientDataJSON, `register:${who.id}`);
        ({ counter } = await verifyRegistration(r, { challenge, origin: env.ORIGIN }));
      } catch (e) {
        console.warn('registration refused:', (e as Error).message);
        throw new HttpError(400, 'That passkey could not be added.');
      }
      if (body.invite !== undefined) {
        // Use up the invite first, so two requests racing on one link can't both succeed.
        const used = await env.DB.prepare('DELETE FROM invites WHERE token_hash = ? RETURNING user_id')
          .bind(await hashToken(str(body.invite, 100))).first();
        if (!used) throw new HttpError(403, 'This invite link has expired or was already used.');
      }
      await env.DB.prepare(
        'INSERT INTO credentials (id, user_id, public_key, alg, counter, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).bind(r.id, who.id, r.publicKey, r.alg, counter, Date.now()).run();
      return json({ ok: true }, 200, { 'Set-Cookie': await startSession(env, who.id) });
    }

    case '/logout': {
      const token = sessionToken(req);
      if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await hashToken(token)).run();
      return json({ ok: true }, 200, { 'Set-Cookie': cookie('', 0) });
    }
  }
  throw new HttpError(404, 'Not found.');
}
