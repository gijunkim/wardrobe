import assert from 'node:assert/strict';
import test from 'node:test';
import { api, temporaryClient } from '../src/api-client.mjs';

function simulate(t, handler) {
  const calls = [];
  const storage = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: key => storage.get(key),
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
    else delete globalThis.sessionStorage;
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const call = { url, token: options.headers['X-Session-Token'], ...options };
    calls.push(call);
    return handler(call);
  });
  return { calls, storage };
}

const missing = () => new Response('Session or image unavailable', { status: 404 });

test('client creates a session lazily, restores only its token and replays new uploads after expiry', async t => {
  let current = 0;
  const { calls, storage } = simulate(t, ({ url, token }) => {
    if (url.endsWith('/session')) return Response.json({ sessionToken: String(++current), expiresAt: 5000 });
    if (token === '1') return missing();
    return Response.json({ id: 'online' });
  });
  const resets = [];
  const client = temporaryClient(value => resets.push(value));
  assert.equal(calls.length, 0);
  const image = new Blob(['test'], { type: 'image/png' });
  assert.deepEqual(await client.request('images', 'POST', image), { id: 'online' });
  assert.deepEqual(resets, [null]);
  assert.equal(calls.length, 4);
  assert.equal(calls[1].body, image);
  assert.equal(calls[3].headers['Content-Type'], 'image/png');
  assert.equal(calls[3].token, '2');
  assert.deepEqual([...storage.values()], ['2']);
  const restored = temporaryClient(assert.fail);
  assert.ok(restored.cached);
  await restored.request('state');
  assert.equal(calls[4].token, '2');
  assert.equal(calls[4].body, undefined);
  assert.ok(calls.every(call => !call.url.includes('?') && call.cache === 'no-store'));
});

test('stale IDs are never resubmitted and a missing piece preserves the rest of the session', async t => {
  let sessions = 0;
  const { calls } = simulate(t, ({ url }) => {
    if (url.endsWith('/session')) return Response.json({ sessionToken: String(++sessions) });
    if (url.endsWith('/state')) return Response.json({ pieces: [{ id: 'other' }], tryOns: [] });
    return missing();
  });
  const changes = [];
  const client = temporaryClient(state => changes.push(state));
  await assert.rejects(client.request('pieces/stale/save', 'POST'), /no longer available/);
  assert.equal(changes[0].pieces[0].id, 'other');
  assert.equal(sessions, 1);
  await assert.rejects(client.request('try-ons', 'POST', { itemIds: ['stale'] }), /expired/);
  assert.equal(changes[1], null);
  assert.equal(sessions, 2);
  assert.equal(calls.filter(call => call.url.endsWith('try-ons')).length, 1);
});

test('client shares session creation, surfaces link errors and validates images before uploading', async t => {
  const { calls } = simulate(t, ({ url }) => url.endsWith('/session')
    ? Response.json({ sessionToken: 'shared' })
    : Response.json({ error: 'Blocked link' }, { status: 422 }));
  const client = temporaryClient(assert.fail);
  const pull = () => client.request('links', 'POST', { url: 'https://shop.example' });
  await Promise.all([0, 1].map(() => assert.rejects(pull(), { status: 422, message: 'Blocked link' })));
  assert.equal(calls[1].token, 'shared');
  assert.equal(calls[2].token, 'shared');
  assert.equal(calls[2].headers['Content-Type'], 'application/json');
  assert.equal(JSON.parse(calls[2].body).url, 'https://shop.example');
  await assert.rejects(api('/api/models', 'POST', new Blob(['test'], { type: 'image/gif' })), /PNG/);
  assert.equal(calls.length, 3);
});

test('binary labels and scoped image requests use headers and reject redirects', async t => {
  const { calls } = simulate(t, ({ method }) => method === 'GET'
    ? new Response('asset', { headers: { 'Content-Type': 'image/png' } }) : Response.json({}));
  const label = 'Front / 100%';
  await api('/api/models', 'POST', new Blob(['data'], { type: 'image/png' }), { label });
  assert.equal(calls[0].url, '/api/models');
  assert.equal(decodeURIComponent(calls[0].headers['X-Model-Label']), label);
  const blob = await api('/api/temporary/assets/a.png', 'GET', undefined, { token: 'secret', asset: true });
  assert.equal(await blob.text(), 'asset');
  assert.equal(calls[1].token, 'secret');
  assert.equal(calls[1].redirect, 'error');
  assert.ok(!calls[1].url.includes('secret'));
});
