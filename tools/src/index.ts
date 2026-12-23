import { allows, authApi, currentUser, roleFor } from './core/auth';
import { hashToken, randomToken } from './core/crypto';
import { HttpError, json, redirect, secure } from './core/http';
import { accountPage, homePage, invitePage, loginPage, messagePage, modulePage, peoplePage } from './core/pages';
import { peopleApi } from './core/people';
import type { Env, Role, User } from './core/types';
import { modules } from './modules';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const isApi = url.pathname.startsWith('/api/');
    try {
      return secure(isApi ? await api(req, env, url) : await pages(req, env, url));
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known) console.error(e);
      const status = known ? e.status : 500;
      const text = known ? e.message : 'Something went wrong.';
      return secure(isApi ? json({ error: text }, status) : messagePage(status, 'Not available', text));
    }
  },
};

async function pages(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
  const user = await currentUser(req, env);
  if (url.pathname === '/invite') return invitePage();
  if (url.pathname === '/login') return user ? redirect('/') : loginPage();
  if (!user) return redirect('/login');
  if (url.pathname === '/') return homePage(user);
  if (url.pathname === '/account') return accountPage(user);
  if (url.pathname === '/people' && user.isAdmin) return peoplePage(user);
  const m = modules.find((x) => url.pathname === `/m/${x.id}`);
  // A tool you have no role on looks the same as one that doesn't exist.
  if (m && roleFor(user, m.id)) return modulePage(user, m);
  return messagePage(404, 'Not found', 'There is no page here, or you don\'t have access to it.', user);
}

async function api(req: Request, env: Env, url: URL): Promise<Response> {
  const bearer = req.headers.get('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  // Cookies are sent by the browser on its own, so a change must come from one of our own pages.
  // A script sends its key itself and has no Origin.
  if (req.method !== 'GET' && !bearer && req.headers.get('Origin') !== env.ORIGIN) {
    throw new HttpError(403, 'Request came from another site.');
  }

  if (url.pathname.startsWith('/api/auth/')) return authApi(req, env, url.pathname.slice('/api/auth'.length));

  if (url.pathname === '/api/people' || url.pathname.startsWith('/api/people/')) {
    const me = await requireUser(req, env);
    if (!me.isAdmin) throw new HttpError(403, 'Only site admins can manage people.');
    return peopleApi(req, env, me, url.pathname.slice('/api/people'.length));
  }

  const [, , , id, ...rest] = url.pathname.split('/');
  const m = url.pathname.startsWith('/api/m/') ? modules.find((x) => x.id === id) : undefined;
  if (!m) throw new HttpError(404, 'Not found.');
  const path = `/${rest.join('/')}`;

  if (bearer) {
    const key = await env.DB.prepare('SELECT 1 FROM api_keys WHERE module = ? AND token_hash = ?')
      .bind(m.id, await hashToken(bearer)).first();
    if (!key) throw new HttpError(401, 'That key is not valid.');
    const route = m.routes.find((r) => r.key && r.method === req.method && r.path === path);
    if (!route) throw new HttpError(403, 'A script key can\'t do that.');
    return route.handler({ req, env, url, user: null, role: route.role });
  }

  const user = await requireUser(req, env);
  const role = roleFor(user, m.id);
  if (!role) throw new HttpError(404, 'Not found.');

  // Every tool gets this: make a script key, which replaces the old one.
  if (path === '/key' && req.method === 'POST') {
    requireRole(role, 'admin');
    const token = randomToken();
    await env.DB.prepare('INSERT OR REPLACE INTO api_keys VALUES (?, ?, ?)')
      .bind(m.id, await hashToken(token), Date.now()).run();
    return json({ key: token }, 201);
  }

  const route = m.routes.find((r) => r.method === req.method && r.path === path);
  if (!route) throw new HttpError(404, 'Not found.');
  requireRole(role, route.role);
  return route.handler({ req, env, url, user, role });
}

async function requireUser(req: Request, env: Env): Promise<User> {
  const user = await currentUser(req, env);
  if (!user) throw new HttpError(401, 'Sign in first.');
  return user;
}

function requireRole(have: Role, needed: Role) {
  if (!allows(have, needed)) throw new HttpError(403, 'You can view this tool but not change it.');
}
