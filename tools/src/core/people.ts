import { modules } from '../modules';
import { createInvite } from './auth';
import { randomToken } from './crypto';
import { HttpError, json, readJson } from './http';
import type { Env, Role, User } from './types';

function parseAccess(body: Record<string, unknown>) {
  const grants: [string, Role][] = [];
  const raw = (body.grants ?? {}) as Record<string, unknown>;
  for (const m of modules) {
    const role = raw[m.id];
    if (role === 'read' || role === 'admin') grants.push([m.id, role]);
    else if (role !== undefined && role !== null && role !== '') throw new HttpError(400, 'Unknown role.');
  }
  return { isAdmin: body.isAdmin === true, grants };
}

const grantStatements = (env: Env, id: string, grants: [string, Role][]) => [
  env.DB.prepare('DELETE FROM grants WHERE user_id = ?').bind(id),
  ...grants.map(([m, r]) => env.DB.prepare('INSERT INTO grants VALUES (?, ?, ?)').bind(id, m, r)),
];

/** People management. The router has already checked that `me` is a site admin. */
export async function peopleApi(req: Request, env: Env, me: User, path: string): Promise<Response> {
  if (path === '' && req.method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT id, name, is_admin,
         (SELECT json_group_object(module, role) FROM grants WHERE user_id = users.id) AS grants,
         (SELECT COUNT(*) FROM credentials WHERE user_id = users.id) AS passkeys
       FROM users ORDER BY created_at`,
    ).all<{ id: string; name: string; is_admin: number; grants: string; passkeys: number }>();
    return json({
      me: me.id,
      tools: modules.map((m) => ({ id: m.id, title: m.title })),
      people: results.map((u) => ({
        id: u.id, name: u.name, isAdmin: u.is_admin === 1, grants: JSON.parse(u.grants), passkeys: u.passkeys,
      })),
    });
  }

  if (path === '' && req.method === 'POST') {
    const body = await readJson(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60) throw new HttpError(400, 'Enter a name of up to 60 characters.');
    const { isAdmin, grants } = parseAccess(body);
    const id = randomToken();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO users VALUES (?, ?, ?, ?)').bind(id, name, isAdmin ? 1 : 0, Date.now()),
      ...grantStatements(env, id, grants),
    ]);
    return json({ id, invite: await createInvite(env, id) }, 201);
  }

  const [, id = '', action] = path.split('/');
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE id = ?').bind(id).first();
  if (!exists) throw new HttpError(404, 'No such person.');

  // For a new device or a lost one. Old passkeys and sessions go only with reset.
  if (action === 'invite' && req.method === 'POST') {
    const body = await readJson(req);
    if (body.reset === true) {
      if (id === me.id) throw new HttpError(400, 'You can\'t reset your own passkeys while signed in with one.');
      await env.DB.batch(['credentials', 'sessions'].map((t) =>
        env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id)));
    }
    return json({ invite: await createInvite(env, id) }, 201);
  }
  if (action) throw new HttpError(404, 'Not found.');

  // Nobody can demote or remove themselves, so at least one admin always remains.
  if (id === me.id) throw new HttpError(400, 'Another admin has to change your access.');
  if (req.method === 'PATCH') {
    const { isAdmin, grants } = parseAccess(await readJson(req));
    await env.DB.batch([
      env.DB.prepare('UPDATE users SET is_admin = ? WHERE id = ?').bind(isAdmin ? 1 : 0, id),
      ...grantStatements(env, id, grants),
    ]);
    return json({ ok: true });
  }
  if (req.method === 'DELETE') {
    await env.DB.batch([
      ...['sessions', 'invites', 'credentials', 'grants'].map((t) =>
        env.DB.prepare(`DELETE FROM ${t} WHERE user_id = ?`).bind(id)),
      env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id),
    ]);
    return json({ ok: true });
  }
  throw new HttpError(405, 'Method not allowed.');
}
