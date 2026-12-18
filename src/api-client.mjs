import { createDemoApi } from './demo.mjs';

export const demo = import.meta.env?.MODE === 'demo';
const adapter = demo ? createDemoApi() : null;

export const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];

export async function api(url, method = 'GET', data = {}, { token, signal, label, asset } = {}) {
  if (adapter) return adapter(url, method, data);
  const headers = token ? { 'X-Session-Token': token } : {};
  if (label) headers['X-Model-Label'] = encodeURIComponent(label);
  let body;
  if (method !== 'GET') {
    const binary = data instanceof Blob;
    if (binary && !imageTypes.includes(data.type)) throw new Error('Choose a PNG, JPEG or WebP.');
    headers['Content-Type'] = binary ? data.type : 'application/json';
    body = binary ? data : JSON.stringify(data);
  }
  const response = await fetch(url, { method, headers, body, cache: 'no-store', redirect: 'error', signal });
  if (!response.ok) {
    const json = response.headers.get('content-type')?.includes('application/json');
    const message = json ? (await response.json()).error : await response.text();
    throw Object.assign(new Error(message || 'Request failed. Try again.'), { status: response.status });
  }
  return asset ? response.blob() : response.json();
}

const sessionKey = 'wardrobe.online';
export function temporaryClient(onExpired) {
  let token, creating, expiresAt;
  try { if (!demo) token = sessionStorage.getItem(sessionKey); } catch { /* Storage may be disabled. */ }

  async function create() {
    const session = await api('/api/temporary/session', 'POST');
    token = session.sessionToken;
    expiresAt = session.expiresAt;
    try { sessionStorage.setItem(sessionKey, token); } catch { /* Keep it in memory. */ }
    return token;
  }

  function ensureSession() {
    return token || (creating ??= create().finally(() => { creating = null; }));
  }

  async function request(path, method = 'GET', data, signal) {
    const current = await ensureSession();
    const send = id => api('/api/temporary/' + path, method, data, { token: id, signal });
    try {
      return await send(current);
    } catch (error) {
      if (error.status !== 404 || signal?.aborted) throw error;
      // A missing piece need not mean the rest of the session expired.
      if (path.startsWith('pieces/')) {
        const state = await request('state', 'GET', undefined, signal);
        onExpired(state);
        throw new Error('This piece is no longer available.');
      }
      if (current === token) {
        token = null;
        try { sessionStorage.removeItem(sessionKey); } catch { /* In-memory only. */ }
        onExpired(null);
      }
      const fresh = await ensureSession();
      // Only new inputs can be replayed. Old IDs cannot cross session boundaries.
      if (path === 'try-ons') throw new Error('Session expired. Add the image again.');
      return send(fresh);
    }
  }
  return { request, get token() { return token; }, get expiresAt() { return expiresAt; }, get cached() { return !!token; } };
}
