import { api, el, run } from './api.js';

const $ = (id) => document.getElementById(id);

/** Role pickers for one person. read() returns what the API expects. */
function access(tools, person = { isAdmin: false, grants: {} }) {
  const site = el('input', { type: 'checkbox', checked: person.isAdmin });
  const picks = tools.map((t) => {
    const select = el('select', { ariaLabel: `${t.title} role` },
      ...[['', 'No access'], ['read', 'Read'], ['admin', 'Admin']].map(([value, text]) =>
        el('option', { value, textContent: text, selected: (person.grants[t.id] ?? '') === value })));
    return { t, select };
  });
  const sync = () => picks.forEach((p) => { p.select.disabled = site.checked; });
  site.addEventListener('change', sync);
  sync();
  return {
    nodes: [...picks.map((p) => el('label', {}, `${p.t.title} `, p.select)), el('label', {}, site, ' Site admin')],
    read: () => ({ isAdmin: site.checked, grants: Object.fromEntries(picks.map((p) => [p.t.id, p.select.value])) }),
  };
}

function showInvite(name, link) {
  $('message').textContent = `Send this link to ${name}. It works once and expires in 48 hours.`;
  $('invite-link').textContent = link;
}

let form;
async function load() {
  const { me, tools, people } = await api('/api/people');
  form = access(tools);
  $('invite-access').replaceChildren(...form.nodes);
  $('people').replaceChildren(...people.map((p) => {
    const row = el('div', { className: 'person' },
      el('strong', {}, p.name + (p.id === me ? ' (you)' : ''), p.passkeys ? '' : el('span', { className: 'muted' }, ' · invited')));
    const link = el('button', { textContent: 'New device link' });
    run(link, 'click', async () => showInvite(p.name, (await api(`/api/people/${p.id}/invite`, {})).invite));
    if (p.id === me) { row.append('Site admin', link); return row; }

    const a = access(tools, p);
    const save = el('button', { textContent: 'Save' });
    run(save, 'click', async () => {
      await api(`/api/people/${p.id}`, a.read(), 'PATCH');
      $('message').textContent = `Saved access for ${p.name}.`;
    });
    // Both need a second click, so neither happens by accident.
    const twice = (label, sure, fn) => {
      const b = el('button', { textContent: label });
      run(b, 'click', async () => { if (b.textContent !== sure) { b.textContent = sure; return; } await fn(); await load(); });
      return b;
    };
    row.append(...a.nodes, save, link,
      twice('Lost device', 'Remove all passkeys?', async () =>
        showInvite(p.name, (await api(`/api/people/${p.id}/invite`, { reset: true })).invite)),
      twice('Remove', `Remove ${p.name}?`, () => api(`/api/people/${p.id}`, undefined, 'DELETE')));
    return row;
  }));
}

run($('invite-form'), 'submit', async () => {
  const name = $('invite-name').value;
  const { invite } = await api('/api/people', { name, ...form.read() });
  $('invite-form').reset();
  await load();
  showInvite(name, invite);
});

load().catch((e) => { $('message').textContent = e.message; });
