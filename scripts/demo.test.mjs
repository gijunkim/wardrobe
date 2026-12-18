import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'vite';
import config from '../vite.config.mjs';
import { createDemoApi } from '../src/demo.mjs';
import { matchesSelection } from '../src/try-on.mjs';
import { filterPieces } from '../src/search.mjs';

test('demo mode starts without the storage plugin and routes even unsupported operations offline', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wardrobe-demo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.WARDROBE_DATA_DIR = dir;
  process.env.WARDROBE_REMOTE_ACCESS = '1';
  const options = await config({ command: 'serve', mode: 'demo' });
  assert.equal(options.plugins.flat().some(plugin => plugin.name === 'wardrobe-api'), false);
  assert.equal(options.server.host, '127.0.0.1');
  assert.equal(options.server.port, 5198);
  // Exercise the actual client with the mode flag compiled by Vite.
  const result = await build({ mode: 'demo', logLevel: 'silent', build: {
    write: false, lib: { entry: 'src/api-client.mjs', formats: ['es'] },
  } });
  const code = result[0].output.find(chunk => chunk.isEntry).code;
  const calls = [];
  t.mock.method(globalThis, 'fetch', () => { calls.push('fetch'); throw new Error(); });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get() { calls.push('storage'); throw new Error(); } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });
  const client = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
  assert.equal(client.demo, true);
  assert.equal((await client.api('/api/catalog')).items.length, 7);
  await assert.rejects(client.temporaryClient(assert.fail).request('links', 'POST', { url: 'https://example.org' }), /Offline/);
  for (const path of ['try-ons', 'models', 'extractions', 'temporary/session']) {
    await assert.rejects(client.api('/api/' + path, 'POST'), /Offline/);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await readdir(dir), []);
});

test('demo starts in Studio with both cached outfits, local images, filters, edits and reset on reload', async () => {
  const request = createDemoApi();
  const c = await request('/api/catalog');
  assert.equal(c.model.label, 'Studio Front');
  assert.equal(c.model.image, '/demo/model-front.png');
  assert.equal(c.looks.length, 2);
  assert.equal(c.tryOns.at(-1).image, '/demo/look-studio.png');
  assert.equal(c.tryOns[0].image, '/demo/look-street.png');
  assert.equal(new Set(c.items.map(item => item.part)).size, 5);
  for (const { image } of [...c.items, ...c.tryOns, c.model]) {
    assert.match(image, /^\/demo\/[a-z-]+\.png$/);
    await access('public' + image);
  }
  for (const look of c.looks) {
    const items = c.items.filter(item => look.itemIds.includes(item.id));
    assert.equal(items.length, 4);
    assert.ok(c.tryOns.some(job => matchesSelection(job, c.model.image, items, job)));
  }
  assert.equal(filterPieces(c.items, 'wholebody_up', 'wool')[0].name, 'Charcoal Wool Overshirt');
  const edited = await request('/api/items/cream-tee', 'PATCH', { name: 'Favorite tee', revision: 0 });
  assert.equal(edited.items[0].name, 'Favorite tee');
  const updated = await request('/api/looks', 'PUT', {
    name: 'Weekend', id: crypto.randomUUID(), itemIds: ['cream-tee', 'stone-trousers'], revision: 1,
  });
  assert.equal(updated.looks.length, 3);
  assert.deepEqual(await request('/api/catalog'), updated);
  assert.deepEqual(await createDemoApi()('/api/catalog'), c);
});
