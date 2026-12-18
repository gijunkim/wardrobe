import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

// Bind the modules to a temporary root before importing the API or its worker.
const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-api-'));
process.env.WARDROBE_DATA_DIR = root;
after(() => rm(root, { recursive: true, force: true }));
const { createCatalogStore, unseal, validateCatalog } = await import('./store.mjs');
const { wardrobeApi } = await import('./wardrobe-api.mjs');
const { changeTryOn } = await import('./fitting-service.mjs');
const { cleanRemovedWork } = await import('./fitting-worker.mjs');

const origin = 'http://localhost:5187';
const hash = text => createHash('sha256').update(text).digest('hex');
const asset = label => '/api/assets/' + hash(label) + '.png';
const target = hash('archived piece');
const retained = hash('owned piece');
const source = { id: 'source', image: asset('shared photo') };
const items = [
  { id: target, name: 'Old jacket', sourceId: source.id, archived: true, image: source.image, modeledImage: asset('modeled'), thumbnail: asset('thumb') },
  { id: retained, name: 'Tee', sourceId: source.id, ownership: 'owned', image: asset('tee') },
];
const makeJob = (label, piece, status) => ({
  id: hash(label), attempts: 1, modelImage: source.image, status,
  items: [{ id: piece.id, image: piece.id === target ? asset('old cutout') : piece.image }],
  ...(status === 'complete' ? { image: asset('outfit preview') } : {}),
});
const original = {
  schemaVersion: 3, revision: 7, sources: [source], items, recommendations: [], exploreGuide: null,
  looks: [
    { id: 'both', name: 'Layered', itemIds: [target, retained] },
    { id: 'solo', itemIds: [target] }, { id: 'other', itemIds: [retained] },
  ],
  tryOns: [makeJob('done', items[0], 'complete'), makeJob('active', items[0], 'running'),
    makeJob('pending', items[0], 'queued'), makeJob('unrelated', items[1], 'complete')],
};

async function fixture(catalog = original) {
  const dir = await mkdtemp(path.join(root, 'case-'));
  const key = randomBytes(32);
  const store = createCatalogStore(dir, () => key);
  for (const label of ['shared photo', 'modeled', 'thumb', 'tee', 'old cutout', 'outfit preview']) {
    await store.saveEncrypted(hash(label) + '.enc', Buffer.from(label));
  }
  await store.saveEncrypted('catalog.enc', Buffer.from(JSON.stringify(validateCatalog(catalog))));
  let handler;
  await wardrobeApi(undefined, store, () => {}).configurePreviewServer({ middlewares: { use(fn) { handler = fn; } } });
  async function request(method, url, body, headers = {}) {
    const req = Object.assign(Readable.from(body === undefined ? [] : [body]), {
      method, url, headers: { host: 'localhost:5187', origin, 'content-type': 'application/json', ...headers },
    });
    const res = { status: 200, setHeader() {}, writeHead(code) { this.status = code; }, end(body) { this.body = body; } };
    await handler(req, res, () => assert.fail('API route fell through'));
    return res;
  }
  const remove = (id, revision) => request('DELETE', '/api/items/' + encodeURIComponent(id), JSON.stringify({ revision }));
  return { dir, key, store, request, remove, backups: path.join(dir, 'deletion-backups') };
}

test('PATCH renames an archived piece by exact ID, preserves its metadata and returns the committed revision', async () => {
  const catalog = structuredClone(original);
  const piece = catalog.items[0];
  piece.id = retained + '#old / jacket';
  piece.tags = ['winter'];
  for (const look of catalog.looks) look.itemIds = look.itemIds.map(id => id === target ? piece.id : id);
  for (const job of catalog.tryOns) {
    for (const snapshot of job.items) if (snapshot.id === target) snapshot.id = piece.id;
  }
  const { store, request } = await fixture(catalog);
  const url = '/api/items/' + encodeURIComponent(piece.id);
  const response = await request('PATCH', url, JSON.stringify({ name: '  Wool blazer  ', revision: 7 }));
  assert.equal(response.status, 200);
  const expected = structuredClone(catalog);
  expected.items[0].name = 'Wool blazer';
  expected.revision = 8;
  assert.deepEqual(JSON.parse(response.body), expected);
  assert.deepEqual(await store.readCatalog(), expected);
  assert.deepEqual(JSON.parse(await store.readEncrypted('catalog.previous.enc')), catalog);
  const get = await request('GET', '/api/catalog');
  assert.equal(get.status, 200);
  const refreshed = JSON.parse(get.body);
  assert.equal(refreshed.revision, 8);
  assert.deepEqual(refreshed.items, expected.items);
});

test('PATCH rejects stale revisions, missing IDs and invalid names without writing', async () => {
  const { request, dir } = await fixture();
  const before = await readFile(path.join(dir, 'catalog.enc'));
  const patch = (id, name, revision) => request('PATCH', '/api/items/' + id, JSON.stringify({ name, revision }));
  for (const revision of [6, undefined, '7']) assert.equal((await patch(retained, 'New tee', revision)).status, 409);
  for (const id of ['', 'missing', hash('absent')]) assert.equal((await patch(id, 'New tee', 7)).status, 404);
  for (const name of ['', ' \t ', 'x'.repeat(121), null, 42]) assert.equal((await patch(retained, name, 7)).status, 400);
  assert.deepEqual(await readFile(path.join(dir, 'catalog.enc')), before);
  await assert.rejects(readFile(path.join(dir, 'catalog.previous.enc')), { code: 'ENOENT' });
});

test('a full editor save updates the name and details of an archived piece without restoring it', async () => {
  const { request, store } = await fixture();
  const changes = { name: 'Evening jacket', part: 'wholebody_up', color: '#123456', ownership: 'owned', tags: ['wool'] };
  const saved = await request('PATCH', '/api/items/' + target, JSON.stringify({ ...changes, revision: 7 }));
  assert.equal(saved.status, 200);
  const current = await store.readCatalog();
  assert.equal(current.revision, 8);
  assert.deepEqual(current.items[0], { ...items[0], ...changes, secondaryColor: null });
  const conflict = await request('PATCH', '/api/items/' + target, JSON.stringify({ name: 'Outdated name', revision: 7 }));
  assert.equal(conflict.status, 409);
  assert.deepEqual(await store.readCatalog(), current);
});

test('delete commits one revision, backs up exact encrypted originals and prunes only affected outfits and try-ons', async () => {
  const { dir, key, store, request, remove, backups } = await fixture();
  const encryptedCatalog = await readFile(path.join(dir, 'catalog.enc'));
  const files = ['shared photo', 'modeled', 'thumb', 'old cutout'].map(label => hash(label) + '.enc');
  const media = await Promise.all(files.map(file => readFile(path.join(dir, file))));
  const deleted = await remove(target, 7);
  assert.equal(deleted.status, 200);
  const current = await store.readCatalog();
  assert.equal(current.revision, 8);
  assert.deepEqual(current.items, [items[1]]);
  assert.deepEqual(current.sources, original.sources);
  assert.deepEqual(current.looks, [{ ...original.looks[0], itemIds: [retained] }, original.looks[2]]);
  assert.deepEqual(current.tryOns, [original.tryOns.at(-1)]);
  assert.doesNotThrow(() => validateCatalog(current));
  const get = await request('GET', '/api/catalog');
  assert.equal(get.status, 200);
  assert.deepEqual(JSON.parse(get.body), JSON.parse(deleted.body));
  assert.ok(!get.body.includes(target));
  assert.deepEqual(JSON.parse((await request('GET', '/api/import/wardrobe')).body), [items[1]]);
  assert.equal((await request('GET', asset('modeled'))).status, 404);
  assert.equal((await request('GET', source.image)).status, 200);

  const entries = await readdir(backups);
  assert.equal(entries.length, 1);
  assert.match(entries[0], /^\d{4}-\d\d-\d\dT.*-r7-/);
  const backup = path.join(backups, entries[0]);
  assert.deepEqual((await readdir(backup)).sort(), [...files, 'catalog.enc'].sort());
  assert.deepEqual(await readFile(path.join(backup, 'catalog.enc')), encryptedCatalog);
  assert.deepEqual(JSON.parse(unseal(encryptedCatalog, key)), original);
  assert.deepEqual(JSON.parse(await store.readEncrypted('catalog.previous.enc')), original);
  for (const [index, file] of files.entries()) {
    assert.deepEqual(await readFile(path.join(backup, file)), media[index]);
    assert.deepEqual(await readFile(path.join(dir, file)), media[index]);
  }

  // A worker holding the deleted job cannot recreate it or advance the revision.
  assert.equal(await changeTryOn(original.tryOns[1].id, () => assert.fail(), store.mutateCatalog), null);
  assert.equal((await store.readCatalog()).revision, 8);
  assert.equal((await remove(target, 8)).status, 404);
  assert.equal((await remove(retained, 8)).status, 200);
  assert.equal((await readdir(backups)).length, 2);
  assert.deepEqual(await readFile(path.join(backup, 'catalog.enc')), encryptedCatalog);
  assert.deepEqual(JSON.parse(await store.readEncrypted('catalog.previous.enc')), current);
});

test('missing item, stale or missing revision and untrusted requests leave all catalog files untouched', async () => {
  const { dir, request, backups, remove } = await fixture();
  const before = await readFile(path.join(dir, 'catalog.enc'));
  for (const id of ['', 'absent', hash('absent')]) assert.equal((await remove(id, 7)).status, 404);
  assert.equal((await request('DELETE', '/api/items', '{"revision":7}')).status, 404);
  for (const revision of [6, undefined, null, '7']) assert.equal((await remove(target, revision)).status, 409);
  const url = '/api/items/' + target;
  assert.equal((await request('DELETE', url, '{')).status, 400);
  assert.equal((await request('DELETE', url, '{"revision":7}', { origin: undefined })).status, 403);
  assert.equal((await request('DELETE', url, '{"revision":7}', { origin: 'https://example.org' })).status, 403);
  assert.equal((await request('DELETE', url, '{"revision":7}', { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await request('DELETE', url, ' '.repeat(10001))).status, 413);
  assert.deepEqual(await readFile(path.join(dir, 'catalog.enc')), before);
  for (const entry of [backups, path.join(dir, 'catalog.previous.enc')]) await assert.rejects(readdir(entry), { code: 'ENOENT' });
});

test('a missing backup image aborts the delete and preserves the existing previous revision', async () => {
  const { dir, backups, store, remove } = await fixture();
  await store.saveEncrypted('catalog.previous.enc', Buffer.from('previous fixture'));
  const before = await readFile(path.join(dir, 'catalog.enc'));
  const previous = await readFile(path.join(dir, 'catalog.previous.enc'));
  await rm(path.join(dir, hash('thumb') + '.enc'));
  assert.equal((await remove(target, 7)).status, 503);
  assert.deepEqual(await readFile(path.join(dir, 'catalog.enc')), before);
  assert.deepEqual(await readFile(path.join(dir, 'catalog.previous.enc')), previous);
  assert.deepEqual(await readdir(backups), []);
  assert.deepEqual(await store.readCatalog(), original);
});

test('concurrent deletes serialize and preserve exact legacy IDs including reserved URL characters', async () => {
  const variant = { ...items[0], id: retained + '#old/?', image: items[1].image };
  const legacy = { schemaVersion: 1, revision: 2, sources: [source], items: [items[1], variant], looks: [] };
  const { backups, store, remove } = await fixture(legacy);
  const replies = await Promise.all([remove(variant.id, 2), remove(variant.id, 2)]);
  assert.equal(replies.filter(r => r.status === 200).length, 1);
  assert.ok(replies.some(r => [404, 409].includes(r.status)));
  assert.deepEqual(await store.readCatalog(), { ...legacy, revision: 3, items: [items[1]] });
  assert.equal((await readdir(backups)).length, 1);
});

test('a worker restarting after deletion cleans only removed fitting jobs from its work directory', async () => {
  const dir = await mkdtemp(path.join(root, 'work-'));
  const removed = original.tryOns[0].id;
  const kept = original.tryOns.at(-1).id;
  for (const name of [removed, kept, 'tryon-' + removed, 'tryon-' + kept, 'extractions', 'ephemeral', 'other']) {
    await mkdir(path.join(dir, name));
    await writeFile(path.join(dir, name, 'reference.jpg'), 'synthetic');
  }
  await cleanRemovedWork(dir, [original.tryOns.at(-1)]);
  assert.deepEqual((await readdir(dir)).sort(), [kept, 'tryon-' + kept, 'ephemeral', 'extractions', 'other'].sort());
});

test('POST stores normalized options, allocates a new take and retries that exact take', async () => {
  const catalog = structuredClone(original);
  catalog.model = { image: asset('model'), sourceId: source.id };
  Object.assign(catalog.items[1], { part: 'upperbody', generated: true });
  const { request, store } = await fixture(catalog);
  const post = (revision, options) => request('POST', '/api/try-ons', JSON.stringify({
    revision, itemIds: [retained], mode: '2d', style: 'street', prompt: '  tucked in ', ...options,
  }));
  const first = JSON.parse((await post(7)).body);
  const second = JSON.parse((await post(8, { forceNew: true })).body);
  assert.notEqual(first.requestId, second.requestId);
  const job = second.catalog.tryOns.at(-1);
  assert.deepEqual([job.mode,job.style,job.prompt,job.variant], [undefined,'street','tucked in',1]);
  await store.mutateCatalog(c => { c.tryOns.at(-1).status = 'failed'; });
  const retry = JSON.parse((await post(10, { retry: true, variant: 1 })).body);
  assert.equal(retry.requestId, job.id);
  assert.equal(retry.catalog.tryOns.at(-1).status, 'queued');
});

for (const [route, key, id] of [['looks', 'looks', 'both'], ['try-ons', 'tryOns', hash('done')]]) {
  test('DELETE ' + route + ' enforces origin, body and revision and removes only the selected record', async () => {
    const { request, store } = await fixture();
    const url = '/api/' + route + '/' + id;
    const body = '{"revision":7}';
    for (const headers of [{ origin: undefined }, { origin: 'https://example.org' }, { 'content-type': 'text/plain' }]) {
      assert.equal((await request('DELETE', url, body, headers)).status, 403);
    }
    assert.equal((await request('DELETE', url, '{}')).status, 409);
    assert.equal((await request('DELETE', url, '{"revision":6}')).status, 409);
    assert.equal((await request('DELETE', url, '{')).status, 400);
    assert.equal((await request('DELETE', url, ' '.repeat(10001))).status, 413);
    assert.deepEqual(await store.readCatalog(), original);
    const response = await request('DELETE', url, body);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(response.body).revision, 8);
    assert.deepEqual(await store.readCatalog(), { ...original, revision: 8, [key]: original[key].filter(x => x.id !== id) });
    assert.equal((await request('DELETE', url, '{"revision":8}')).status, 404);
  });
}

test('only terminal try-ons may be deleted', async () => {
  const catalog = structuredClone(original);
  catalog.tryOns.push(makeJob('failed', items[1], 'failed'));
  const { request, store } = await fixture(catalog);
  const removeJob = name => request('DELETE', '/api/try-ons/' + hash(name), '{"revision":7}');
  for (const name of ['pending', 'active']) {
    const result = await removeJob(name);
    assert.equal(result.status, 409);
    assert.match(result.body, /running/);
  }
  assert.equal((await removeJob('failed')).status, 200);
  assert.deepEqual((await store.readCatalog()).tryOns, original.tryOns);
});

test('standalone branding covers browser sources, HTML, plugin and launch configuration', async () => {
  const root = new URL('../', import.meta.url);
  const files = ['index.html'];
  for (const dir of ['src', 'launchd']) {
    for (const entry of await readdir(new URL(dir, root), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(path.join(entry.parentPath, entry.name));
    }
  }
  const retired = new RegExp(['ir', 'is'].join(''), 'i');
  for (const file of files) assert.doesNotMatch(await readFile(new URL(file, root), 'utf8'), retired, file);
  assert.equal(wardrobeApi().name, 'wardrobe-api');
});

test('a v2 write preserves a full synthetic legacy catalog and all fifteen cached photos', async () => {
  const model = { sourceId: source.id, image: asset('model') };
  const pieces = Array.from({ length: 69 }, (_, i) => ({
    id: hash('id' + i), image: asset('piece' + i), name: 'Tee ' + i, part: 'upperbody',
    generated: true, ownership: 'owned', sourceId: source.id,
  }));
  const looks = pieces.slice(0, 13).map(piece => ({ id: piece.id, name: piece.name, itemIds: [piece.id] }));
  const tryOns = pieces.slice(0, 15).map(({ id, image, part, name }) => ({
    id: hash(JSON.stringify([model.image, [[id, image]]])),
    modelImage: model.image, items: [{ id, image, part, name }], attempts: 1,
    status: 'complete', image: asset('render' + id),
  }));
  const legacy = { ...original, items: pieces, looks, tryOns, model };
  const { request, store } = await fixture(legacy);
  const { queueTryOn } = await import('./fitting-domain.mjs');
  const restored = await store.readCatalog();
  for (const job of restored.tryOns) {
    const chosen = { revision: restored.revision, itemIds: [job.items[0].id], mode: '2d', style: 'studio' };
    assert.equal(queueTryOn(restored, chosen), job);
  }
  assert.deepEqual(restored, legacy);
  const body = JSON.stringify({ revision: 7, itemIds: [pieces[0].id], mode: '3d', style: 'turnaround' });
  assert.equal((await request('POST', '/api/try-ons', body, { origin: undefined })).status, 403);
  assert.equal((await request('POST', '/api/try-ons', body)).status, 409);
  const next = JSON.stringify({ revision: 7, itemIds: [pieces[0].id], style: 'editorial' });
  assert.equal((await request('POST', '/api/try-ons', next)).status, 200);
  const updated = await store.readCatalog();
  assert.equal(updated.tryOns.pop().style, 'editorial');
  assert.deepEqual(updated, { ...legacy, revision: 8 });
  assert.deepEqual(JSON.parse(await store.readEncrypted('catalog.previous.enc')), legacy);
});
