/** Calls the site's API. Throws an Error with a message that can be shown as is. */
export async function api(path, body, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/auth/')) location.href = '/login';
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong.');
  return data;
}

/** el('p', { className: 'x' }, 'text', child). Text is never read as HTML. */
export function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** Runs a click or submit handler with the control disabled, and shows any error in #message. */
export function run(target, event, fn) {
  target?.addEventListener(event, async (e) => {
    e.preventDefault();
    const button = event === 'submit' ? target.querySelector('button') : target;
    const out = document.getElementById('message') ?? document.getElementById('status');
    out.textContent = '';
    button.disabled = true;
    try { await fn(e); } catch (err) {
      out.textContent = err.name === 'NotAllowedError' ? 'The passkey request was cancelled or timed out.' : err.message;
    } finally { button.disabled = false; }
  });
}
