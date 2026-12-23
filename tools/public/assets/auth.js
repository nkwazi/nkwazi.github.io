import { api, run } from './api.js';

const enc = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const dec = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const $ = (id) => document.getElementById(id);

async function register(invite) {
  const o = await api('/api/auth/register/options', { invite });
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: dec(o.challenge),
      rp: { id: o.rpId, name: 'Nkwazi' },
      user: { id: dec(o.user.id), name: o.user.name, displayName: o.user.name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      excludeCredentials: o.exclude.map((id) => ({ type: 'public-key', id: dec(id) })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
    },
  });
  const r = cred.response;
  await api('/api/auth/register/verify', {
    invite, id: cred.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.getAuthenticatorData()),
    publicKey: enc(r.getPublicKey()), alg: r.getPublicKeyAlgorithm(),
  });
}

run($('login'), 'click', async () => {
  const o = await api('/api/auth/login/options', {});
  const cred = await navigator.credentials.get({
    publicKey: { challenge: dec(o.challenge), rpId: o.rpId, userVerification: 'required' },
  });
  const r = cred.response;
  await api('/api/auth/login/verify', {
    id: cred.id, clientDataJSON: enc(r.clientDataJSON), authenticatorData: enc(r.authenticatorData), signature: enc(r.signature),
  });
  location.href = '/';
});

run($('register'), 'click', async () => {
  const invite = location.hash.slice(1);
  if (!invite) throw new Error('This link is incomplete. Copy the whole link from your invite.');
  await register(invite);
  location.replace('/');
});

run($('add-passkey'), 'click', async () => {
  await register();
  $('message').textContent = 'Passkey added.';
});

run($('logout'), 'click', async () => {
  await api('/api/auth/logout', {});
  location.href = '/login';
});
