import { modules } from '../modules';
import { roleFor } from './auth';
import { esc } from './http';
import type { ToolModule, User } from './types';

export function page(title: string, body: string, opts: { user?: User; script?: string; status?: number } = {}) {
  const { user, script } = opts;
  const nav = user ? `<nav>
    ${modules.filter((m) => roleFor(user, m.id)).map((m) => `<a href="/m/${m.id}">${esc(m.title)}</a>`).join('')}
    ${user.isAdmin ? '<a href="/people">People</a>' : ''}
    <a href="/account">${esc(user.name)}</a></nav>` : '';
  return new Response(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Nkwazi</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%230b0b0c'/%3E%3Ctext x='32' y='44' font-family='Georgia,serif' font-size='36' font-style='italic' text-anchor='middle' fill='%23e9e4da'%3EN%3C/text%3E%3C/svg%3E">
<link rel="stylesheet" href="/assets/app.css">
</head><body>
<header><a class="brand" href="/">Nkwazi</a>${nav}</header>
<main>${body}</main>
${script ? `<script type="module" src="/assets/${script}"></script>` : ''}
</body></html>`, { status: opts.status ?? 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export const loginPage = () => page('Sign in', `<section class="narrow">
  <h1>Sign in</h1>
  <p class="muted">Use the passkey saved on this device or on your phone.</p>
  <button class="primary" id="login">Sign in with a passkey</button>
  <p id="message" role="status"></p></section>`, { script: 'auth.js' });

export const invitePage = () => page('Set up your passkey', `<section class="narrow">
  <h1>Set up your passkey</h1>
  <p class="muted">A passkey lets you sign in with your fingerprint, face or device PIN. There is no password.</p>
  <button class="primary" id="register">Create a passkey</button>
  <p id="message" role="status"></p></section>`, { script: 'auth.js' });

export function homePage(user: User) {
  const mine = modules.filter((m) => roleFor(user, m.id));
  return page('Tools', `<h1>Tools</h1>
  ${mine.length ? '' : '<p class="muted">No tools have been shared with you yet.</p>'}
  <ul class="cards">${mine.map((m) => `<li><a href="/m/${m.id}"><strong>${esc(m.title)}</strong>
    <span class="muted">${esc(m.description)}</span>
    <span class="tag">${roleFor(user, m.id) === 'admin' ? 'Admin' : 'Read only'}</span></a></li>`).join('')}</ul>`, { user });
}

export const accountPage = (user: User) => page('Account', `<h1>${esc(user.name)}</h1>
  <p class="muted">Add a passkey for each kind of device you use, so losing one doesn't lock you out.</p>
  <p class="row"><button id="add-passkey">Add another passkey</button><button id="logout">Sign out</button></p>
  <p id="message" role="status"></p>`, { user, script: 'auth.js' });

export const peoplePage = (user: User) => page('People', `<h1>People</h1>
  <p class="muted">Site admins can change every tool and manage people. Everyone else gets a role per tool:
    read can look, admin can also change.</p>
  <div id="people"></div>
  <h2>Invite someone</h2>
  <form id="invite-form" class="row"><input id="invite-name" placeholder="Name" maxlength="60" required aria-label="Name">
    <span id="invite-access" class="row"></span><button class="primary">Create invite link</button></form>
  <p id="message" role="status"></p>
  <p><output id="invite-link"></output></p>`, { user, script: 'people.js' });

export const modulePage = (user: User, m: ToolModule) =>
  page(m.title, m.page(roleFor(user, m.id)!), { user, script: m.script });

export const messagePage = (status: number, title: string, text: string, user?: User) =>
  page(title, `<section class="narrow"><h1>${esc(title)}</h1><p class="muted">${esc(text)}</p>
  <p><a href="/">Back to tools</a></p></section>`, { status, user });
